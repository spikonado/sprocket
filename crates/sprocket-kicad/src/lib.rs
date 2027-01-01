//! Turns KiCad board and schematic files into the binary scenes Sprocket's viewers draw.

use anyhow::{Context, Result};

mod board;
mod geometry;
mod models;
mod outline;
mod read;
mod scene;
mod schematic;
mod sexpr;
mod stroke;
mod text;

pub use models::ModelsBoard;
pub use schematic::{Connectivity, Read, SchematicNets};
pub use text::{HAlign, VAlign};

/// Parses a `.kicad_pcb` file and encodes its drawable geometry as an `SPKS` scene.
pub fn pcb_scene(bytes: &[u8]) -> Result<Vec<u8>> {
    board::scene(utf8(bytes)?)
}

/// Draws the schematic hierarchy under the root sheet `root`, reading every sheet file
/// through `read` by project-relative path, and encodes it as an `SPKS` scene. The returned
/// connectivity names the scene's nets once KiCad's netlist is ready.
pub fn schematic_scene(root: &str, read: &mut Read) -> Result<(Vec<u8>, Connectivity)> {
    schematic::scene(root, read)
}

/// `text` in KiCad's stroke font as polylines of `(x, y)` points, `height` tall, y down.
pub fn text_strokes(
    text: &str,
    anchor: (f64, f64),
    height: f64,
    h_align: HAlign,
    v_align: VAlign,
) -> Vec<Vec<(f64, f64)>> {
    let style = text::TextStyle {
        size: geometry::point(height, height),
        pen_width: height / 8.0,
        degrees: 0.0,
        mirrored: false,
        italic: false,
        h_align,
        v_align,
        line_spacing: 1.0,
    };
    text::stroke_text(text, geometry::point(anchor.0, anchor.1), &style)
        .into_iter()
        .map(|stroke| stroke.into_iter().map(|p| (p.x, p.y)).collect())
        .collect()
}

/// The board reduced to what KiCad's glTF export needs to place component models, or `None`
/// when no footprint has a model. Its key matches the scene's `models` key.
pub fn pcb_models_board(bytes: &[u8]) -> Result<Option<ModelsBoard>> {
    let mut writer = models::ModelsWriter::default();
    sexpr::for_each_item(utf8(bytes)?, "kicad_pcb", |item| {
        writer.item(item);
        Ok(())
    })?;
    Ok(writer.finish())
}

fn utf8(bytes: &[u8]) -> Result<&str> {
    std::str::from_utf8(bytes).context("the board file is not valid UTF-8")
}
