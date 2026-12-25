import {
	SCHEMATIC_LAYER_KINDS,
	type SchematicItem,
	type SchematicPage,
	type SchematicScene
} from '$lib/kicad-viewer/scene';

/** Page indexes from the root down to `page`. Parents come before their sheets in the scene. */
export function pageTrail(pages: readonly SchematicPage[], page: number) {
	const trail = [page];

	for (let parent = pages[page]?.parent ?? null; parent !== null; parent = pages[parent].parent) {
		trail.unshift(parent);
	}

	return trail;
}

const pageNumberOrder = new Intl.Collator(undefined, { numeric: true }).compare;

/** The sheets of each page, by page number. */
export function childPages(pages: readonly SchematicPage[]) {
	const children: number[][] = pages.map(() => []);

	pages.forEach(({ parent }, page) => {
		if (parent !== null) children[parent].push(page);
	});

	return children.map((sheets) =>
		sheets.sort((a, b) => pageNumberOrder(pages[a].number, pages[b].number))
	);
}

/** Keeps the shown sheet across reloads that add, remove or reorder sheets. */
export function pageByPath(pages: readonly SchematicPage[], path: string | undefined) {
	return Math.max(
		pages.findIndex((page) => page.path === path),
		0
	);
}

/** The page a double-click opens: the sheet under the pointer or the sheet that owns its pin. */
export function sheetTarget(items: readonly SchematicItem[], item: number) {
	const { parent } = items[item];
	const sheet = items[item].kind === 'sheet' ? items[item] : parent === null ? null : items[parent];

	return sheet?.kind === 'sheet' ? sheet.target : null;
}

export type PageDraw = {
	/** Scene layer indexes, bottom to top. */
	layers: number[];
	/** Indexes into the scene's images. */
	images: number[];
	/** Images draw just before `layers[imagesBefore]`. */
	imagesBefore: number;
};

export function pageDraw(scene: SchematicScene, page: number): PageDraw {
	const rank = (layer: number) => SCHEMATIC_LAYER_KINDS.indexOf(scene.layers[layer].kind);
	const noteFillRank = SCHEMATIC_LAYER_KINDS.indexOf('noteFill');

	const layers = scene.layers
		.flatMap((layer, index) => (layer.page === page ? [index] : []))
		.sort((a, b) => rank(a) - rank(b));

	const imagesBefore = layers.findIndex((layer) => rank(layer) > noteFillRank);

	return {
		layers,
		images: scene.meta.images.flatMap((image, index) => (image.page === page ? [index] : [])),
		imagesBefore: imagesBefore < 0 ? layers.length : imagesBefore
	};
}
