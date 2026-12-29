use std::fs::{self, File};
use std::path::Path;

use anyhow::{Context, ensure};

use crate::tool_install::set_executable;

pub(super) const LAUNCHER: &str = "pcb-sim";

/// The engines live in the `sprocket` binary's `pcb-sim` command, which finds them next to this
/// launcher. The host exports its own path, so the launcher survives Sprocket updates.
const LAUNCHER_SCRIPT: &str = r#"#!/bin/sh
SPROCKET_PCB_SIM_ENGINES="$(cd "$(dirname "$0")" && pwd)/engines" exec "${SPROCKET_EXECUTABLE:?pcb-sim runs inside Sprocket}" pcb-sim "$@"
"#;

pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    let engines = bin.join("engines");
    tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?))
        .unpack(&engines)
        .context("Couldn't unpack the simulation engines")?;
    for engine in ["ngspice/bin/ngspice", "gmsh/bin/gmsh"] {
        ensure!(
            engines.join(engine).is_file(),
            "The simulation engines have no {engine}"
        );
    }
    let launcher = bin.join(LAUNCHER);
    fs::write(&launcher, LAUNCHER_SCRIPT)?;
    set_executable(&launcher)?;
    Ok(())
}

#[cfg(test)]
#[path = "unpack/tests.rs"]
mod tests;
