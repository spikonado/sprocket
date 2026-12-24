//! Symbol pins after `SCH_PIN::PlotPinType` and `SCH_PIN::PlotPinTexts`.

use super::{Effects, Frame, MIL, Painter, at};
use crate::geometry::{Point, point};
use crate::scene::{SchematicItem, SchematicLayer};
use crate::sexpr::Expr;
use crate::text::{HAlign, TextStyle, VAlign};

/// `TARGET_PIN_RADIUS`, the half-size of a no-connect pin's cross.
const NC_RADIUS: f64 = 15.0 * MIL;
/// `PIN_TEXT_MARGIN`.
const TEXT_MARGIN: f64 = 4.0 * MIL;

#[derive(Clone, Copy)]
pub(super) struct PinText {
    /// Names sit this far inside the body, or above the pin when 0.
    pub names_inside: f64,
    pub show_names: bool,
    pub show_numbers: bool,
}

impl Painter<'_, '_, '_> {
    /// Draws a pin as its own item under `parent`, unless it's hidden, and returns it with
    /// its connection point.
    pub(super) fn pin(
        &mut self,
        pin: Expr,
        parent: u32,
        frame: &Frame,
        text: PinText,
    ) -> Option<(u32, Point)> {
        if pin.flag("hide") {
            return None;
        }
        let electrical = pin.text_arg(0).unwrap_or_default().into_owned();
        let shape = pin.text_arg(1).unwrap_or_default();
        let label = |name: &str| {
            let entry = pin.child(name);
            let text = entry
                .and_then(|entry| entry.text_arg(0))
                .map(|text| text.into_owned())
                .filter(|text| text != "~")
                .unwrap_or_default();
            (text, entry.map(Effects::read))
        };
        let (name, name_effects) = label("name");
        let (number, number_effects) = label("number");
        let id = self.add(
            Some(parent),
            SchematicItem::Pin {
                number: number.clone(),
                name: name.clone(),
                electrical: electrical.clone(),
            },
        );
        let (position, degrees) = at(pin);
        let length = pin.number_value("length").unwrap_or(100.0 * MIL);
        let (sin, cos) = degrees.to_radians().sin_cos();
        let direction = frame.direction(point(cos.round(), sin.round()));
        let start = frame.place(position);
        let end = start + direction * length;
        let line = self.settings.line_width;
        let pen = self.pen(id, SchematicLayer::Pin, None);

        let name_size = name_effects.map_or(1.27, |effects| effects.size.y);
        let number_size = number_effects.map_or(1.27, |effects| effects.size.y);
        let symbol_size = self.settings.pin_symbol_size;
        let internal = if symbol_size > 0.0 {
            symbol_size
        } else if name_size != 0.0 {
            name_size / 2.0
        } else {
            number_size / 2.0
        };
        let external = if symbol_size > 0.0 {
            symbol_size
        } else {
            number_size / 2.0
        };
        // `MapX1`/`MapY1` point from the body end back toward the connection point.
        let map = -direction;
        let at_end = |dx: f64, dy: f64| end + point(dx, dy);
        let mut lines: Vec<Vec<Point>> = Vec::new();
        let horizontal = map.y.abs() < 0.5;
        match shape.as_ref() {
            "inverted" | "inverted_clock" => {
                self.scene.circle(pen, end + map * external, external, line);
                lines.push(vec![end + map * (external * 2.0), start]);
            }
            "edge_clock_high" => {
                let d = internal;
                lines.push(if horizontal {
                    vec![
                        at_end(0.0, d),
                        at_end(map.x * d * 2.0, 0.0),
                        at_end(0.0, -d),
                    ]
                } else {
                    vec![
                        at_end(d, 0.0),
                        at_end(0.0, map.y * d * 2.0),
                        at_end(-d, 0.0),
                    ]
                });
                lines.push(vec![end + map * (d * 2.0), start]);
            }
            _ => lines.push(vec![end, start]),
        }
        if matches!(shape.as_ref(), "clock" | "inverted_clock" | "clock_low") {
            let d = internal;
            lines.push(if horizontal {
                vec![
                    at_end(0.0, d),
                    at_end(-map.x * d * 2.0, 0.0),
                    at_end(0.0, -d),
                ]
            } else {
                vec![
                    at_end(d, 0.0),
                    at_end(0.0, -map.y * d * 2.0),
                    at_end(-d, 0.0),
                ]
            });
        }
        if matches!(shape.as_ref(), "input_low" | "clock_low") {
            let d = external * 2.0;
            lines.push(if horizontal {
                vec![at_end(map.x * d, 0.0), at_end(map.x * d, -d), end]
            } else {
                vec![at_end(0.0, map.y * d), at_end(-d, map.y * d), end]
            });
        }
        match shape.as_ref() {
            "output_low" => {
                let d = external * 2.0;
                lines.push(if horizontal {
                    vec![at_end(0.0, -d), at_end(map.x * d, 0.0)]
                } else {
                    vec![at_end(-d, 0.0), at_end(0.0, map.y * d)]
                });
            }
            "non_logic" => {
                let d = external;
                let (mx, my) = (map.x, map.y);
                lines.push(vec![
                    at_end(-(mx + my) * d, -(my - mx) * d),
                    at_end((mx + my) * d, (my - mx) * d),
                ]);
                lines.push(vec![
                    at_end(-(mx - my) * d, -(my + mx) * d),
                    at_end((mx - my) * d, (my + mx) * d),
                ]);
            }
            _ => {}
        }
        if electrical == "no_connect" {
            let r = NC_RADIUS;
            lines.push(vec![start + point(-r, -r), start + point(r, r)]);
            lines.push(vec![start + point(r, -r), start + point(-r, r)]);
        }
        for points in &lines {
            self.scene.polyline(pen, points, line, false);
        }

        let draw_name = text.show_names
            && !name.is_empty()
            && name_size > 0.0
            && !name_effects.is_some_and(|effects| effects.hidden);
        let draw_number = text.show_numbers
            && !number.is_empty()
            && number_size > 0.0
            && !number_effects.is_some_and(|effects| effects.hidden);
        let text_offset = (24.0 * self.settings.text_offset_ratio).round() * MIL;
        let offset = text_offset + TEXT_MARGIN + line;
        let vertical = !horizontal;
        let middle = (start + end) * 0.5;
        let name_text = |painter: &mut Self, anchor: Point, h_align: HAlign, v_align: VAlign| {
            let pen = painter.pen(id, SchematicLayer::PinName, None);
            let style = pin_style(name_size, line, vertical, h_align, v_align);
            painter.draw_text(pen, &name, anchor, &style);
        };
        let number_text = |painter: &mut Self, anchor: Point, v_align: VAlign| {
            let pen = painter.pen(id, SchematicLayer::PinNumber, None);
            let style = pin_style(number_size, line, vertical, HAlign::Center, v_align);
            painter.draw_text(pen, &number, anchor, &style);
        };
        let inside = text.names_inside;
        if inside > 0.0 {
            if draw_name {
                // Names read along the pin, away from it, inside the body.
                let inward = -map;
                let h_align = if inward.x > 0.5 || inward.y < -0.5 {
                    HAlign::Left
                } else {
                    HAlign::Right
                };
                name_text(self, end + inward * inside, h_align, VAlign::Center);
            }
            if draw_number {
                let anchor = if vertical {
                    point(end.x - offset, middle.y)
                } else {
                    point(middle.x, end.y - offset)
                };
                number_text(self, anchor, VAlign::Bottom);
            }
        } else {
            let above = if vertical {
                point(end.x - offset, middle.y)
            } else {
                point(middle.x, end.y - offset)
            };
            let below = if vertical {
                point(end.x + offset, middle.y)
            } else {
                point(middle.x, end.y + offset)
            };
            if draw_name {
                name_text(self, above, HAlign::Center, VAlign::Bottom);
                if draw_number {
                    number_text(self, below, VAlign::Top);
                }
            } else if draw_number {
                number_text(self, above, VAlign::Bottom);
            }
        }
        Some((id, start))
    }
}

fn pin_style(size: f64, pen: f64, vertical: bool, h_align: HAlign, v_align: VAlign) -> TextStyle {
    TextStyle {
        size: point(size, size),
        pen_width: pen,
        degrees: if vertical { 90.0 } else { 0.0 },
        mirrored: false,
        italic: false,
        h_align,
        v_align,
        line_spacing: 1.0,
    }
}
