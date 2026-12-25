//! Readers for values that board and schematic files write the same way.

use std::borrow::Cow;

use crate::geometry::{Arc, Point, point};
use crate::sexpr::Expr;

/// The first two numbers of a list, as in `(start 1 2)`.
pub fn xy(list: Expr) -> Option<Point> {
    Some(point(list.number_arg(0)?, list.number_arg(1)?))
}

pub fn child_point(item: Expr, name: &str) -> Option<Point> {
    xy(item.child(name)?)
}

/// Whether a `(name yes|no)` flag of an optional list is on. A missing list or flag means on.
pub fn enabled(item: Option<Expr>, name: &str) -> bool {
    item.is_none_or(|item| item.child(name).is_none() || item.flag(name))
}

/// The points of a `(pts …)` list, with `(arc …)` entries tessellated.
pub fn points(pts: Expr) -> Vec<Point> {
    let mut out = Vec::new();
    for entry in pts.args() {
        match entry.head() {
            Some("xy") => out.extend(xy(entry)),
            Some("arc") => {
                let (Some(start), Some(mid), Some(end)) = (
                    child_point(entry, "start"),
                    child_point(entry, "mid"),
                    child_point(entry, "end"),
                ) else {
                    continue;
                };
                match Arc::through(start, mid, end) {
                    Some(arc) => out.extend(arc.points()),
                    None => out.extend([start, end]),
                }
            }
            _ => {}
        }
    }
    out
}

/// Reverses KiCad's escapes for net names and labels, such as `{slash}`.
pub fn unescape(name: &str) -> String {
    if !name.contains('{') {
        return name.to_owned();
    }
    const ESCAPES: [(&str, &str); 14] = [
        ("{slash}", "/"),
        ("{backslash}", "\\"),
        ("{lt}", "<"),
        ("{gt}", ">"),
        ("{colon}", ":"),
        ("{dblquote}", "\""),
        ("{quote}", "'"),
        ("{bar}", "|"),
        ("{comma}", ","),
        ("{space}", " "),
        ("{dollar}", "$"),
        ("{tab}", "\t"),
        ("{return}", "\n"),
        ("{brace}", "{"),
    ];
    let mut out = String::with_capacity(name.len());
    let mut rest = name;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        rest = &rest[open..];
        match ESCAPES.iter().find(|(escape, _)| rest.starts_with(escape)) {
            Some((escape, plain)) => {
                out.push_str(plain);
                rest = &rest[escape.len()..];
            }
            None => {
                out.push('{');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Replaces each `${NAME}` that `lookup` knows, leaving the others as written.
pub fn expand<'t, 'v>(
    text: &'t str,
    lookup: impl Fn(&str) -> Option<Cow<'v, str>>,
) -> Cow<'t, str> {
    if !text.contains("${") {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("${") {
        let Some(close) = rest[open..].find('}') else {
            break;
        };
        out.push_str(&rest[..open]);
        match lookup(&rest[open + 2..open + close]) {
            Some(value) => out.push_str(&value),
            None => out.push_str(&rest[open..=open + close]),
        }
        rest = &rest[open + close + 1..];
    }
    out.push_str(rest);
    Cow::Owned(out)
}
