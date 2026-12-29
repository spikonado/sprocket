//! Reads ngspice's binary raw files, one plot per analysis.

use anyhow::{Context, bail, ensure};

pub struct Plot {
    pub name: String,
    pub vectors: Vec<Vector>,
    /// Each point holds one value per vector, so `values[point * vectors.len() + vector]`.
    values: Values,
    pub points: usize,
}

pub struct Vector {
    pub name: String,
    pub kind: String,
}

enum Values {
    Real(Vec<f64>),
    Complex(Vec<(f64, f64)>),
}

impl Plot {
    pub fn is_complex(&self) -> bool {
        matches!(self.values, Values::Complex(_))
    }

    /// The vector's real values, or the magnitudes in dB of complex ones. Complex scales such as
    /// frequency have no imaginary part, so they come back unchanged.
    pub fn real(&self, vector: usize) -> Vec<f64> {
        let stride = self.vectors.len();
        match &self.values {
            Values::Real(values) => values
                .iter()
                .skip(vector)
                .step_by(stride)
                .copied()
                .collect(),
            Values::Complex(values) => values
                .iter()
                .skip(vector)
                .step_by(stride)
                .map(|&(re, im)| {
                    if vector == 0 {
                        re
                    } else {
                        20.0 * re.hypot(im).log10()
                    }
                })
                .collect(),
        }
    }

    pub fn complex(&self, vector: usize) -> Option<Vec<(f64, f64)>> {
        let Values::Complex(values) = &self.values else {
            return None;
        };
        let stride = self.vectors.len();
        Some(
            values
                .iter()
                .skip(vector)
                .step_by(stride)
                .copied()
                .collect(),
        )
    }
}

pub fn read(mut bytes: &[u8]) -> anyhow::Result<Vec<Plot>> {
    let mut plots = Vec::new();
    while !bytes.is_empty() {
        let (plot, rest) = read_plot(bytes)?;
        plots.push(plot);
        bytes = rest;
    }
    Ok(plots)
}

fn read_plot(bytes: &[u8]) -> anyhow::Result<(Plot, &[u8])> {
    const MARKER: &[u8] = b"Binary:\n";
    let header_end = bytes
        .windows(MARKER.len())
        .position(|window| window == MARKER)
        .context("The raw file has no binary data")?;
    let header = std::str::from_utf8(&bytes[..header_end])?;
    let (mut name, mut complex, mut count, mut points) = (String::new(), false, 0, 0);
    let mut vectors = Vec::new();
    let mut in_variables = false;
    for line in header.lines() {
        if in_variables {
            let mut fields = line.split_whitespace().skip(1);
            let (Some(vector), Some(kind)) = (fields.next(), fields.next()) else {
                bail!("Bad raw file variable line {line:?}");
            };
            vectors.push(Vector {
                name: vector.to_owned(),
                kind: kind.to_owned(),
            });
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        match key {
            "Plotname" => name = value.to_owned(),
            "Flags" => complex = value.contains("complex"),
            "No. Variables" => count = value.parse()?,
            "No. Points" => points = value.parse()?,
            "Variables" => in_variables = true,
            _ => {}
        }
    }
    ensure!(
        count > 0 && vectors.len() == count,
        "The raw file lists {} of {count} variables",
        vectors.len()
    );
    let width = if complex { 16 } else { 8 };
    let size = count
        .checked_mul(points)
        .and_then(|values| values.checked_mul(width))
        .context("The raw file is too large")?;
    let data = &bytes[header_end + MARKER.len()..];
    ensure!(data.len() >= size, "The raw file is truncated");
    let doubles = data[..size]
        .chunks_exact(8)
        .map(|chunk| f64::from_le_bytes(chunk.try_into().unwrap_or_default()));
    let values = if complex {
        let doubles: Vec<f64> = doubles.collect();
        Values::Complex(doubles.chunks_exact(2).map(|c| (c[0], c[1])).collect())
    } else {
        Values::Real(doubles.collect())
    };
    let plot = Plot {
        name,
        vectors,
        values,
        points,
    };
    Ok((plot, &data[size..]))
}

#[cfg(test)]
mod tests;
