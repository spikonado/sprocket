import { describe, expect, it } from 'vitest';
import {
	decodeScene,
	FORMAT_VERSION,
	MAGIC,
	SEGMENT_BYTES,
	type SchematicItem,
	type SchematicMeta,
	type SchematicPage
} from './scene';
import { childPages, pageByPath, pageDraw, pageTrail, sheetTarget } from './schematic';

const page = (name: string, path: string, parent: number | null): SchematicPage => ({
	name,
	path,
	file: `${name}.kicad_sch`,
	number: '1',
	parent,
	paper: [297, 210],
	error: null
});

const pages = [
	page('Root', '/', null),
	page('Power', '/a', 0),
	page('Regulator', '/a/b', 1),
	page('Power', '/c', 0)
];

const items: SchematicItem[] = [
	{
		kind: 'sheet',
		page: 0,
		parent: null,
		bbox: [0, 0, 10, 10],
		name: 'Power',
		file: 'p',
		target: 1
	},
	{ kind: 'sheetPin', page: 0, parent: 0, bbox: [0, 0, 1, 1], text: 'VIN' },
	{ kind: 'wire', page: 0, parent: null, bbox: [0, 0, 1, 1] }
];

/** The meta is padded to a fixed length, so the geometry and images start at known offsets. */
const META_BYTES = 2048;

/** One segment per layer, then `image` bytes at `imageOffset(layers)`. */
function encode(meta: Partial<SchematicMeta>, image = new Uint8Array(0)) {
	const layers = meta.layers ?? [];
	const full = { kind: 'schematic', pages, items, images: [], ...meta, layers };
	const json = new TextEncoder().encode(JSON.stringify(full).padEnd(META_BYTES));
	const start = imageOffset(layers.length);
	const buffer = new ArrayBuffer(start + image.length);
	const view = new DataView(buffer);

	view.setUint32(0, MAGIC, true);
	view.setUint32(4, FORMAT_VERSION, true);
	view.setUint32(8, json.length, true);
	new Uint8Array(buffer, 12).set(json);
	new Uint8Array(buffer, start).set(image);

	return buffer;
}

function imageOffset(layers: number) {
	return 12 + META_BYTES + layers * SEGMENT_BYTES;
}

const layer = (page: number, kind: SchematicMeta['layers'][number]['kind']) => ({
	page,
	kind,
	color: null,
	segments: 1,
	circles: 0,
	triangleVertices: 0
});

describe('decodeScene for schematics', () => {
	it('accepts image bytes only between the geometry and the end', () => {
		const withImage = (offset: number, length: number) =>
			encode(
				{
					layers: [layer(0, 'wire')],
					images: [{ page: 0, item: 2, bbox: [0, 0, 1, 1], offset, length }]
				},
				new Uint8Array(4)
			);

		expect(decodeScene(withImage(imageOffset(1), 4)).kind).toBe('schematic');
		expect(() => decodeScene(withImage(0, 4))).toThrow('cut off');
		expect(() => decodeScene(withImage(imageOffset(1), 8))).toThrow('cut off');
	});

	it('rejects indexes the viewer would follow out of the scene', () => {
		const outOfRange = [
			{ layers: [layer(4, 'wire')] },
			{ pages: [page('Root', '/', null), page('Loop', '/a', 1)] },
			{ items: [{ ...items[0], target: 9 }] }
		];

		for (const meta of outOfRange) {
			expect(() => decodeScene(encode(meta))).toThrow('malformed');
		}
	});
});

describe('schematic navigation', () => {
	it('walks from the root to a nested sheet', () => {
		expect(pageTrail(pages, 2)).toEqual([0, 1, 2]);
		expect(pageTrail(pages, 0)).toEqual([0]);
	});

	it('lists sheets by page number', () => {
		const numbered = [
			pages[0],
			{ ...pages[1], number: '10' },
			pages[2],
			{ ...pages[3], number: '9' }
		];

		expect(childPages(numbered)).toEqual([[3, 1], [2], [], []]);
	});

	it('keeps the shown sheet by instance path across reloads, else shows the root', () => {
		const reordered = [pages[0], pages[3], pages[1], pages[2]];

		expect(pageByPath(reordered, '/a/b')).toBe(3);
		expect(pageByPath(reordered, '/gone')).toBe(0);
	});

	it('opens a sheet from the sheet or its pins', () => {
		expect(sheetTarget(items, 0)).toBe(1);
		expect(sheetTarget(items, 1)).toBe(1);
		expect(sheetTarget(items, 2)).toBe(null);
	});

	it('draws one page bottom to top with images above fills', () => {
		const scene = decodeScene(
			encode({
				layers: [layer(0, 'wire'), layer(1, 'wire'), layer(0, 'bodyFill'), layer(0, 'worksheet')]
			})
		);

		if (scene.kind !== 'schematic') throw new Error('Expected a schematic scene.');

		expect(pageDraw(scene, 0)).toEqual({ layers: [3, 2, 0], images: [], imagesBefore: 2 });
	});
});
