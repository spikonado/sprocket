use std::str::FromStr;

use anyhow::Context;
use serde::Serialize;

/// A requirement on a measurement, such as `vmax<3.4`.
#[derive(Clone, Debug, Serialize)]
pub struct Check {
    pub text: String,
    #[serde(skip)]
    pub measurement: String,
    #[serde(skip)]
    comparison: Comparison,
    #[serde(skip)]
    limit: f64,
}

#[derive(Clone, Copy, Debug)]
enum Comparison {
    Below,
    NotAbove,
    Above,
    NotBelow,
}

impl Check {
    pub fn passes(&self, value: f64) -> bool {
        match self.comparison {
            Comparison::Below => value < self.limit,
            Comparison::NotAbove => value <= self.limit,
            Comparison::Above => value > self.limit,
            Comparison::NotBelow => value >= self.limit,
        }
    }
}

impl FromStr for Check {
    type Err = anyhow::Error;

    fn from_str(text: &str) -> anyhow::Result<Self> {
        let (index, operator) = text
            .match_indices(['<', '>'])
            .next()
            .context("A check compares a measurement with < or >, as in vmax<3.4")?;
        let rest = &text[index + 1..];
        let (comparison, limit) = match (operator, rest.strip_prefix('=')) {
            ("<", Some(limit)) => (Comparison::NotAbove, limit),
            ("<", None) => (Comparison::Below, rest),
            (_, Some(limit)) => (Comparison::NotBelow, limit),
            (_, None) => (Comparison::Above, rest),
        };
        let measurement = text[..index].trim().to_lowercase();
        anyhow::ensure!(
            !measurement.is_empty(),
            "The check {text:?} names no measurement"
        );
        Ok(Self {
            text: text.to_owned(),
            measurement,
            comparison,
            limit: spice_number(limit.trim())
                .with_context(|| format!("The check {text:?} has no number limit"))?,
        })
    }
}

/// Parses a SPICE number such as `3.3`, `10k`, `4.7meg`, or `100nF`, ignoring trailing units.
pub fn spice_number(text: &str) -> Option<f64> {
    if !text.starts_with(|first: char| first.is_ascii_digit() || "+-.".contains(first)) {
        return None;
    }
    let (end, value) = (1..=text.len())
        .rev()
        .filter(|&end| text.is_char_boundary(end))
        .find_map(|end| Some((end, text[..end].parse::<f64>().ok()?)))?;
    let suffix = text[end..].to_lowercase();
    let scale = if suffix.starts_with("meg") {
        1e6
    } else {
        match suffix.chars().next() {
            Some('t') => 1e12,
            Some('g') => 1e9,
            Some('k') => 1e3,
            Some('m') => 1e-3,
            Some('u' | 'µ') => 1e-6,
            Some('n') => 1e-9,
            Some('p') => 1e-12,
            Some('f') => 1e-15,
            _ => 1.0,
        }
    };
    Some(value * scale)
}

#[cfg(test)]
mod tests;
