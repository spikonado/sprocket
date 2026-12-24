use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result};

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let (Some(root), Some(out)) = (args.next(), args.next()) else {
        anyhow::bail!("usage: schematic <root.kicad_sch> <out.spks> [<netlist.net> <nets.json>]");
    };
    let root = Path::new(&root);
    let directory = root.parent().unwrap_or(Path::new("."));
    let name = root
        .file_name()
        .and_then(|name| name.to_str())
        .context("the root path has no file name")?;
    let mut bytes_in = 0;
    let started = Instant::now();
    let (scene, connectivity) = sprocket_kicad::schematic_scene(name, &mut |path: &str| {
        let bytes =
            std::fs::read(directory.join(path)).with_context(|| format!("reading {path}"))?;
        bytes_in += bytes.len();
        Ok(bytes)
    })?;
    let elapsed = started.elapsed();
    std::fs::write(&out, &scene).with_context(|| format!("writing {out}"))?;
    println!(
        "{}: {bytes_in} bytes read, parsed and encoded into {} bytes in {:.0} ms",
        root.display(),
        scene.len(),
        elapsed.as_secs_f64() * 1000.0
    );
    if let (Some(netlist), Some(nets_out)) = (args.next(), args.next()) {
        let netlist =
            std::fs::read_to_string(&netlist).with_context(|| format!("reading {netlist}"))?;
        let started = Instant::now();
        let nets = connectivity.nets(&netlist)?;
        let json = serde_json::to_vec(&nets)?;
        println!(
            "{} nets named in {:.0} ms, {} bytes of JSON",
            nets.nets.len() - 1,
            started.elapsed().as_secs_f64() * 1000.0,
            json.len()
        );
        std::fs::write(&nets_out, json).with_context(|| format!("writing {nets_out}"))?;
    }
    Ok(())
}
