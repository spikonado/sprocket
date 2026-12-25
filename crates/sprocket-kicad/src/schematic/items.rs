//! Page items without a library: wires, junctions, graphics, text, tables, images and sheets.

use base64::Engine;

use super::{Effects, Fill, Frame, MIL, Painter, at, color, start_end};
use crate::geometry::{Arc, Bounds, Point, cubic_bezier, point, rectangle};
use crate::read::{child_point, enabled, points, xy};
use crate::scene::{Image, Rgba, SchematicItem, SchematicLayer};
use crate::sexpr::Expr;
use crate::text::{HAlign, VAlign, wrap_text};

pub(super) fn is_shape(name: &str) -> bool {
    matches!(name, "polyline" | "rectangle" | "circle" | "arc" | "bezier")
}

/// The layers a shape strokes and fills on: page graphics are notes, symbol graphics bodies.
#[derive(Clone, Copy)]
pub(super) struct ShapeLayers {
    pub stroke: SchematicLayer,
    pub fill: SchematicLayer,
}

pub(super) const NOTE_LAYERS: ShapeLayers = ShapeLayers {
    stroke: SchematicLayer::Note,
    fill: SchematicLayer::NoteFill,
};

/// A shape's outline, already placed, and whether it closes.
enum Outline {
    Path(Vec<Point>, bool),
    Circle(Point, f64),
}

fn outline(item: Expr, name: &str, frame: &Frame) -> Option<Outline> {
    let map = |p: Point| frame.place(p);
    Some(match name {
        "polyline" => {
            let pts = points(item.child("pts")?);
            let closed = pts.len() > 2 && pts.first() == pts.last();
            Outline::Path(pts.into_iter().map(map).collect(), closed)
        }
        "rectangle" => {
            let (a, b) = start_end(item)?;
            Outline::Path(rectangle(a, b).into_iter().map(map).collect(), true)
        }
        "circle" => {
            let center = child_point(item, "center")?;
            Outline::Circle(map(center), item.number_value("radius")?)
        }
        "arc" => {
            let (start, end) = start_end(item)?;
            let pts = match child_point(item, "mid").and_then(|mid| Arc::through(start, mid, end)) {
                Some(arc) => arc.points(),
                None => vec![start, end],
            };
            Outline::Path(pts.into_iter().map(map).collect(), false)
        }
        "bezier" => {
            let pts = points(item.child("pts")?);
            let control: [Point; 4] = pts.get(..4)?.try_into().ok()?;
            Outline::Path(cubic_bezier(control).into_iter().map(map).collect(), false)
        }
        _ => return None,
    })
}

impl Painter<'_, '_, '_> {
    pub(super) fn shape_item(&mut self, item: Expr, name: &str) {
        let id = self.add(None, SchematicItem::Shape);
        self.shape(item, name, id, &Frame::PAGE, NOTE_LAYERS);
    }

    /// Draws a shape's fill and then its outline. A negative stroke width hides the outline.
    pub(super) fn shape(
        &mut self,
        item: Expr,
        name: &str,
        id: u32,
        frame: &Frame,
        layers: ShapeLayers,
    ) {
        let Some(outline) = outline(item, name, frame) else {
            return;
        };
        let stroke_color = item.child("stroke").and_then(color);
        let fill = match Fill::read(item) {
            Fill::None => None,
            Fill::Outline => Some((layers.stroke, stroke_color)),
            Fill::Background => Some((layers.fill, None)),
            Fill::Color(color) => Some((layers.fill, Some(color))),
        };
        if let Some((kind, fill_color)) = fill {
            let pen = self.pen(id, kind, fill_color);
            match &outline {
                Outline::Path(pts, _) => {
                    let mut ring = pts.clone();
                    if name == "arc"
                        && let Some(center) = arc_center(item, frame)
                    {
                        ring.push(center);
                    }
                    self.scene.polygon(pen, &ring, &[]);
                }
                Outline::Circle(center, radius) => self.scene.circle(pen, *center, *radius, 0.0),
            }
        }
        let raw_width = item
            .child("stroke")
            .and_then(|stroke| stroke.number_value("width"))
            .unwrap_or(0.0);
        if raw_width < 0.0 {
            return;
        }
        let stroke = self.stroke(item, self.settings.line_width);
        let pen = self.pen(id, layers.stroke, stroke_color);
        match outline {
            Outline::Path(pts, true) => stroke.closed(self.scene, pen, &pts),
            Outline::Path(pts, false) => stroke.chain(self.scene, pen, &pts),
            Outline::Circle(center, radius) if stroke.is_solid() => {
                self.scene.circle(pen, center, radius, stroke.width);
            }
            Outline::Circle(center, radius) => {
                let arc = Arc::from_center(center, center + point(radius, 0.0), 360.0);
                stroke.chain(self.scene, pen, &arc.points());
            }
        }
    }

    pub(super) fn wire(&mut self, item: Expr, kind: SchematicLayer, info: SchematicItem) {
        let Some(pts) = item.child("pts").map(points) else {
            return;
        };
        let default = if kind == SchematicLayer::Bus {
            self.settings.bus_width
        } else {
            self.settings.wire_width
        };
        let id = self.add(None, info);
        let stroke = self.stroke(item, default);
        let pen = self.pen(id, kind, item.child("stroke").and_then(color));
        stroke.chain(self.scene, pen, &pts);
        match kind {
            SchematicLayer::Wire => self.connectivity.wire(self.page, id, &pts),
            SchematicLayer::Bus => self.connectivity.bus(self.page, id, &pts),
            _ => {}
        }
    }

    pub(super) fn bus_entry(&mut self, item: Expr) {
        let (start, _) = at(item);
        let size = child_point(item, "size").unwrap_or(point(100.0 * MIL, 100.0 * MIL));
        let id = self.add(None, SchematicItem::BusEntry);
        let stroke = self.stroke(item, self.settings.wire_width);
        let pen = self.pen(
            id,
            SchematicLayer::Wire,
            item.child("stroke").and_then(color),
        );
        stroke.line(self.scene, pen, start, start + size);
        self.connectivity
            .bus_entry(self.page, id, [start, start + size]);
    }

    pub(super) fn junction(&mut self, item: Expr) {
        let (center, _) = at(item);
        let diameter = item
            .number_value("diameter")
            .filter(|diameter| *diameter > 0.0)
            .unwrap_or(self.settings.junction_diameter);
        let id = self.add(None, SchematicItem::Junction);
        let pen = self.pen(id, SchematicLayer::Junction, color(item));
        self.scene.circle(pen, center, diameter / 2.0, 0.0);
        self.connect(id, center, None, None);
    }

    pub(super) fn no_connect(&mut self, item: Expr) {
        const HALF: f64 = 24.0 * MIL;
        let (center, _) = at(item);
        let id = self.add(None, SchematicItem::NoConnect);
        self.connect(id, center, None, None);
        let pen = self.pen(id, SchematicLayer::NoConnect, None);
        let width = self.settings.line_width;
        for (dx, dy) in [(1.0, 1.0), (1.0, -1.0)] {
            let corner = point(HALF * dx, HALF * dy);
            self.scene
                .segment(pen, center - corner, center + corner, width);
        }
    }

    pub(super) fn text_item(&mut self, item: Expr) {
        let raw = item.text_arg(0).unwrap_or_default();
        let text = self.expand(&raw, None).into_owned();
        let effects = Effects::read(item);
        let id = self.add(None, SchematicItem::Text { text: text.clone() });
        if effects.hidden {
            return;
        }
        let (anchor, degrees) = at(item);
        let pen = self.pen(id, SchematicLayer::Note, effects.color);
        let style = effects.style(self.settings.line_width, degrees);
        self.draw_text(pen, &text, anchor, &style);
    }

    pub(super) fn text_box_item(&mut self, item: Expr) {
        let raw = item.text_arg(0).unwrap_or_default();
        let text = self.expand(&raw, None).into_owned();
        let id = self.add(None, SchematicItem::Text { text: text.clone() });
        self.text_box(item, id, &text, true);
    }

    /// A text box or table cell: its border when `border`, its fill, and its wrapped text.
    fn text_box(&mut self, item: Expr, id: u32, text: &str, border: bool) -> Option<()> {
        let (start, end) = match (item.child("at"), child_point(item, "size")) {
            (Some(position), Some(size)) => {
                let start = xy(position)?;
                (start, start + size)
            }
            _ => start_end(item)?,
        };
        let corners = rectangle(start, end);
        match Fill::read(item) {
            Fill::Background | Fill::Outline => {
                let pen = self.pen(id, SchematicLayer::NoteFill, None);
                self.scene.polygon(pen, &corners, &[]);
            }
            Fill::Color(color) => {
                let pen = self.pen(id, SchematicLayer::NoteFill, Some(color));
                self.scene.polygon(pen, &corners, &[]);
            }
            Fill::None => {}
        }
        let stroke_width = item
            .child("stroke")
            .and_then(|stroke| stroke.number_value("width"))
            .unwrap_or(0.0);
        if border && stroke_width >= 0.0 {
            let stroke = self.stroke(item, self.settings.line_width);
            let pen = self.pen(
                id,
                SchematicLayer::Note,
                item.child("stroke").and_then(color),
            );
            stroke.closed(self.scene, pen, &corners);
        }
        let effects = Effects::read(item);
        if effects.hidden || text.is_empty() {
            return Some(());
        }
        let (_, degrees) = at(item);
        let vertical = (degrees.rem_euclid(180.0) - 90.0).abs() < 1.0;
        // `SCH_TEXTBOX::GetLegacyTextMargin`, used when the file has no margins.
        let legacy = (stroke_width.max(0.0) / 2.0) + effects.size.y * 0.75;
        let margins: Vec<f64> = item
            .child("margins")
            .map(|margins| {
                (0..4)
                    .filter_map(|index| margins.number_arg(index))
                    .collect()
            })
            .filter(|margins: &Vec<f64>| margins.len() == 4)
            .unwrap_or_else(|| vec![legacy; 4]);
        let [left, top, right, bottom] = [margins[0], margins[1], margins[2], margins[3]];
        let mut bounds = Bounds::EMPTY;
        bounds.include(start, 0.0);
        bounds.include(end, 0.0);
        let (min, max) = (bounds.min, bounds.max);
        let style = effects.style(self.settings.line_width, if vertical { 90.0 } else { 0.0 });
        let column = if vertical {
            max.y - min.y - top - bottom
        } else {
            max.x - min.x - left - right
        };
        let wrapped = wrap_text(text, column, &style);
        // `SCH_TEXTBOX::GetDrawPos`.
        let anchor = if vertical {
            point(
                match effects.v_align {
                    VAlign::Top => min.x + left,
                    VAlign::Center => (min.x + max.x) / 2.0,
                    VAlign::Bottom => max.x - right,
                },
                match effects.h_align {
                    HAlign::Left => max.y - bottom,
                    HAlign::Center => (min.y + max.y) / 2.0,
                    HAlign::Right => min.y + top,
                },
            )
        } else {
            point(
                match effects.h_align {
                    HAlign::Left => min.x + left,
                    HAlign::Center => (min.x + max.x) / 2.0,
                    HAlign::Right => max.x - right,
                },
                match effects.v_align {
                    VAlign::Top => min.y + top,
                    VAlign::Center => (min.y + max.y) / 2.0,
                    VAlign::Bottom => max.y - bottom,
                },
            )
        };
        let pen = self.pen(id, SchematicLayer::Note, effects.color);
        self.draw_text(pen, &wrapped, anchor, &style);
        Some(())
    }

    pub(super) fn table(&mut self, item: Expr) {
        let columns = item.number_value("column_count").unwrap_or(1.0).max(1.0) as usize;
        let cells: Vec<Expr> = item
            .child("cells")
            .into_iter()
            .flat_map(|cells| cells.children_named("table_cell"))
            .collect();
        let texts: Vec<String> = cells
            .iter()
            .map(|cell| {
                let raw = cell.text_arg(0).unwrap_or_default();
                self.expand(&raw, None).into_owned()
            })
            .collect();
        let text = texts
            .chunks(columns)
            .map(|row| row.join("\t"))
            .collect::<Vec<_>>()
            .join("\n");
        let id = self.add(None, SchematicItem::Table { text });
        let border = item.child("border");
        let separators = item.child("separators");
        let default = self.settings.line_width;
        let border_width = border.map_or(default, |border| self.stroke(border, default).width);
        let separator_width = separators.map_or(default, |sep| self.stroke(sep, default).width);
        let header = enabled(border, "header");
        let external = enabled(border, "external");
        let rows = enabled(separators, "rows");
        let cols = enabled(separators, "cols");
        let mut rects = Vec::new();
        for (&cell, text) in cells.iter().zip(&texts) {
            let covered = cell.child("span").is_some_and(|span| {
                span.number_arg(0) == Some(0.0) || span.number_arg(1) == Some(0.0)
            });
            if covered {
                continue;
            }
            self.text_box(cell, id, text, false);
            if let (Some(position), Some(size)) =
                (cell.child("at").and_then(xy), child_point(cell, "size"))
                && size.x > 0.0
                && size.y > 0.0
            {
                rects.push((position, position + size));
            }
        }
        let Some(&(first_min, first_max)) = rects.first() else {
            return;
        };
        let (min, max) = rects
            .iter()
            .fold((first_min, first_max), |(min, max), &(a, b)| {
                (
                    point(min.x.min(a.x), min.y.min(a.y)),
                    point(max.x.max(b.x), max.y.max(b.y)),
                )
            });
        let near = |a: f64, b: f64| (a - b).abs() < 1e-6;
        // `row_heights` stays right when merged cells span the header row.
        let header_bottom = min.y
            + item
                .child("row_heights")
                .and_then(|heights| heights.number_arg(0))
                .unwrap_or(first_max.y - first_min.y);
        // Each inner edge is drawn once, as the right or bottom edge of the cell before it.
        for (a, b) in rects {
            let in_header = near(a.y, min.y);
            let edges = [
                (!near(b.x, max.x), cols, in_header, point(b.x, a.y)),
                (
                    !near(b.y, max.y),
                    rows,
                    near(b.y, header_bottom),
                    point(a.x, b.y),
                ),
            ];
            for (inner, separated, header_edge, start) in edges {
                if !inner {
                    continue;
                }
                let width = if header && header_edge {
                    border_width
                } else if separated {
                    separator_width
                } else {
                    continue;
                };
                let pen = self.pen(id, SchematicLayer::Note, None);
                self.scene.segment(pen, start, b, width);
            }
        }
        if external {
            let pen = self.pen(id, SchematicLayer::Note, None);
            self.scene
                .polyline(pen, &rectangle(min, max), border_width, true);
        }
    }

    pub(super) fn image(&mut self, item: Expr) {
        let data: String = item
            .child("data")
            .into_iter()
            .flat_map(|data| data.args())
            .filter_map(|chunk| chunk.text())
            .collect();
        let Ok(png) = base64::engine::general_purpose::STANDARD.decode(data.trim()) else {
            return;
        };
        let Some((pixels, ppi)) = png_size(&png) else {
            return;
        };
        let scale = item
            .number_value("scale")
            .filter(|s| *s > 0.0)
            .unwrap_or(1.0);
        let size = pixels * (25.4 / ppi * scale);
        let (center, _) = at(item);
        let id = self.add(None, SchematicItem::Image);
        let mut bounds = Bounds::EMPTY;
        bounds.include(center - size * 0.5, 0.0);
        bounds.include(center + size * 0.5, 0.0);
        self.scene.include(id, bounds.min);
        self.scene.include(id, bounds.max);
        self.scene.kind.images.push(Image {
            page: self.page,
            item: id,
            bounds,
            png,
        });
    }

    pub(super) fn sheet(&mut self, item: Expr) {
        let (origin, _) = at(item);
        let size = child_point(item, "size").unwrap_or_default();
        let uuid = item.value("uuid").unwrap_or_default();
        let name = super::sheet_property(item, super::SHEET_NAME).unwrap_or_default();
        let file = super::sheet_property(item, super::SHEET_FILE).unwrap_or_default();
        let target = self.hierarchy.pages[self.page as usize]
            .children
            .get(uuid.as_ref())
            .copied();
        let id = self.add(None, SchematicItem::Sheet { name, file, target });
        let corners = rectangle(origin, origin + size);
        let fill: Option<Rgba> = item
            .child("fill")
            .and_then(color)
            .filter(|color| color[3] > 0);
        let pen = self.pen(id, SchematicLayer::SheetFill, fill);
        self.scene.polygon(pen, &corners, &[]);
        let stroke = self.stroke(item, self.settings.line_width);
        let pen = self.pen(
            id,
            SchematicLayer::Sheet,
            item.child("stroke").and_then(color),
        );
        stroke.closed(self.scene, pen, &corners);
        for property in item.children_named("property") {
            let kind = match property.text_arg(0).as_deref() {
                Some(name) if super::SHEET_NAME.contains(&name) => SchematicLayer::SheetName,
                Some(name) if super::SHEET_FILE.contains(&name) => SchematicLayer::SheetFile,
                _ => SchematicLayer::Field,
            };
            self.field(property, id, kind, None, None);
        }
        for pin in item.children_named("pin") {
            self.sheet_pin(pin, id, target);
        }
    }
}

/// An arc's center on the page, for filling it as a pie the way KiCad does.
fn arc_center(item: Expr, frame: &Frame) -> Option<Point> {
    let (start, end) = start_end(item)?;
    let arc = Arc::through(start, child_point(item, "mid")?, end)?;
    Some(frame.place(arc.center))
}

/// A PNG's size in pixels and its resolution in pixels per inch, 300 without `pHYs`.
fn png_size(png: &[u8]) -> Option<(Point, f64)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if !png.starts_with(SIGNATURE) {
        return None;
    }
    let be32 = |at: usize| -> Option<u32> {
        Some(u32::from_be_bytes(png.get(at..at + 4)?.try_into().ok()?))
    };
    let mut size = None;
    let mut ppi = 300.0;
    let mut at = SIGNATURE.len();
    while at + 8 <= png.len() {
        let length = be32(at)? as usize;
        let kind = &png[at + 4..at + 8];
        let body = at + 8;
        match kind {
            b"IHDR" => size = Some(point(f64::from(be32(body)?), f64::from(be32(body + 4)?))),
            b"pHYs" if png.get(body + 8) == Some(&1) => {
                let per_meter = f64::from(be32(body)?);
                if per_meter > 0.0 {
                    ppi = per_meter * 0.0254;
                }
            }
            b"IDAT" | b"IEND" => break,
            _ => {}
        }
        at = body + length + 4;
    }
    let size = size.filter(|size| size.x > 0.0 && size.y > 0.0)?;
    Some((size, ppi))
}
