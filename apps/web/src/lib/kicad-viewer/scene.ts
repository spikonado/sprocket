import { z } from 'zod';

const layerKind = z.enum([
	'copper',
	'silk',
	'mask',
	'paste',
	'fab',
	'courtyard',
	'edge',
	'adhesive',
	'user',
	'holes'
]);

const layerPart = z.enum([
	'main',
	'zones',
	'labels',
	'npth',
	'padWalls',
	'padHoles',
	'viaWalls',
	'viaHoles'
]);

const boardLayerMeta = z.object({
	name: z.string(),
	userName: z.string().nullable(),
	kind: layerKind,
	side: z.enum(['front', 'back', 'inner']).nullable(),
	part: layerPart,
	segments: z.number().int().nonnegative(),
	circles: z.number().int().nonnegative(),
	triangleVertices: z.number().int().nonnegative()
});

const itemKind = z.enum([
	'footprint',
	'pad',
	'track',
	'arc',
	'via',
	'zone',
	'text',
	'shape',
	'dimension'
]);

/** `[minX, minY, maxX, maxY]` in mm. */
const bounds = z.tuple([z.number(), z.number(), z.number(), z.number()]);

const rgba = z.tuple([z.number(), z.number(), z.number(), z.number()]);

/** Flat `[x0, y0, x1, y1, …]` in mm. */
const ring = z.array(z.number());

/** KiCad's 3D export puts the body at z = 0…`body`, F.Cu above it and B.Cu below it. */
const boardBody = z.object({
	outlines: z.array(z.object({ outer: ring, holes: z.array(ring) })),
	body: z.number().positive(),
	copper: z.tuple([z.number().nonnegative(), z.number().nonnegative()]),
	colors: z.object({
		body: rgba,
		maskFront: rgba,
		maskBack: rgba,
		silkFront: rgba,
		silkBack: rgba,
		finish: rgba
	})
});

const boardItem = z.object({
	kind: itemKind,
	parent: z.number().int().nullable(),
	layer: z.string().nullable(),
	net: z.number().int().nullable(),
	reference: z.string().optional(),
	value: z.string().optional(),
	footprint: z.string().optional(),
	number: z.string().optional(),
	text: z.string().optional(),
	/** `[x, y, angle]` in mm and degrees. */
	position: z.tuple([z.number(), z.number(), z.number()]).optional(),
	/** A footprint's symbol as sheet UUIDs from the root and then the symbol's UUID. */
	path: z.string().optional(),
	bbox: bounds
});

const boardMeta = z.object({
	kind: z.literal('pcb'),
	bounds,
	layers: z.array(boardLayerMeta),
	items: z.array(boardItem),
	nets: z.array(z.string()),
	board: boardBody,
	/** Changes whenever KiCad's component model export would. `null` when no footprint has a model. */
	models: z.string().nullable()
});

/** Bottom to top. */
export const SCHEMATIC_LAYER_KINDS = [
	'worksheet',
	'sheetFill',
	'bodyFill',
	'noteFill',
	'note',
	'sheet',
	'body',
	'pin',
	'pinName',
	'pinNumber',
	'wire',
	'bus',
	'junction',
	'noConnect',
	'label',
	'globalLabel',
	'hierLabel',
	'directive',
	'sheetPin',
	'sheetName',
	'sheetFile',
	'reference',
	'value',
	'field',
	'dnp'
] as const;

const schematicLayerKind = z.enum(SCHEMATIC_LAYER_KINDS);

const index = z.number().int().nonnegative();

const schematicPage = z.object({
	name: z.string(),
	/** Instance path of sheet UUIDs, `/` for the root. */
	path: z.string(),
	file: z.string(),
	number: z.string(),
	parent: index.nullable(),
	/** mm, with portrait applied. */
	paper: z.tuple([z.number().positive(), z.number().positive()]),
	error: z.string().nullable()
});

const schematicLayerMeta = z.object({
	page: index,
	kind: schematicLayerKind,
	/** An item's own color, else `null` for the theme color of `kind`. */
	color: rgba.nullable(),
	segments: index,
	circles: index,
	triangleVertices: index
});

const schematicItemBase = z.object({ page: index, parent: index.nullable(), bbox: bounds });

const schematicItem = z.discriminatedUnion('kind', [
	schematicItemBase.extend({
		kind: z.literal('symbol'),
		reference: z.string(),
		value: z.string(),
		footprint: z.string(),
		libId: z.string(),
		unit: z.string().nullable(),
		/** Sheet UUIDs from the root and then the symbol's, as its footprint's `path` holds them. */
		path: z.string(),
		dnp: z.boolean(),
		fields: z.array(z.tuple([z.string(), z.string()]))
	}),
	schematicItemBase.extend({
		kind: z.literal('pin'),
		number: z.string(),
		name: z.string(),
		electrical: z.string(),
		/** Where the pin connects, in mm. */
		position: z.tuple([z.number(), z.number()])
	}),
	schematicItemBase.extend({
		kind: z.literal('label'),
		text: z.string(),
		labelKind: z.enum(['local', 'global', 'hierarchical', 'directive'])
	}),
	schematicItemBase.extend({
		kind: z.literal('sheet'),
		name: z.string(),
		file: z.string(),
		target: index.nullable()
	}),
	schematicItemBase.extend({ kind: z.literal('sheetPin'), text: z.string() }),
	schematicItemBase.extend({
		kind: z.enum([
			'wire',
			'bus',
			'busEntry',
			'junction',
			'noConnect',
			'text',
			'shape',
			'image',
			'table'
		]),
		text: z.string().optional()
	})
]);

const schematicImage = z.object({
	page: index,
	item: index,
	bbox: bounds,
	/** From the end of the geometry. */
	offset: index,
	length: index
});

const schematicMeta = z.object({
	kind: z.literal('schematic'),
	/** Depth-first from the root, so a parent always comes before its sheets. */
	pages: z.array(schematicPage).min(1),
	layers: z.array(schematicLayerMeta),
	items: z.array(schematicItem),
	images: z.array(schematicImage)
});

const sceneMeta = z.discriminatedUnion('kind', [boardMeta, schematicMeta]);

export type LayerKind = z.infer<typeof layerKind>;

export type LayerPart = z.infer<typeof layerPart>;

export type BoardLayerMeta = z.infer<typeof boardLayerMeta>;

export type ItemKind = z.infer<typeof itemKind>;

export type Bounds = z.infer<typeof bounds>;

export type BoardItem = z.infer<typeof boardItem>;

export type BoardMeta = z.infer<typeof boardMeta>;

export type ColorRgba = z.infer<typeof rgba>;

export type SchematicLayerKind = z.infer<typeof schematicLayerKind>;

export type SchematicPage = z.infer<typeof schematicPage>;

export type SchematicLayerMeta = z.infer<typeof schematicLayerMeta>;

export type SchematicItem = z.infer<typeof schematicItem>;

export type SchematicImage = z.infer<typeof schematicImage>;

export type SchematicMeta = z.infer<typeof schematicMeta>;

/** From the host's netlist: each item's index into `nets`, where 0 is no net. */
export const schematicNets = z.object({
	nets: z.array(z.string()).min(1),
	items: z.array(index)
});

export type SchematicNets = z.infer<typeof schematicNets>;

export const SEGMENT_BYTES = 24;
export const CIRCLE_BYTES = 20;
export const VERTEX_BYTES = 12;

/** Byte offsets into the scene buffer. Records keep their u32 item in the last 4 bytes. */
export type LayerOffsets = {
	segmentOffset: number;
	circleOffset: number;
	triangleOffset: number;
};

export type BoardLayer = BoardLayerMeta & LayerOffsets;

export type SchematicLayer = SchematicLayerMeta & LayerOffsets;

type SceneOf<Kind, Meta, Layer> = {
	kind: Kind;
	buffer: ArrayBuffer;
	meta: Meta;
	layers: Layer[];
	/** Byte range of all layer buffers, uploaded to the GPU as one buffer. */
	geometryOffset: number;
	geometryBytes: number;
};

export type BoardScene = SceneOf<'pcb', BoardMeta, BoardLayer>;

export type SchematicScene = SceneOf<'schematic', SchematicMeta, SchematicLayer>;

export type Scene = BoardScene | SchematicScene;

/** "SPKS" read as a little-endian u32. */
export const MAGIC = 0x534b5053;
export const FORMAT_VERSION = 3;

export function decodeScene(buffer: ArrayBuffer): Scene {
	const view = new DataView(buffer);

	if (buffer.byteLength < 12 || view.getUint32(0, true) !== MAGIC) {
		throw new Error('This is not a Sprocket KiCad scene.');
	}

	const version = view.getUint32(4, true);

	if (version !== FORMAT_VERSION) {
		throw new Error(`KiCad scene version ${version} isn’t supported.`);
	}

	const metaLength = view.getUint32(8, true);

	if (12 + metaLength > buffer.byteLength) throw new Error(CUT_OFF);

	const parsed = sceneMeta.safeParse(
		JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 12, metaLength)))
	);

	if (!parsed.success) throw new Error(MALFORMED);

	const meta = parsed.data;

	const geometryOffset = align4(12 + metaLength);
	let offset = geometryOffset;

	const withOffsets = <Layer extends BoardLayerMeta | SchematicLayerMeta>(layer: Layer) => {
		const segmentOffset = offset;
		const circleOffset = segmentOffset + layer.segments * SEGMENT_BYTES;
		const triangleOffset = circleOffset + layer.circles * CIRCLE_BYTES;
		offset = triangleOffset + layer.triangleVertices * VERTEX_BYTES;

		return { ...layer, segmentOffset, circleOffset, triangleOffset };
	};

	const base = { buffer, geometryOffset, geometryBytes: 0 };

	const scene: Scene =
		meta.kind === 'pcb'
			? { ...base, kind: 'pcb', meta, layers: meta.layers.map(withOffsets) }
			: { ...base, kind: 'schematic', meta, layers: meta.layers.map(withOffsets) };

	if (offset > buffer.byteLength) throw new Error(CUT_OFF);

	scene.geometryBytes = offset - geometryOffset;

	if (scene.kind === 'schematic') checkSchematic(scene.meta, offset, buffer.byteLength);

	return scene;
}

const CUT_OFF = 'The KiCad scene is cut off.';
const MALFORMED = 'The KiCad scene’s item list is malformed.';

/** Every index the viewer follows must point inside the scene, and images after the geometry. */
function checkSchematic(meta: SchematicMeta, geometryEnd: number, byteLength: number) {
	const pages = meta.pages.length;
	const items = meta.items.length;
	const isPage = (page: number) => page < pages;

	const valid =
		meta.pages.every(({ parent }, page) => (parent === null ? page === 0 : parent < page)) &&
		meta.layers.every(({ page }) => isPage(page)) &&
		meta.items.every(
			(item) =>
				isPage(item.page) &&
				(item.parent === null || item.parent < items) &&
				(item.kind !== 'sheet' || item.target === null || isPage(item.target))
		) &&
		meta.images.every(({ page, item }) => isPage(page) && item < items);

	if (!valid) throw new Error(MALFORMED);

	for (const { offset, length } of meta.images) {
		if (geometryEnd + offset + length > byteLength) throw new Error(CUT_OFF);
	}
}

function align4(value: number) {
	return (value + 3) & ~3;
}
