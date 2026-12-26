//! Net labels and sheet pins after `sch_label.cpp` and `sch_sheet_pin.cpp`.

use super::{Effects, MIL, Painter, Scope, at};
use crate::geometry::{Point, point};
use crate::read::unescape;
use crate::scene::{LabelKind, SchematicItem, SchematicLayer};
use crate::sexpr::Expr;
use crate::text::{HAlign, VAlign, text_width};

/// `SPIN_STYLE`: which side of its anchor a label's text sits on.
#[derive(Clone, Copy, PartialEq)]
enum Spin {
    Left,
    Up,
    Right,
    Bottom,
}

impl Spin {
    fn from_degrees(degrees: f64) -> Spin {
        match degrees.rem_euclid(360.0).round() as i64 {
            90 => Spin::Up,
            180 => Spin::Left,
            270 => Spin::Bottom,
            _ => Spin::Right,
        }
    }

    /// A sheet pin's spin from the side its angle names.
    fn of_sheet_side(degrees: f64) -> Spin {
        match degrees.rem_euclid(360.0).round() as i64 {
            90 => Spin::Bottom,
            180 => Spin::Right,
            270 => Spin::Up,
            _ => Spin::Left,
        }
    }

    fn index(self) -> usize {
        self as usize
    }

    fn is_vertical(self) -> bool {
        matches!(self, Spin::Up | Spin::Bottom)
    }

    /// Turns a point drawn for `Left` to this spin, as `CreateGraphicShape` does.
    fn turn(self, p: Point) -> Point {
        match self {
            Spin::Left => p,
            Spin::Up => p.rotated(-90.0),
            Spin::Right => p.rotated(180.0),
            Spin::Bottom => p.rotated(90.0),
        }
    }

    fn h_align(self) -> HAlign {
        match self {
            Spin::Right | Spin::Up => HAlign::Left,
            Spin::Left | Spin::Bottom => HAlign::Right,
        }
    }
}

/// `TemplateShape` rows for input, output, bidirectional and tri-state, and passive, by spin,
/// in units of half the text height.
const TEMPLATES: [[&[i8]; 4]; 4] = [
    [
        &[0, 0, -1, -1, -2, -1, -2, 1, -1, 1, 0, 0],
        &[0, 0, 1, -1, 1, -2, -1, -2, -1, -1, 0, 0],
        &[0, 0, 1, 1, 2, 1, 2, -1, 1, -1, 0, 0],
        &[0, 0, 1, 1, 1, 2, -1, 2, -1, 1, 0, 0],
    ],
    [
        &[-2, 0, -1, 1, 0, 1, 0, -1, -1, -1, -2, 0],
        &[0, -2, 1, -1, 1, 0, -1, 0, -1, -1, 0, -2],
        &[2, 0, 1, -1, 0, -1, 0, 1, 1, 1, 2, 0],
        &[0, 2, 1, 1, 1, 0, -1, 0, -1, 1, 0, 2],
    ],
    [
        &[0, 0, -1, -1, -2, 0, -1, 1, 0, 0],
        &[0, 0, -1, -1, 0, -2, 1, -1, 0, 0],
        &[0, 0, 1, -1, 2, 0, 1, 1, 0, 0],
        &[0, 0, -1, 1, 0, 2, 1, 1, 0, 0],
    ],
    [
        &[0, -1, -2, -1, -2, 1, 0, 1, 0, -1],
        &[1, 0, 1, -2, -1, -2, -1, 0, 1, 0],
        &[0, -1, 2, -1, 2, 1, 0, 1, 0, -1],
        &[1, 0, 1, 2, -1, 2, -1, 0, 1, 0],
    ],
];

fn template_row(shape: &str) -> usize {
    match shape {
        "input" => 0,
        "output" => 1,
        "bidirectional" | "tri_state" => 2,
        _ => 3,
    }
}

struct Label {
    text: String,
    anchor: Point,
    spin: Spin,
    effects: Effects,
    shape: String,
}

impl Painter<'_, '_, '_> {
    fn read_label(&self, item: Expr, spin: fn(f64) -> Spin) -> Label {
        let raw = unescape(&item.text_arg(0).unwrap_or_default());
        let (anchor, degrees) = at(item);
        Label {
            text: self.expand(&raw, None).into_owned(),
            anchor,
            spin: spin(degrees),
            effects: Effects::read(item),
            shape: item.value("shape").unwrap_or_default().into_owned(),
        }
    }

    fn label_item(&mut self, label: &Label, kind: LabelKind, parent: Option<u32>) -> u32 {
        let info = match kind {
            LabelKind::Hierarchical if parent.is_some() => SchematicItem::SheetPin {
                text: label.text.clone(),
            },
            _ => SchematicItem::Label {
                text: label.text.clone(),
                label_kind: kind,
            },
        };
        self.add(parent, info)
    }

    /// Draws a label's text at `offset` from its anchor, with `v_align` across it.
    fn label_text(
        &mut self,
        id: u32,
        layer: SchematicLayer,
        label: &Label,
        offset: Point,
        v_align: VAlign,
    ) {
        if label.effects.hidden || label.text.is_empty() {
            return;
        }
        let pen = self.pen(id, layer, label.effects.color);
        let mut style = label.effects.style(
            self.settings.line_width,
            if label.spin.is_vertical() { 90.0 } else { 0.0 },
        );
        style.h_align = label.spin.h_align();
        style.v_align = v_align;
        self.draw_text(pen, &label.text, label.anchor + offset, &style);
    }

    /// Draws a label's text above its anchor, as local and directive labels place it.
    fn label_text_above(&mut self, id: u32, layer: SchematicLayer, label: &Label) {
        let distance = self.text_offset(label) + label.effects.pen_width(0.0);
        let offset = if label.spin.is_vertical() {
            point(-distance, 0.0)
        } else {
            point(0.0, -distance)
        };
        self.label_text(id, layer, label, offset, VAlign::Bottom);
    }

    fn label_fields(&mut self, item: Expr, id: u32) {
        for property in item.children_named("property") {
            self.field(property, id, SchematicLayer::Field, None, None);
        }
    }

    /// `GetTextOffset`: the gap between a label's anchor and its text.
    fn text_offset(&self, label: &Label) -> f64 {
        self.settings.text_offset_ratio * label.effects.size.y
    }

    pub(super) fn local_label(&mut self, item: Expr) {
        let label = self.read_label(item, Spin::from_degrees);
        let id = self.label_item(&label, LabelKind::Local, None);
        self.connect_label(id, &label, Scope::Page(self.page));
        self.label_text_above(id, SchematicLayer::Label, &label);
        self.label_fields(item, id);
    }

    fn connect_label(&mut self, id: u32, label: &Label, scope: Scope) {
        self.connect(id, label.anchor, None, Some((scope, &label.text)));
    }

    pub(super) fn global_label(&mut self, item: Expr) {
        let label = self.read_label(item, Spin::from_degrees);
        let id = self.label_item(&label, LabelKind::Global, None);
        self.connect_label(id, &label, Scope::Global);
        let size = label.effects.size.y;
        let margin = self.settings.label_size_ratio * size;
        let half = size / 2.0 + margin;
        let line = label.effects.pen_width(0.0);
        let style = label.effects.style(self.settings.line_width, 0.0);
        let length = text_width(&label.text, &style) + 2.0 * margin;
        let (x, y) = (length + line, half + line);
        let mut outline = [
            point(0.0, 0.0),
            point(0.0, -y),
            point(-x, -y),
            point(-x, 0.0),
            point(-x, y),
            point(0.0, y),
        ];
        let mut shift = 0.0;
        match label.shape.as_str() {
            "input" => {
                shift = -half;
                outline[0].x += half;
            }
            "output" => outline[3].x -= half,
            "bidirectional" | "tri_state" => {
                shift = -half;
                outline[0].x += half;
                outline[3].x -= half;
            }
            _ => {}
        }
        let mut points: Vec<Point> = outline
            .iter()
            .map(|&p| label.anchor + label.spin.turn(point(p.x + shift, p.y)))
            .collect();
        points.push(points[0]);
        let pen = self.pen(id, SchematicLayer::GlobalLabel, label.effects.color);
        let width = label.effects.pen_width(self.settings.line_width);
        self.scene.polyline(pen, &points, width, false);

        let mut horizontal = margin;
        if matches!(
            label.shape.as_str(),
            "input" | "bidirectional" | "tri_state"
        ) {
            horizontal += size * 3.0 / 4.0;
        }
        let vertical = size * 0.0715;
        let offset = match label.spin {
            Spin::Left => point(-horizontal, vertical),
            Spin::Up => point(vertical, -horizontal),
            Spin::Right => point(horizontal, vertical),
            Spin::Bottom => point(vertical, horizontal),
        };
        self.label_text(
            id,
            SchematicLayer::GlobalLabel,
            &label,
            offset,
            VAlign::Center,
        );
        self.label_fields(item, id);
    }

    pub(super) fn hierarchical_label(&mut self, item: Expr) {
        let label = self.read_label(item, Spin::from_degrees);
        let id = self.label_item(&label, LabelKind::Hierarchical, None);
        self.connect_label(id, &label, Scope::Page(self.page));
        let row = template_row(&label.shape);
        self.hier_shape(id, SchematicLayer::HierLabel, &label, row);
        self.label_fields(item, id);
    }

    /// A sheet pin joins the hierarchical labels of the page its sheet opens.
    pub(super) fn sheet_pin(&mut self, pin: Expr, sheet: u32, target: Option<u32>) {
        let label = Label {
            shape: pin.text_arg(1).unwrap_or_default().into_owned(),
            ..self.read_label(pin, Spin::of_sheet_side)
        };
        let id = self.label_item(&label, LabelKind::Hierarchical, Some(sheet));
        match target {
            Some(target) => self.connect_label(id, &label, Scope::Page(target)),
            None => self.connect(id, label.anchor, None, None),
        }
        // Sheet pins point the other way from the labels they connect to.
        let row = match template_row(&label.shape) {
            0 => 1,
            1 => 0,
            row => row,
        };
        self.hier_shape(id, SchematicLayer::SheetPin, &label, row);
        self.scene.merge_bounds(sheet, id);
    }

    fn hier_shape(&mut self, id: u32, layer: SchematicLayer, label: &Label, row: usize) {
        let half = label.effects.size.y / 2.0;
        let points: Vec<Point> = TEMPLATES[row][label.spin.index()]
            .chunks(2)
            .map(|pair| label.anchor + point(f64::from(pair[0]), f64::from(pair[1])) * half)
            .collect();
        let pen = self.pen(id, layer, label.effects.color);
        let width = label.effects.pen_width(self.settings.line_width);
        self.scene.polyline(pen, &points, width, false);
        let distance = self.text_offset(label) + label.effects.size.x;
        let offset = match label.spin {
            Spin::Left => point(-distance, 0.0),
            Spin::Up => point(0.0, -distance),
            Spin::Right => point(distance, 0.0),
            Spin::Bottom => point(0.0, distance),
        };
        self.label_text(id, layer, label, offset, VAlign::Center);
    }

    pub(super) fn directive_label(&mut self, item: Expr) {
        let label = self.read_label(item, Spin::from_degrees);
        let id = self.label_item(&label, LabelKind::Directive, None);
        self.connect(id, label.anchor, None, None);
        let length = item.number_value("length").unwrap_or(100.0 * MIL);
        let symbol = 20.0 * MIL;
        let raw: Vec<Point> = match label.shape.as_str() {
            "dot" | "round" => {
                let size = if label.shape == "dot" {
                    symbol * 0.7
                } else {
                    symbol
                };
                vec![
                    point(0.0, 0.0),
                    point(0.0, length - size),
                    point(0.0, length),
                ]
            }
            "diamond" => vec![
                point(0.0, 0.0),
                point(0.0, length - symbol),
                point(-2.0 * symbol, length),
                point(0.0, length + symbol),
                point(2.0 * symbol, length),
                point(0.0, length - symbol),
                point(0.0, 0.0),
            ],
            "rectangle" => {
                let size = symbol * 0.8;
                vec![
                    point(0.0, 0.0),
                    point(0.0, length - size),
                    point(-2.0 * size, length - size),
                    point(-2.0 * size, length + size),
                    point(2.0 * size, length + size),
                    point(2.0 * size, length - size),
                    point(0.0, length - size),
                    point(0.0, 0.0),
                ]
            }
            _ => Vec::new(),
        };
        let points: Vec<Point> = raw
            .into_iter()
            .map(|p| label.anchor + label.spin.turn(p))
            .collect();
        let pen = self.pen(id, SchematicLayer::Directive, label.effects.color);
        let width = label.effects.pen_width(self.settings.line_width);
        match label.shape.as_str() {
            "dot" | "round" if points.len() == 3 => {
                self.scene.segment(pen, points[0], points[1], width);
                let radius = (points[2] - points[1]).length();
                let stroke = if label.shape == "dot" { 0.0 } else { width };
                self.scene.circle(pen, points[2], radius, stroke);
            }
            _ => self.scene.polyline(pen, &points, width, false),
        }
        self.label_text_above(id, SchematicLayer::Directive, &label);
        self.label_fields(item, id);
    }
}
