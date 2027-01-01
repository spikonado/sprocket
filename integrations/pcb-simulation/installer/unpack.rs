use std::fs::File;
use std::path::Path;

use anyhow::{Context, ensure};

pub(super) const EXECUTABLE: &str = "pcb-sim";

/// `pcb-sim` sits at the archive's root and finds the engines next to itself.
pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?))
        .unpack(bin)
        .context("Couldn't unpack PCB Simulation")?;
    ensure!(
        bin.join(EXECUTABLE).is_file(),
        "The PCB Simulation release has no {EXECUTABLE}"
    );
    Ok(())
}
