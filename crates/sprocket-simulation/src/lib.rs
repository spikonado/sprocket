//! The `pcb-sim` command, which runs simulation engines on KiCad designs and reports a verdict.

use std::path::PathBuf;
use std::process::Command as Process;

use anyhow::Context;

mod check;
mod circuit;
mod plot;
mod raw;

const ENGINES_VARIABLE: &str = "SPROCKET_PCB_SIM_ENGINES";

#[derive(Debug, clap::Subcommand)]
pub enum Command {
    /// Simulate a KiCad schematic or a SPICE netlist with ngspice
    Circuit(circuit::Args),
}

/// Runs `command`, prints its summary as JSON, and returns whether every check passed.
pub fn run(command: Command) -> anyhow::Result<bool> {
    let engines = Engines::from_env()?;
    let summary = match command {
        Command::Circuit(args) => circuit::run(&args, &engines)?,
    };
    println!("{}", serde_json::to_string_pretty(&summary)?);
    Ok(summary.passed())
}

/// The engines unpacked by the PCB Simulation integration.
struct Engines {
    root: PathBuf,
}

impl Engines {
    fn from_env() -> anyhow::Result<Self> {
        let root = std::env::var_os(ENGINES_VARIABLE).context(
            "Install the PCB Simulation integration in Sprocket's Settings to run pcb-sim",
        )?;
        Ok(Self { root: root.into() })
    }

    fn ngspice(&self) -> Process {
        let ngspice = self.root.join("ngspice");
        let mut process = Process::new(ngspice.join("bin").join("ngspice"));
        process.env("SPICE_LIB_DIR", ngspice.join("share").join("ngspice"));
        process
    }
}
