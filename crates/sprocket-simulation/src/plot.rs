//! Draws line charts as PNGs, with labels in KiCad's stroke font so no font file ships.

use anyhow::Context;
use sprocket_kicad::{HAlign, VAlign, text_strokes};
use tiny_skia::{Color, Paint, PathBuilder, Pixmap, Rect, Stroke, Transform};

const WIDTH: f32 = 960.0;
const HEIGHT: f32 = 540.0;
const LEFT: f32 = 90.0;
const RIGHT: f32 = 24.0;
const LEGEND_TOP: f32 = 44.0;
const LEGEND_ROW: f32 = 20.0;
const BOTTOM: f32 = 64.0;
const TEXT: f64 = 12.0;
const PALETTE: [(u8, u8, u8); 8] = [
    (31, 119, 180),
    (214, 39, 40),
    (44, 160, 44),
    (255, 127, 14),
    (148, 103, 189),
    (140, 86, 75),
    (227, 119, 194),
    (23, 190, 207),
];

pub struct Series {
    pub name: String,
    pub values: Vec<f64>,
}

pub struct Chart<'a> {
    pub title: &'a str,
    pub x_label: &'a str,
    pub y_label: &'a str,
    pub x: &'a [f64],
    pub log_x: bool,
    pub series: &'a [Series],
}

impl Chart<'_> {
    pub fn png(&self) -> anyhow::Result<Vec<u8>> {
        let mut pixmap =
            Pixmap::new(WIDTH as u32, HEIGHT as u32).context("Couldn't draw a plot")?;
        pixmap.fill(Color::WHITE);
        let log_x = self.log_x && self.x.iter().all(|&x| x > 0.0);
        let x_axis = Axis::new(self.x.iter().copied(), log_x);
        let mut y_axis = Axis::new(
            self.series.iter().flat_map(|s| s.values.iter().copied()),
            false,
        );
        let pad = (y_axis.max - y_axis.min) * 0.05;
        (y_axis.min, y_axis.max) = (y_axis.min - pad, y_axis.max + pad);
        let plot_width = WIDTH - LEFT - RIGHT;

        let mut legend = Vec::new();
        let (mut legend_x, mut legend_y) = (LEFT, LEGEND_TOP);
        for series in self.series {
            let width = 40.0 + text_width(&series.name);
            if legend_x > LEFT && legend_x + width > LEFT + plot_width {
                (legend_x, legend_y) = (LEFT, legend_y + LEGEND_ROW);
            }
            legend.push((legend_x, legend_y));
            legend_x += width;
        }
        let top = legend_y + LEGEND_ROW;
        let plot_height = HEIGHT - top - BOTTOM;
        let to_pixel = |x: f64, y: f64| {
            (
                LEFT + x_axis.fraction(x) as f32 * plot_width,
                top + (1.0 - y_axis.fraction(y)) as f32 * plot_height,
            )
        };

        let grid = paint((225, 225, 225));
        let ink = paint((40, 40, 40));
        for tick in x_axis.ticks() {
            let (x, _) = to_pixel(tick, y_axis.min);
            line(&mut pixmap, &[(x, top), (x, top + plot_height)], &grid, 1.0);
            label(
                &mut pixmap,
                &si(tick),
                (x, top + plot_height + 8.0),
                HAlign::Center,
                VAlign::Top,
            );
        }
        for tick in y_axis.ticks() {
            let (_, y) = to_pixel(x_axis.min, tick);
            line(
                &mut pixmap,
                &[(LEFT, y), (LEFT + plot_width, y)],
                &grid,
                1.0,
            );
            label(
                &mut pixmap,
                &si(tick),
                (LEFT - 8.0, y),
                HAlign::Right,
                VAlign::Center,
            );
        }
        if let Some(frame) = Rect::from_xywh(LEFT, top, plot_width, plot_height) {
            let stroke = Stroke {
                width: 1.0,
                ..Stroke::default()
            };
            pixmap.stroke_path(
                &PathBuilder::from_rect(frame),
                &ink,
                &stroke,
                Transform::identity(),
                None,
            );
        }

        for (index, (series, &(x, y))) in self.series.iter().zip(&legend).enumerate() {
            let color = paint(PALETTE[index % PALETTE.len()]);
            let points: Vec<_> = self
                .x
                .iter()
                .zip(&series.values)
                .filter(|(x, y)| x.is_finite() && y.is_finite())
                .map(|(&x, &y)| to_pixel(x, y))
                .collect();
            line(&mut pixmap, &points, &color, 1.5);
            line(&mut pixmap, &[(x, y), (x + 18.0, y)], &color, 3.0);
            label(
                &mut pixmap,
                &series.name,
                (x + 24.0, y),
                HAlign::Left,
                VAlign::Center,
            );
        }
        let title = format!("{} ({})", self.title, self.y_label);
        label(
            &mut pixmap,
            &title,
            (WIDTH / 2.0, 12.0),
            HAlign::Center,
            VAlign::Top,
        );
        label(
            &mut pixmap,
            self.x_label,
            (LEFT + plot_width / 2.0, HEIGHT - 14.0),
            HAlign::Center,
            VAlign::Bottom,
        );
        Ok(pixmap.encode_png()?)
    }
}

struct Axis {
    min: f64,
    max: f64,
    log: bool,
}

impl Axis {
    fn new(values: impl Iterator<Item = f64>, log: bool) -> Self {
        let (mut min, mut max) = values
            .filter(|value| value.is_finite())
            .map(|value| if log { value.log10() } else { value })
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(min, max), v| {
                (min.min(v), max.max(v))
            });
        if !min.is_finite() {
            (min, max) = (0.0, 1.0);
        }
        if max - min <= f64::EPSILON * max.abs().max(1.0) {
            let pad = if min == 0.0 { 1.0 } else { min.abs() * 0.1 };
            (min, max) = (min - pad, max + pad);
        }
        if log {
            // Rounding puts an exact decade such as log10(1e6) a hair above 6.
            (min, max) = ((min + 1e-9).floor(), (max - 1e-9).ceil());
            max = max.max(min + 1.0);
        }
        Self { min, max, log }
    }

    fn fraction(&self, value: f64) -> f64 {
        let value = if self.log { value.log10() } else { value };
        (value - self.min) / (self.max - self.min)
    }

    /// Decades on a log axis, else about six steps of 1, 2, or 5 times a power of ten.
    fn ticks(&self) -> Vec<f64> {
        if self.log {
            return (self.min as i32..=self.max as i32)
                .map(|decade| 10f64.powi(decade))
                .collect();
        }
        let rough = (self.max - self.min) / 6.0;
        let power = 10f64.powf(rough.log10().floor());
        let step = [1.0, 2.0, 5.0, 10.0]
            .into_iter()
            .map(|factor| factor * power)
            .find(|&step| step >= rough)
            .unwrap_or(10.0 * power);
        let first = (self.min / step).ceil() as i64;
        let last = (self.max / step).floor() as i64;
        (first..=last).map(|index| index as f64 * step).collect()
    }
}

/// Formats a value with an SI prefix and up to three significant digits, as in `4.7k`.
pub fn si(value: f64) -> String {
    const PREFIXES: [&str; 9] = ["f", "p", "n", "u", "m", "", "k", "M", "G"];
    if value == 0.0 || !value.is_finite() {
        return format!("{value}");
    }
    let exponent = ((value.abs().log10() / 3.0).floor() as i32).clamp(-5, 3);
    let scaled = value / 10f64.powi(exponent * 3);
    let decimals = (2 - scaled.abs().log10().floor() as i32).max(0) as usize;
    let digits = format!("{scaled:.decimals$}");
    let digits = if digits.contains('.') {
        digits.trim_end_matches('0').trim_end_matches('.')
    } else {
        &digits
    };
    format!("{digits}{}", PREFIXES[(exponent + 5) as usize])
}

fn paint((r, g, b): (u8, u8, u8)) -> Paint<'static> {
    let mut paint = Paint::default();
    paint.set_color_rgba8(r, g, b, 255);
    paint.anti_alias = true;
    paint
}

fn line(pixmap: &mut Pixmap, points: &[(f32, f32)], paint: &Paint, width: f32) {
    let mut path = PathBuilder::new();
    let mut points = points.iter();
    let Some(&(x, y)) = points.next() else {
        return;
    };
    path.move_to(x, y);
    for &(x, y) in points {
        path.line_to(x, y);
    }
    if let Some(path) = path.finish() {
        let stroke = Stroke {
            width,
            ..Stroke::default()
        };
        pixmap.stroke_path(&path, paint, &stroke, Transform::identity(), None);
    }
}

fn label(pixmap: &mut Pixmap, text: &str, (x, y): (f32, f32), h: HAlign, v: VAlign) {
    let ink = paint((40, 40, 40));
    for stroke in text_strokes(text, (f64::from(x), f64::from(y)), TEXT, h, v) {
        let points: Vec<_> = stroke
            .into_iter()
            .map(|(x, y)| (x as f32, y as f32))
            .collect();
        line(pixmap, &points, &ink, (TEXT / 8.0) as f32);
    }
}

fn text_width(text: &str) -> f32 {
    text_strokes(text, (0.0, 0.0), TEXT, HAlign::Left, VAlign::Top)
        .iter()
        .flatten()
        .map(|&(x, _)| x as f32)
        .fold(0.0, f32::max)
}

#[cfg(test)]
mod tests;
