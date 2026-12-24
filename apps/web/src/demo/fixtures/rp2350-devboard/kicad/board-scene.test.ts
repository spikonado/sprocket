import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { decodeScene } from '$lib/kicad-viewer/scene';

// Regenerate with `cargo run --release -p sprocket-kicad --example scene <board> <out>`,
// and the schematic with `--example schematic <root> <out> <netlist> <nets.json>` after
// `kicad-cli sch export netlist --format kicadsexpr`, then gzip the scenes.
it('decodes the demo board scene with the current viewer', () => {
	const bytes = gunzipSync(readFileSync(new URL('rp2350-devboard.spks.gzip', import.meta.url)));
	const scene = decodeScene(new Uint8Array(bytes).buffer);

	expect(scene.kind === 'pcb' ? scene.meta.models : null).not.toBeNull();
});

it('decodes the demo schematic scene with the current viewer', () => {
	const bytes = gunzipSync(readFileSync(new URL('rp2350-devboard.sch.spks.gzip', import.meta.url)));
	const scene = decodeScene(new Uint8Array(bytes).buffer);

	expect(scene.kind === 'schematic' ? scene.meta.pages.length : 0).toBe(6);
});
