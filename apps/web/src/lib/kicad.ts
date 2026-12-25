export const KICAD_FILE = /\.kicad_(?:pro|sch|pcb)$/;

/** The board a `.kicad_pcb` or `.kicad_pro` path opens, or null for a schematic. */
export function kicadBoardPath(path: string) {
	if (path.endsWith('.kicad_pcb')) return path;

	return path.endsWith('.kicad_pro') ? path.replace(/\.kicad_pro$/, '.kicad_pcb') : null;
}

/** The root schematic a `.kicad_sch` or `.kicad_pro` path opens, or null for a board. */
export function kicadSchematicPath(path: string) {
	if (path.endsWith('.kicad_sch')) return path;

	return path.endsWith('.kicad_pro') ? path.replace(/\.kicad_pro$/, '.kicad_sch') : null;
}
