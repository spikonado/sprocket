//! KiCad's default drawing sheet: the border, grid references and title block.

use super::Painter;
use crate::geometry::{Bounds, Point, point};
use crate::read::xy;
use crate::scene::{SchematicItem, SchematicLayer};
use crate::sexpr::{Expr, Tree};
use crate::text::{HAlign, TextStyle, VAlign, pen_width};

/// `defaultDrawingSheet` from `drawing_sheet_default_description.cpp`.
const DEFAULT: &str = r#"(kicad_wks (version 20210606) (generator pl_editor)
(setup (textsize 1.5 1.5)(linewidth 0.15)(textlinewidth 0.15)
(left_margin 10)(right_margin 10)(top_margin 10)(bottom_margin 10))
(rect (name "") (start 110 34) (end 2 2) (comment "rect around the title block"))
(rect (name "") (start 0 0 ltcorner) (end 0 0) (repeat 2) (incrx 2) (incry 2))
(line (name "") (start 50 2 ltcorner) (end 50 0 ltcorner) (repeat 30) (incrx 50))
(tbtext "1" (name "") (pos 25 1 ltcorner) (font (size 1.3 1.3)) (repeat 100) (incrx 50))
(line (name "") (start 50 2 lbcorner) (end 50 0 lbcorner) (repeat 30) (incrx 50))
(tbtext "1" (name "") (pos 25 1 lbcorner) (font (size 1.3 1.3)) (repeat 100) (incrx 50))
(line (name "") (start 0 50 ltcorner) (end 2 50 ltcorner) (repeat 30) (incry 50))
(tbtext "A" (name "") (pos 1 25 ltcorner) (font (size 1.3 1.3)) (justify center) (repeat 100) (incry 50))
(line (name "") (start 0 50 rtcorner) (end 2 50 rtcorner) (repeat 30) (incry 50))
(tbtext "A" (name "") (pos 1 25 rtcorner) (font (size 1.3 1.3)) (justify center) (repeat 100) (incry 50))
(tbtext "Date: ${ISSUE_DATE}" (name "") (pos 87 6.9))
(line (name "") (start 110 5.5) (end 2 5.5))
(tbtext "${KICAD_VERSION}" (name "") (pos 109 4.1) (comment "Kicad version"))
(line (name "") (start 110 8.5) (end 2 8.5))
(tbtext "Rev: ${REVISION}" (name "") (pos 24 6.9) (font bold))
(tbtext "Size: ${PAPER}" (name "") (pos 109 6.9) (comment "Paper format name"))
(tbtext "Id: ${#}/${##}" (name "") (pos 24 4.1) (comment "Sheet id"))
(line (name "") (start 110 12.5) (end 2 12.5))
(tbtext "Title: ${TITLE}" (name "") (pos 109 10.7) (font (size 2 2) bold italic))
(tbtext "File: ${FILENAME}" (name "") (pos 109 14.3))
(line (name "") (start 110 18.5) (end 2 18.5))
(tbtext "Sheet: ${SHEETPATH}" (name "") (pos 109 17))
(tbtext "${COMPANY}" (name "") (pos 109 20) (font bold) (comment "Company name"))
(tbtext "${COMMENT1}" (name "") (pos 109 23) (comment "Comment 0"))
(tbtext "${COMMENT2}" (name "") (pos 109 26) (comment "Comment 1"))
(tbtext "${COMMENT3}" (name "") (pos 109 29) (comment "Comment 2"))
(tbtext "${COMMENT4}" (name "") (pos 109 32) (comment "Comment 3"))
(line (name "") (start 90 8.5) (end 90 5.5))
(line (name "") (start 26 8.5) (end 26 2))
)"#;

const LINE_WIDTH: f64 = 0.15;
const TEXT_SIZE: f64 = 1.5;
const MARGIN: f64 = 10.0;

/// The page area inside the margins that positions are measured from.
struct Corners {
    lt: Point,
    rb: Point,
}

impl Corners {
    /// `DS_DATA_ITEM::GetStartPos`: `(x y corner)` measured inward from a margin corner.
    fn place(&self, p: Point, corner: &str) -> Point {
        match corner {
            "ltcorner" => self.lt + p,
            "rtcorner" => point(self.rb.x - p.x, self.lt.y + p.y),
            "lbcorner" => point(self.lt.x + p.x, self.rb.y - p.y),
            _ => self.rb - p,
        }
    }
}

/// A position with its corner, as `(start 50 2 ltcorner)` writes it.
fn corner_point(item: Expr, name: &str) -> (Point, String) {
    let entry = item.child(name);
    let p = entry.and_then(xy).unwrap_or_default();
    let corner = entry
        .and_then(|entry| entry.text_arg(2))
        .map_or_else(|| "rbcorner".to_owned(), |corner| corner.into_owned());
    (p, corner)
}

impl Painter<'_, '_, '_> {
    pub(super) fn worksheet(&mut self) {
        let tree = Tree::file(DEFAULT, "kicad_wks").expect("the default drawing sheet parses");
        let [width, height] = self.paper();
        let corners = Corners {
            lt: point(MARGIN, MARGIN),
            rb: point(width - MARGIN, height - MARGIN),
        };
        let id = self.add(None, SchematicItem::Shape);
        let pen = self.pen(id, SchematicLayer::Worksheet, None);
        for item in tree.root().args() {
            let kind = item.head().unwrap_or_default();
            let repeat = item.number_value("repeat").unwrap_or(1.0).max(1.0) as usize;
            let step = point(
                item.number_value("incrx").unwrap_or(0.0),
                item.number_value("incry").unwrap_or(0.0),
            );
            let (start, start_corner) =
                corner_point(item, if kind == "tbtext" { "pos" } else { "start" });
            let (end, end_corner) = corner_point(item, "end");
            // `IsInsidePage`: repeats stop where they walk off the margin box, which grows to
            // hold the first copy.
            let mut page = Bounds::EMPTY;
            page.include(corners.lt, 0.0);
            page.include(corners.rb, 0.0);
            page.include(corners.place(start, &start_corner), 0.0);
            if kind != "tbtext" {
                page.include(corners.place(end, &end_corner), 0.0);
            }
            let inside = |p: Point| {
                p.x >= page.min.x && p.x <= page.max.x && p.y >= page.min.y && p.y <= page.max.y
            };
            for index in 0..repeat {
                let offset = step * index as f64;
                let a = corners.place(start + offset, &start_corner);
                let b = corners.place(end + offset, &end_corner);
                if index > 0 && (!inside(a) || (kind != "tbtext" && !inside(b))) {
                    continue;
                }
                match kind {
                    "line" => self.scene.segment(pen, a, b, LINE_WIDTH),
                    "rect" => {
                        let outline = [a, point(b.x, a.y), b, point(a.x, b.y)];
                        self.scene.polyline(pen, &outline, LINE_WIDTH, true);
                    }
                    "tbtext" => {
                        let raw = item.text_arg(0).unwrap_or_default();
                        let label = if repeat > 1 {
                            increment(&raw, index)
                        } else {
                            self.expand(&raw, None).into_owned()
                        };
                        let style = text_style(item);
                        self.draw_text(pen, &label, a, &style);
                    }
                    _ => {}
                }
            }
        }
    }
}

fn text_style(item: Expr) -> TextStyle {
    let font = item.child("font");
    let size = font
        .and_then(|font| font.child("size"))
        .and_then(xy)
        .unwrap_or(point(TEXT_SIZE, TEXT_SIZE));
    let bold = font.is_some_and(|font| font.has_flag("bold"));
    let justify = item.child("justify");
    let justified = |flag: &str| justify.is_some_and(|justify| justify.has_flag(flag));
    TextStyle {
        size,
        // Bold sheet text gets an automatic width, the rest the sheet's text line width.
        pen_width: pen_width(if bold { 0.0 } else { LINE_WIDTH }, size, bold, false),
        degrees: 0.0,
        mirrored: false,
        italic: font.is_some_and(|font| font.has_flag("italic")),
        h_align: if justified("center") {
            HAlign::Center
        } else if justified("right") {
            HAlign::Right
        } else {
            HAlign::Left
        },
        v_align: if justified("top") {
            VAlign::Top
        } else if justified("bottom") {
            VAlign::Bottom
        } else {
            VAlign::Center
        },
        line_spacing: 1.0,
    }
}

/// Steps the last letter or number of a repeated label, as `STRING_INCREMENTER` does for
/// the border's `1, 2, …` and `A, B, …, Z, AA, …`.
pub(super) fn increment(label: &str, step: usize) -> String {
    if let Ok(number) = label.parse::<usize>() {
        return (number + step).to_string();
    }
    let mut chars = label.chars();
    match (chars.next(), chars.next()) {
        (Some(letter @ 'A'..='Z'), None) => {
            let mut index = (letter as usize - 'A' as usize) + step;
            let mut out = Vec::new();
            loop {
                out.push(char::from(b'A' + (index % 26) as u8));
                if index < 26 {
                    break;
                }
                index = index / 26 - 1;
            }
            out.iter().rev().collect()
        }
        _ => label.to_owned(),
    }
}
