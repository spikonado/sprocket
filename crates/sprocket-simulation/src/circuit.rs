use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context, ensure};
use serde::Serialize;

use crate::Engines;
use crate::check::Check;
use crate::plot::{Chart, Series};
use crate::raw::{self, Plot};

/// Plots past this many vectors get unreadable, so the rest stay in the CSV.
const MAX_DEFAULT_SERIES: usize = 8;
const ANALYSES: [&str; 9] = [
    ".op", ".tran", ".ac", ".dc", ".noise", ".tf", ".pz", ".sens", ".disto",
];

#[derive(Debug, clap::Args)]
pub struct Args {
    /// A KiCad schematic (.kicad_sch) or a SPICE netlist
    input: PathBuf,
    /// An analysis such as ".op", ".tran 1u 5m", or ".ac dec 20 10 1meg". Repeatable
    #[arg(long = "analysis", value_name = "LINE")]
    analyses: Vec<String>,
    /// A SPICE measurement such as ".meas tran vmax MAX v(out)". Repeatable
    #[arg(long = "measure", value_name = "LINE")]
    measures: Vec<String>,
    /// A limit on a measurement such as "vmax<3.4" or "trise>=1u". Repeatable
    #[arg(long = "check", value_name = "LIMIT")]
    checks: Vec<Check>,
    /// A vector to plot such as "v(out)" or "i(v1)". Defaults to the node voltages. Repeatable
    #[arg(long = "plot", value_name = "VECTOR")]
    plots: Vec<String>,
    /// The results directory. Defaults to <input>.sim next to the input
    #[arg(long)]
    out: Option<PathBuf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    verdict: Verdict,
    errors: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    warnings: Vec<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    operating_point: BTreeMap<String, f64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    measurements: BTreeMap<String, Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    checks: Vec<CheckResult>,
    analyses: Vec<Analysis>,
    deck: PathBuf,
    log: PathBuf,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Verdict {
    Pass,
    Fail,
}

#[derive(Serialize)]
struct CheckResult {
    check: String,
    value: Option<f64>,
    pass: bool,
}

#[derive(Serialize)]
struct Analysis {
    name: String,
    points: usize,
    data: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    plot: Option<PathBuf>,
}

impl Summary {
    pub fn passed(&self) -> bool {
        self.verdict == Verdict::Pass
    }
}

pub(crate) fn run(args: &Args, engines: &Engines) -> anyhow::Result<Summary> {
    let input = fs::canonicalize(&args.input)
        .with_context(|| format!("Couldn't find {}", args.input.display()))?;
    let project = input.parent().context("The input has no directory")?;
    let out = match &args.out {
        Some(out) => out.clone(),
        None => input.with_extension("sim"),
    };
    fs::create_dir_all(&out)?;
    let out = fs::canonicalize(out)?;
    ensure!(
        input.parent() != Some(&out),
        "The results would overwrite files next to the input. Pick another --out"
    );

    let netlist = if input
        .extension()
        .is_some_and(|extension| extension == "kicad_sch")
    {
        export_netlist(&input, &out.join("netlist.cir"))?
    } else {
        fs::read_to_string(&input)?
    };
    let deck_path = out.join("deck.cir");
    let log_path = out.join("ngspice.log");
    let raw_path = out.join("results.raw");
    let deck = build_deck(&netlist, &args.analyses, &args.measures, &raw_path)?;
    ensure!(
        deck.text.lines().any(is_analysis),
        "The circuit has no analysis to run. Add one, as in --analysis '.op' or --analysis '.tran 1u 5m'"
    );
    fs::write(&deck_path, &deck.text)?;
    let _ = fs::remove_file(&raw_path);

    // Batch mode skips `.meas` when it writes a raw file, so the deck's control block runs
    // the analyses and writes the results instead.
    let status = engines
        .ngspice()
        .arg("-o")
        .arg(&log_path)
        .arg(&deck_path)
        .current_dir(project)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()
        .context("Couldn't start ngspice")?;
    let log = fs::read_to_string(&log_path).unwrap_or_default();
    let mut errors: Vec<String> = log
        .lines()
        .map(str::trim)
        .filter(|line| {
            let line = line.to_lowercase();
            line.starts_with("error") || line.contains("simulation(s) aborted")
        })
        .map(str::to_owned)
        .collect();
    if !status.success() && errors.is_empty() {
        errors.push(format!("ngspice exited with {status}"));
    }

    let mut plots = match fs::read(&raw_path) {
        Ok(bytes) => raw::read(&bytes)?,
        Err(_) => Vec::new(),
    };
    plots.retain(|plot| plot.name != "constants");
    if plots.is_empty() && errors.is_empty() {
        errors.push("ngspice produced no results".to_owned());
    }

    let measurements: BTreeMap<String, Option<f64>> = deck
        .measurements
        .into_iter()
        .map(|name| {
            let value = measured_value(&log, &name);
            (name, value)
        })
        .collect();
    for (name, value) in &measurements {
        if value.is_none() {
            errors.push(format!("The measurement {name} failed. See the log"));
        }
    }
    let mut checks = Vec::new();
    for check in &args.checks {
        let Some(measured) = measurements.get(&check.measurement) else {
            errors.push(format!(
                "The check {:?} names no measurement. Add one with --measure",
                check.text
            ));
            continue;
        };
        checks.push(CheckResult {
            check: check.text.clone(),
            value: *measured,
            pass: measured.is_some_and(|value| check.passes(value)),
        });
    }

    let mut warnings = Vec::new();
    let mut operating_point = BTreeMap::new();
    let mut analyses = Vec::new();
    let mut names = BTreeMap::<String, usize>::new();
    for plot in &plots {
        if plot.points == 1 && !plot.is_complex() {
            for (index, vector) in plot.vectors.iter().enumerate() {
                operating_point.insert(vector.name.clone(), plot.real(index)[0]);
            }
        }
        let mut stem = slug(&plot.name);
        let count = names.entry(stem.clone()).or_default();
        *count += 1;
        if *count > 1 {
            write!(stem, "-{count}")?;
        }
        let data = out.join(format!("{stem}.csv"));
        fs::write(&data, csv(plot))?;
        let plot_path = if plot.points > 1 {
            let (series, missing) = plotted(plot, &args.plots);
            warnings.extend(
                missing
                    .into_iter()
                    .map(|vector| format!("{} has no vector {vector}", plot.name)),
            );
            let path = out.join(format!("{stem}.png"));
            fs::write(&path, chart(plot, &series)?)?;
            Some(path)
        } else {
            None
        };
        analyses.push(Analysis {
            name: plot.name.clone(),
            points: plot.points,
            data,
            plot: plot_path,
        });
    }
    let verdict = if errors.is_empty() && checks.iter().all(|check| check.pass) {
        Verdict::Pass
    } else {
        Verdict::Fail
    };
    let summary = Summary {
        verdict,
        errors,
        warnings,
        operating_point,
        measurements,
        checks,
        analyses,
        deck: deck_path,
        log: log_path,
    };
    fs::write(
        out.join("summary.json"),
        serde_json::to_vec_pretty(&summary)?,
    )?;
    Ok(summary)
}

fn export_netlist(schematic: &Path, netlist: &Path) -> anyhow::Result<String> {
    let output = Command::new("kicad-cli")
        .args(["sch", "export", "netlist", "--format", "spice", "--output"])
        .arg(netlist)
        .arg(schematic)
        .stdin(Stdio::null())
        .output()
        .context("Couldn't run kicad-cli. Install the KiCad integration to simulate schematics")?;
    ensure!(
        output.status.success(),
        "KiCad's SPICE export failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(fs::read_to_string(netlist)?)
}

struct Deck {
    text: String,
    /// ngspice lowercases every name it reads.
    measurements: Vec<String>,
}

/// The netlist and extra analyses, then a control block that runs them, takes every
/// measurement, and writes every plot to `raw`.
fn build_deck(
    netlist: &str,
    analyses: &[String],
    measures: &[String],
    raw: &Path,
) -> anyhow::Result<Deck> {
    let raw = raw.to_str().context("The results path isn't UTF-8")?;
    ensure!(
        !raw.contains('\''),
        "ngspice can't write to a path with a ' in it. Pick another --out"
    );
    let mut text = String::new();
    let mut measurements = Vec::new();
    let mut control = String::new();
    let measures = measures.iter().map(|line| dotted(line, ".meas "));
    for line in cards(netlist).chain(measures) {
        let mut words = line.split_whitespace();
        let keyword = words.next().unwrap_or_default().to_lowercase();
        if keyword == ".end" {
            continue;
        }
        if !matches!(keyword.as_str(), ".meas" | ".measure") {
            text.push_str(&line);
            text.push('\n');
            continue;
        }
        // ngspice drops `.meas` results for all but one analysis type, so the control block
        // measures each one on its own analysis's plot.
        let analysis = words.next().unwrap_or_default().to_lowercase();
        measurements.extend(words.next().map(str::to_lowercase));
        ensure!(
            !words
                .next()
                .is_some_and(|kind| kind.to_lowercase().starts_with("param")),
            "ngspice can't take PARAM measurements here. Check each measurement on its own: {line}"
        );
        let command = line.trim_start()[keyword.len()..].trim();
        writeln!(control, "setplot {analysis}1\nmeas {command}")?;
    }
    for analysis in analyses {
        text.push_str(&dotted(analysis, "."));
        text.push('\n');
    }
    write!(
        text,
        ".control\nset noaskquit\nset filetype=binary\nset appendwrite\nrun\n{control}\
         foreach plot $plots\n  setplot $plot\n  write '{raw}'\nend\nquit\n.endc\n.end\n"
    )?;
    Ok(Deck { text, measurements })
}

/// Joins `+` continuation lines onto the card they continue.
fn cards(netlist: &str) -> impl Iterator<Item = String> {
    let mut cards: Vec<String> = Vec::new();
    for line in netlist.lines() {
        match (line.trim_start().strip_prefix('+'), cards.last_mut()) {
            (Some(rest), Some(card)) => {
                card.push(' ');
                card.push_str(rest.trim());
            }
            _ => cards.push(line.to_owned()),
        }
    }
    cards.into_iter()
}

fn dotted(line: &str, prefix: &str) -> String {
    let line = line.trim();
    if line.starts_with('.') {
        line.to_owned()
    } else {
        format!("{prefix}{line}")
    }
}

fn is_analysis(line: &str) -> bool {
    let word = line.split_whitespace().next().unwrap_or_default();
    ANALYSES.contains(&word.to_lowercase().as_str())
}

/// ngspice prints each measurement as `name = value`, sometimes followed by where it was taken.
fn measured_value(log: &str, name: &str) -> Option<f64> {
    log.lines().find_map(|line| {
        let rest = line.trim_start().strip_prefix(name)?.trim_start();
        rest.strip_prefix('=')?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

fn slug(name: &str) -> String {
    let slug = name
        .to_lowercase()
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if slug.is_empty() {
        "analysis".to_owned()
    } else {
        slug
    }
}

/// One row per point. Complex vectors get a magnitude in dB and a phase in degrees.
fn csv(plot: &Plot) -> String {
    let mut header = Vec::new();
    let mut columns = Vec::new();
    for (index, vector) in plot.vectors.iter().enumerate() {
        match plot.complex(index).filter(|_| index > 0) {
            Some(values) => {
                header.push(format!("{} dB", vector.name));
                header.push(format!("{} deg", vector.name));
                columns.push(values.iter().copied().map(raw::db).collect());
                columns.push(
                    values
                        .iter()
                        .map(|&(re, im)| im.atan2(re).to_degrees())
                        .collect(),
                );
            }
            None => {
                header.push(vector.name.clone());
                columns.push(plot.real(index));
            }
        }
    }
    let mut csv = header.join(",");
    csv.push('\n');
    for point in 0..plot.points {
        let row: Vec<String> = columns
            .iter()
            .map(|column: &Vec<f64>| column[point].to_string())
            .collect();
        csv.push_str(&row.join(","));
        csv.push('\n');
    }
    csv
}

/// The requested vectors and the requested names the plot lacks, or by default the voltages
/// that change on the circuit's own nodes, which leaves out supply rails and model internals.
fn plotted(plot: &Plot, requested: &[String]) -> (Vec<usize>, Vec<String>) {
    let vectors = plot.vectors.iter().enumerate().skip(1);
    if requested.is_empty() {
        let voltages = vectors
            .filter(|(_, vector)| vector.kind == "voltage" && !vector.name.contains('.'))
            .map(|(index, _)| index)
            .filter(|&index| {
                let values = plot.real(index);
                values.iter().any(|&value| value != values[0])
            })
            .take(MAX_DEFAULT_SERIES)
            .collect();
        return (voltages, Vec::new());
    }
    let mut found = Vec::new();
    let mut missing = Vec::new();
    for name in requested {
        match plot
            .vectors
            .iter()
            .position(|vector| same_vector(&vector.name, name))
        {
            Some(index) => found.push(index),
            None => missing.push(name.clone()),
        }
    }
    (found, missing)
}

/// Matches `out` and `v(out)` alike, since raw files can name node voltages either way.
fn same_vector(a: &str, b: &str) -> bool {
    fn node(name: &str) -> String {
        let name = name.trim().to_lowercase();
        name.strip_prefix("v(")
            .and_then(|inner| inner.strip_suffix(')'))
            .map_or_else(|| name.clone(), str::to_owned)
    }
    node(a) == node(b)
}

fn chart(plot: &Plot, series: &[usize]) -> anyhow::Result<Vec<u8>> {
    let scale = &plot.vectors[0];
    let x_label = match scale.kind.as_str() {
        "time" => "time (s)".to_owned(),
        "frequency" => "frequency (Hz)".to_owned(),
        _ => scale.name.clone(),
    };
    let y_label = if plot.is_complex() {
        "magnitude (dB)".to_owned()
    } else {
        let mut kinds: Vec<&str> = series
            .iter()
            .map(|&index| match plot.vectors[index].kind.as_str() {
                "voltage" => "V",
                "current" => "A",
                other => other,
            })
            .collect();
        kinds.dedup();
        kinds.join(", ")
    };
    let series: Vec<Series> = series
        .iter()
        .map(|&index| Series {
            name: plot.vectors[index].name.clone(),
            values: plot.real(index),
        })
        .collect();
    Chart {
        title: &plot.name,
        x_label: &x_label,
        y_label: &y_label,
        x: &plot.real(0),
        log_x: scale.kind == "frequency",
        series: &series,
    }
    .png()
}

#[cfg(test)]
mod tests;
