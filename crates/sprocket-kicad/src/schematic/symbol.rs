//! Placed symbols: their library body for the placed unit and body style, pins and fields.

use std::collections::HashMap;

use super::items::ShapeLayers;
use super::pin::PinText;
use super::worksheet::increment;
use super::{Effects, Frame, MIL, Orientation, Painter, Scope, at};
use crate::geometry::{Bounds, Point, point};
use crate::read::unescape;
use crate::scene::{Pen, SchematicItem, SchematicLayer, Symbol};
use crate::sexpr::Expr;
use crate::text::{HAlign, VAlign, text_width};

const BODY_LAYERS: ShapeLayers = ShapeLayers {
    stroke: SchematicLayer::Body,
    fill: SchematicLayer::BodyFill,
};

/// KiCad's `DEFAULT_PIN_NAME_OFFSET`.
const PIN_NAME_OFFSET: f64 = 20.0 * MIL;

impl<'t, 'a> Painter<'_, 't, 'a> {
    pub(super) fn symbol(&mut self, item: Expr) {
        let lib_id = item.value("lib_id").unwrap_or_default().into_owned();
        let lib_name = item.value("lib_name");
        let lib = self
            .lib_symbols
            .get(lib_name.as_deref().unwrap_or(&lib_id))
            .copied();
        let uuid = item.value("uuid").unwrap_or_default().into_owned();
        let (instance_reference, instance_unit) = self.instance(item, &uuid);
        let unit = instance_unit
            .or_else(|| item.number_value("unit").map(|unit| unit as i64))
            .unwrap_or(1);
        let body_style = item
            .number_value("body_style")
            .or_else(|| item.number_value("convert"))
            .map_or(1, |style| style as i64);
        let unit_count = lib.map_or(1, |lib| {
            sub_symbols(lib).map(|(_, unit, _)| unit).max().unwrap_or(1)
        });
        let suffix = (unit_count > 1).then(|| increment("A", unit.max(1) as usize - 1));

        let properties: Vec<(String, String)> = item
            .children_named("property")
            .filter_map(|property| {
                Some((
                    property.text_arg(0)?.into_owned(),
                    property.text_arg(1).unwrap_or_default().into_owned(),
                ))
            })
            .collect();
        let property = |name: &str| {
            properties
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
                .unwrap_or_default()
        };
        let reference = instance_reference.unwrap_or_else(|| property("Reference"));
        let full_reference = format!("{reference}{}", suffix.as_deref().unwrap_or(""));
        let mut lookup: HashMap<String, String> = properties
            .iter()
            .map(|(name, value)| (name.to_uppercase(), value.clone()))
            .collect();
        lookup.insert("REFERENCE".to_owned(), full_reference.clone());
        let value = self.expand(&property("Value"), Some(&lookup)).into_owned();
        lookup.insert("VALUE".to_owned(), value.clone());
        let dnp = item.flag("dnp");
        let page_path = &self.hierarchy.pages[self.page as usize].path;
        let path = format!("{}/{uuid}", page_path.trim_end_matches('/'));
        let id = self.add(
            None,
            SchematicItem::Symbol(Symbol {
                reference: reference.clone(),
                value: value.clone(),
                footprint: property("Footprint"),
                lib_id,
                unit: suffix,
                path,
                dnp,
                fields: properties.clone(),
            }),
        );

        let frame = Frame {
            origin: at(item).0,
            orientation: Orientation::of_symbol(item),
            library: true,
        };
        let mut pins = Vec::new();
        if let Some(lib) = lib {
            for (sub, sub_unit, sub_style) in sub_symbols(lib) {
                if (sub_unit != 0 && sub_unit != unit)
                    || (sub_style != 0 && sub_style != body_style)
                {
                    continue;
                }
                for child in sub.args() {
                    // KiCad shows private items only in the symbol editor.
                    if child.has_flag("private") {
                        continue;
                    }
                    match child.head() {
                        Some("pin") => pins.push(child),
                        Some("text") => self.library_text(child, id, &frame, &lookup),
                        Some("text_box") => self.shape(child, "rectangle", id, &frame, BODY_LAYERS),
                        Some(name) if super::items::is_shape(name) => {
                            self.shape(child, name, id, &frame, BODY_LAYERS);
                        }
                        _ => {}
                    }
                }
            }
        }
        let body = self.scene.bounds(id);
        let mut with_pins = body;
        if let Some(lib) = lib {
            // A power symbol's input pin joins the net named by its value.
            let power =
                lib.child("power")
                    .map(|power| match power.arg(0).and_then(|scope| scope.atom()) {
                        Some("local") => Scope::Page(self.page),
                        _ => Scope::Global,
                    });
            let names = lib.child("pin_names");
            let text = PinText {
                names_inside: names
                    .and_then(|names| names.number_value("offset"))
                    .unwrap_or(PIN_NAME_OFFSET),
                show_names: !names.is_some_and(|names| names.flag("hide")),
                show_numbers: !lib
                    .child("pin_numbers")
                    .is_some_and(|numbers| numbers.flag("hide")),
            };
            for pin in pins {
                let number = pin
                    .child("number")
                    .and_then(|number| number.text_arg(0))
                    .unwrap_or_default();
                // A flag such as PWR_FLAG has an output pin, which names nothing.
                let is_input = pin.arg(0).and_then(|kind| kind.atom()) == Some("power_in");
                let pin_name = pin
                    .child("name")
                    .and_then(|name| name.text_arg(0))
                    .map(|name| unescape(&name))
                    .unwrap_or_default();
                let name = match &power {
                    _ if !is_input => None,
                    Some(scope) => Some((scope.clone(), value.as_str())),
                    // KiCad's legacy power pins: hidden ones join the global net they name.
                    None => pin
                        .flag("hide")
                        .then_some((Scope::Global, pin_name.as_str()))
                        .filter(|(_, name)| !matches!(*name, "" | "~")),
                };
                match self.pin(pin, id, &frame, text) {
                    Some((pin_id, tip)) => {
                        self.scene.merge_bounds(id, pin_id);
                        with_pins.include(tip, 0.0);
                        self.connect(pin_id, tip, Some((&reference, &number)), name);
                    }
                    // A power symbol stands in for its hidden pin. Another symbol's hidden pins
                    // can be on different nets, so they connect without an item.
                    None => {
                        let item = power.is_some().then_some(id);
                        let tip = frame.place(at(pin).0);
                        self.connect(item, tip, Some((&reference, &number)), name);
                    }
                }
            }
        }
        if dnp {
            self.dnp_cross(id, body, with_pins);
        }
        for property in item.children_named("property") {
            let name = property.text_arg(0).unwrap_or_default();
            let (kind, text) = match name.as_ref() {
                "Reference" => (SchematicLayer::Reference, full_reference.clone()),
                "Value" => (SchematicLayer::Value, value.clone()),
                _ => {
                    let raw = property.text_arg(1).unwrap_or_default();
                    (
                        SchematicLayer::Field,
                        self.expand(&raw, Some(&lookup)).into_owned(),
                    )
                }
            };
            self.field(property, id, kind, Some(&frame), Some(text));
        }
    }

    /// This page's reference and unit for a symbol: KiCad 7+ `instances`, then KiCad 6's root
    /// `symbol_instances`.
    fn instance(&self, item: Expr, uuid: &str) -> (Option<String>, Option<i64>) {
        let current = item
            .child("instances")
            .into_iter()
            .flat_map(|instances| instances.children_named("project"))
            .flat_map(|project| project.children_named("path"))
            .find(|path| path.text_arg(0).as_deref() == Some(self.instance.as_str()));
        if let Some(path) = current {
            return (
                path.value("reference")
                    .map(|reference| reference.into_owned()),
                path.number_value("unit").map(|unit| unit as i64),
            );
        }
        let page = &self.hierarchy.pages[self.page as usize].path;
        let key = match page.as_str() {
            "/" => format!("/{uuid}"),
            page => format!("{page}/{uuid}"),
        };
        match self
            .hierarchy
            .root_info()
            .and_then(|info| info.legacy_symbols.get(&key))
        {
            Some((reference, unit)) => (Some(reference.clone()), *unit),
            None => (None, None),
        }
    }

    /// `SCH_SYMBOL::PlotDNP`: a cross over the body, grown toward the pin tips.
    fn dnp_cross(&mut self, id: u32, body: Bounds, with_pins: Bounds) {
        if body.is_empty() {
            return;
        }
        let reach = point(
            (body.min.x - with_pins.min.x).max(with_pins.max.x - body.max.x),
            (body.min.y - with_pins.min.y).max(with_pins.max.y - body.max.y),
        );
        let margin_x = (reach.x * 0.6).max(reach.y * 0.3);
        let margin = point(margin_x, (reach.y * 0.6).max(margin_x * 0.3));
        let (min, max) = (body.min - margin, body.max + margin);
        let pen = self.pen(id, SchematicLayer::Dnp, None);
        let width = 3.0 * self.settings.line_width;
        self.scene.segment(pen, min, max, width);
        self.scene
            .segment(pen, point(max.x, min.y), point(min.x, max.y), width);
    }

    fn library_text(
        &mut self,
        text: Expr,
        id: u32,
        frame: &Frame,
        lookup: &HashMap<String, String>,
    ) {
        let effects = Effects::read(text);
        if effects.hidden {
            return;
        }
        let raw = text.text_arg(0).unwrap_or_default();
        let shown = self.expand(&raw, Some(lookup)).into_owned();
        let (position, decidegrees) = at(text);
        let pen = self.pen(id, SchematicLayer::Body, effects.color);
        self.placed_text(
            pen,
            &shown,
            &effects,
            frame.place(position),
            decidegrees / 10.0,
            Some(frame),
        );
    }

    /// Draws a symbol or sheet field. `text` replaces the field's own, already expanded.
    pub(super) fn field(
        &mut self,
        property: Expr,
        parent: u32,
        kind: SchematicLayer,
        frame: Option<&Frame>,
        text: Option<String>,
    ) {
        let effects = Effects::read(property);
        let name = property.text_arg(0).unwrap_or_default();
        if effects.hidden || name == "Intersheetrefs" {
            return;
        }
        let mut text = text.unwrap_or_else(|| {
            let raw = property.text_arg(1).unwrap_or_default();
            self.expand(&raw, None).into_owned()
        });
        if text.is_empty() {
            return;
        }
        if property.flag("show_name") {
            text = format!("{name}: {text}");
        }
        let (position, degrees) = at(property);
        let pen = self.pen(parent, kind, effects.color);
        self.placed_text(pen, &text, &effects, position, degrees, frame);
    }

    /// Text in a symbol draws centered on its box after the symbol's transform, and turns a
    /// quarter with the symbol, as `SCH_FIELD::Plot` does. Other text keeps its alignment.
    fn placed_text(
        &mut self,
        pen: Pen,
        text: &str,
        effects: &Effects,
        position: Point,
        degrees: f64,
        frame: Option<&Frame>,
    ) {
        let style = effects.style(self.settings.line_width, degrees);
        let Some(frame) = frame.filter(|frame| frame.library) else {
            self.draw_text(pen, text, position, &style);
            return;
        };
        let width = text_width(text, &style) + style.pen_width;
        let height = (style.size.y + style.pen_width) * 1.17;
        let offset = point(
            match style.h_align {
                HAlign::Left => width / 2.0,
                HAlign::Center => 0.0,
                HAlign::Right => -width / 2.0,
            },
            match style.v_align {
                VAlign::Top => height / 2.0,
                VAlign::Center => 0.0,
                VAlign::Bottom => -height / 2.0,
            },
        );
        let center = position + frame.orientation.apply(offset.rotated(degrees));
        let vertical = (degrees.rem_euclid(180.0) - 90.0).abs() < 1.0;
        let turned = vertical != frame.orientation.is_quarter_turn();
        let mut style = style;
        style.degrees = if turned { 90.0 } else { 0.0 };
        style.h_align = HAlign::Center;
        style.v_align = VAlign::Center;
        self.draw_text(pen, text, center, &style);
    }
}

/// A library symbol's `<name>_<unit>_<style>` sub-symbols with their unit and body style.
fn sub_symbols<'t, 'a>(lib: Expr<'t, 'a>) -> impl Iterator<Item = (Expr<'t, 'a>, i64, i64)> {
    lib.children_named("symbol").filter_map(|sub| {
        let name = sub.text_arg(0)?;
        let mut parts = name.rsplitn(3, '_');
        let style = parts.next()?.parse().ok()?;
        let unit = parts.next()?.parse().ok()?;
        Some((sub, unit, style))
    })
}
