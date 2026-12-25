import {
	clipTransform,
	fitCamera,
	panCamera,
	toBoard,
	toScreen,
	wheelZoomFactor,
	zoomCamera,
	type Camera
} from '$lib/kicad-viewer/camera';
import {
	BACKGROUND,
	cssColor,
	layerColor,
	SCHEMATIC_BACKGROUND,
	SCHEMATIC_SELECTION,
	schematicLayerColor,
	SELECTION,
	type Rgba
} from '$lib/kicad-viewer/colors';
import {
	compareRanks,
	drawRank,
	drawsOverSelection,
	visibleByDefault
} from '$lib/kicad-viewer/layers';
import { boardNets, findPart, NetIndex, search } from '$lib/kicad-viewer/find';
import { bestHit, boardPickBounds, PickIndex } from '$lib/kicad-viewer/pick-index';
import type {
	BoardPickedItem,
	FromWorker,
	PointerPhase,
	Probe,
	SearchTarget,
	Stream,
	ToWorker,
	View,
	ViewportSize,
	ViewerLayer
} from '$lib/kicad-viewer/protocol';
import {
	ON_NET,
	SceneRenderer,
	SELECTED,
	type DrawImage,
	type DrawLayer,
	type Frame
} from '$lib/kicad-viewer/renderer';
import type { Board3d } from '$lib/kicad-viewer/board-3d';
import {
	decodeScene,
	type BoardScene,
	type Bounds,
	type Scene,
	type SchematicLayerKind,
	type SchematicNets,
	type SchematicScene
} from '$lib/kicad-viewer/scene';
import { pageByPath, pageDraw, sheetTarget, type PageDraw } from '$lib/kicad-viewer/schematic';

const CLICK_SLOP_PX = 4;
const PICK_TOLERANCE_PX = 3;
const LABEL_MIN_STROKE_PX = 0.5;
const SNAP_PX = 10;

/** Geometry is stored as f32 and item positions as f64. */
const SAME_POINT_MM = 1e-3;

/** The light schematic background needs a stronger cover than the dark board to make a net stand out. */
const DIM_ALPHA = { pcb: 0.65, schematic: 0.85 };

/** A found item fills at most this much of the view, so its surroundings stay readable. */
const MIN_FRAME_MM = { pcb: 20, schematic: 120 };

/** Measuring snaps to these schematic layers, whose ends are pins, wires and corners. */
const SCHEMATIC_ANCHORS = new Set<SchematicLayerKind>([
	'pin',
	'wire',
	'bus',
	'junction',
	'body',
	'sheet'
]);

type Point = [number, number];

let canvas: OffscreenCanvas | null = null;
let gl: WebGL2RenderingContext | null = null;
let size: ViewportSize = { width: 0, height: 0, dpr: 1 };
let scene: Scene | null = null;

/** The file version of `scene`, which a failed newer load leaves unchanged. */
let sceneVersion: string | null = null;

/** The scene of the last search, whose results mean nothing in another one. */
let searched: Scene | null = null;
let renderer: SceneRenderer | null = null;

/** By page, and page 0 for a board. */
const indexes = new Map<number, PickIndex>();

/** By page instance path, and `''` for a board, so a reload keeps every page's view. */
const cameras = new Map<string, Camera>();

let flipped = false;
let page = 0;
let pageLayers: PageDraw | null = null;

/** Decoded images by scene image index, `null` while decoding or after it failed. */
let bitmaps = new Map<number, ImageBitmap | null>();

let visible: boolean[] = [];
let selected: number | null = null;

/** The highlighted net's name, which a project's other view shares. */
let highlighted: string | null = null;

/** A board's nets come with its scene and a schematic's from the netlist later. */
let nets: NetIndex | null = null;

/** A probe that arrived before what it names: the scene, or a schematic's nets. */
let pendingProbe: Probe | null = null;

/** Applied once the viewport has a size, since a hidden view reports zero. */
let pendingFrame: { key: string; bounds: Bounds } | null = null;
let flags = new Uint8Array(0);
let measuring = false;

/** The ruler, whose end follows the pointer until the second click fixes it. */
let measure: { a: Point; b: Point; fixed: boolean } | null = null;
let frameRequested = false;
let shown: View | null = '2d';
let board3d: Promise<Board3d | null> | null = null;

const incoming: Record<Stream, { load: number; chunks: Uint8Array[] }> = {
	scene: { load: 0, chunks: [] },
	models: { load: 0, chunks: [] }
};

const pointers = new Map<number, { x: number; y: number }>();
let gesture = { moved: false, startX: 0, startY: 0, distance: 0 };

self.addEventListener('message', ({ data }: MessageEvent<ToWorker>) => {
	try {
		handle(data);
	} catch (error) {
		post({ type: 'error', view: '2d', message: errorMessage(error) });
	}
});

function handle(message: ToWorker) {
	switch (message.type) {
		case 'init':
			return message.view === '2d'
				? init(message.canvas, message)
				: init3d(message.canvas, message);
		case 'chunk':
			receiveChunk(message.stream, message.load).push(message.bytes);

			return;
		case 'end': {
			const bytes = concat(receiveChunk(message.stream, message.load).splice(0));

			if (message.stream === 'models') return with3d((board) => board.setModels(bytes));

			// Without a context, init already reported why the board can't be drawn.
			if (gl) load(gl, bytes, message.version);

			return;
		}

		case 'resize':
			return message.view === '2d' ? resize(message) : with3d((board) => board.resize(message));
		case 'pointer':
			if (message.view === '3d') return with3d((board) => board.pointer(message));

			return pointer(message.phase, message.id, message.x, message.y);
		case 'wheel': {
			if (message.view === '3d') return with3d((board) => board.wheel(message));

			return moveCamera((current) =>
				zoomCamera(current, size, message.x, message.y, 1 / wheelZoomFactor(message, size.height))
			);
		}

		case 'show':
			shown = message.view;
			with3d((board) => board.setShown(shown === '3d'));

			return requestFrame();
		case 'layerVisible': {
			if (scene?.kind !== 'pcb') return;

			scene.layers.forEach(({ name }, layer) => {
				if (name === message.name) visible[layer] = message.visible;
			});

			return requestFrame();
		}

		case 'componentsVisible':
			return with3d((board) => board.setComponentsVisible(message.visible));
		case 'fit':
			if (message.view === '3d') return with3d((board) => board.fit());
			cameras.delete(cameraKey());

			return requestFrame();
		case 'flip':
			if (message.view === '3d') return with3d((board) => board.flip(message.flipped));
			flipped = message.flipped;

			return moveCamera((current) => ({ ...current, flipped }));
		case 'setProjection':
			return with3d((board) => board.setProjection(message.projection));
		case 'setView':
			return with3d((board) => board.setView(message.preset));
		case 'clearSelection':
			return select(null);
		case 'find':
			return find(message.target);
		case 'probe':
			return probe(message.probe);
		case 'nets':
			return setNets(message.version, message.nets);
		case 'search':
			searched = scene;

			return post({
				type: 'searchResults',
				id: message.id,
				results: scene ? search(scene, nets, message.query) : []
			});
		case 'measure':
			measuring = message.active;
			measure = null;
			post({ type: 'measurement', measurement: null });

			return requestFrame();
		case 'page':
			return goToPage(message.path);
		case 'open':
			return open(message.x, message.y);
	}
}

/** three.js loads only once the 3D view first opens, so 2D-only use never pays for it. */
function init3d(offscreen: OffscreenCanvas, viewport: ViewportSize) {
	board3d = import('$lib/kicad-viewer/board-3d')
		.then(({ Board3d }) => new Board3d(offscreen, viewport, post))
		.catch((cause: unknown) => {
			post({ type: 'error', view: '3d', message: errorMessage(cause) });

			return null;
		});

	with3d((board) => {
		if (scene?.kind === 'pcb') board.setScene(scene);
		board.setShown(shown === '3d');
	});
}

/** Runs `use` once the 3D view exists, in message order. */
function with3d(use: (board: Board3d) => void) {
	board3d =
		board3d?.then((board) => {
			try {
				if (board) use(board);
			} catch (error) {
				post({ type: 'error', view: '3d', message: errorMessage(error) });
			}

			return board;
		}) ?? null;
}

function errorMessage(cause: unknown) {
	return cause instanceof Error ? cause.message : String(cause);
}

function init(offscreen: OffscreenCanvas, viewport: ViewportSize) {
	canvas = offscreen;

	const context = offscreen.getContext('webgl2', {
		antialias: true,
		alpha: false,
		depth: false,
		stencil: true
	});

	if (!context) throw new Error('This browser can’t draw KiCad files: WebGL2 isn’t available.');

	gl = context;

	offscreen.addEventListener('webglcontextlost', (event) => {
		event.preventDefault();
		renderer = null;
	});

	offscreen.addEventListener('webglcontextrestored', () => {
		if (scene) {
			renderer = new SceneRenderer(context, scene);
			renderer.setFlags(flags);
		}

		requestFrame();
	});

	resize(viewport);
}

/** The chunks of load `load`. A newer load drops the chunks of an unfinished older one. */
function receiveChunk(stream: Stream, load: number) {
	const current = incoming[stream];

	if (load > current.load) {
		current.load = load;
		current.chunks = [];
	}

	return load === current.load ? current.chunks : [];
}

function concat(chunks: Uint8Array[]) {
	const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
	let offset = 0;

	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}

	return bytes.buffer;
}

/**
 * Keeps each board layer's visibility by name and each schematic page's camera by instance path,
 * so a reload keeps the user's view.
 */
function load(context: WebGL2RenderingContext, buffer: ArrayBuffer, version: string | null) {
	const next = decodeScene(buffer);
	// Built before anything is torn down, so a failure keeps the previous drawing.
	const nextRenderer = new SceneRenderer(context, next);
	const shownPath = scene?.kind === 'schematic' ? scene.meta.pages[page]?.path : undefined;

	renderer?.dispose();
	renderer = nextRenderer;
	sceneVersion = version;
	indexes.clear();

	for (const bitmap of bitmaps.values()) bitmap?.close();
	bitmaps = new Map();

	if (next.kind === 'pcb') {
		const previous =
			scene?.kind === 'pcb'
				? new Map(scene.layers.map(({ name }, layer) => [name, visible[layer]]))
				: null;

		scene = next;
		visible = next.layers.map((layer) => previous?.get(layer.name) ?? visibleByDefault(layer));
		nets = boardNets(next);
		post({
			type: 'loaded',
			version,
			scene: { kind: 'pcb', layers: boardLayers(next), models: next.meta.models }
		});
		with3d((board) => board.setScene(next));
	} else {
		scene = next;
		visible = next.layers.map(() => true);
		nets = null;
		showPage(next, pageByPath(next.meta.pages, shownPath));
		post({ type: 'loaded', version, scene: { kind: 'schematic', pages: next.meta.pages, page } });
	}

	measure = null;
	pendingFrame = null;

	// Item indexes don't survive a reload, so the selection can't either.
	const waiting = pendingProbe;
	select(null, {
		announce: selected !== null || highlighted !== null,
		probe: waiting !== null
	});

	if (waiting) probe(waiting);
}

/** Only nets for the shown scene apply. A newer scene fetches its own. */
function setNets(version: string, next: SchematicNets) {
	if (scene?.kind !== 'schematic' || version !== sceneVersion) return;

	nets = new NetIndex(next.nets, next.items);

	if (pendingProbe) probe(pendingProbe);
	else if (selected !== null) select(selected);
}

/** One entry per board layer, top first, which toggles all of that layer's parts. */
function boardLayers(board: BoardScene) {
	const listed = new Map<string, ViewerLayer>();

	for (const part of drawOrder(board, false)) {
		const layer = board.layers[part];

		if (listed.has(layer.name)) continue;
		listed.set(layer.name, {
			name: layer.name,
			label: layer.userName ?? layer.name,
			color: cssColor(layerColor(layer)),
			visible: visible[part]
		});
	}

	return [...listed.values()].reverse();
}

function showPage(schematic: SchematicScene, next: number) {
	page = Math.min(Math.max(next, 0), schematic.meta.pages.length - 1);
	pageLayers = pageDraw(schematic, page);
	measure = null;
	requestFrame();
}

/** Answers with the page it shows, so the UI follows even when the path is gone after a reload. */
function goToPage(path: string) {
	if (scene?.kind !== 'schematic') return;

	const next = scene.meta.pages.findIndex((candidate) => candidate.path === path);

	if (next !== -1 && next !== page) {
		showPage(scene, next);
		select(null, { net: highlighted });
	}

	post({ type: 'page', page });
}

/** Opens a page for a reason of the worker's own, which the page has to follow. */
function openPage(schematic: SchematicScene, next: number) {
	if (next === page) return;
	showPage(schematic, next);
	post({ type: 'page', page });
}

function cameraKey() {
	return scene?.kind === 'schematic' ? (scene.meta.pages[page]?.path ?? '') : '';
}

function resize(viewport: ViewportSize) {
	size = viewport;

	// A hidden viewer reports zero. Keeping the old canvas size avoids a blank frame on return.
	if (!canvas || !hasSize()) return;

	canvas.width = Math.round(viewport.width * viewport.dpr);
	canvas.height = Math.round(viewport.height * viewport.dpr);
	requestFrame();
}

function hasSize() {
	return size.width > 0 && size.height > 0;
}

function pointer(phase: PointerPhase, id: number, x: number, y: number) {
	const previous = pointers.get(id);

	if (phase === 'down') {
		pointers.set(id, { x, y });

		if (pointers.size === 1) gesture = { moved: false, startX: x, startY: y, distance: 0 };
		else gesture = { ...gesture, moved: true, distance: pinchDistance() };

		return;
	}

	if (!previous) {
		if (phase === 'move' && measuring) followMeasure(x, y);

		return;
	}

	if (phase === 'move') {
		const before = pinchCenter();
		pointers.set(id, { x, y });

		if (Math.hypot(x - gesture.startX, y - gesture.startY) > CLICK_SLOP_PX) gesture.moved = true;

		if (pointers.size === 1)
			return moveCamera((current) => panCamera(current, x - previous.x, y - previous.y));

		const after = pinchCenter();
		const distance = pinchDistance();
		const factor = gesture.distance > 0 ? distance / gesture.distance : 1;
		gesture.distance = distance;

		return moveCamera((current) =>
			zoomCamera(
				panCamera(current, after.x - before.x, after.y - before.y),
				size,
				after.x,
				after.y,
				factor
			)
		);
	}

	pointers.delete(id);

	if (pointers.size > 1) gesture.distance = pinchDistance();

	if (phase !== 'up' || pointers.size > 0 || gesture.moved) return;

	if (measuring) placeMeasure(x, y);
	else select(itemAt(x, y));
}

function pinchCenter() {
	const points = [...pointers.values()].slice(0, 2);

	return {
		x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
		y: points.reduce((sum, point) => sum + point.y, 0) / points.length
	};
}

function pinchDistance() {
	const [a, b] = [...pointers.values()];

	return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
}

function moveCamera(change: (current: Camera) => Camera) {
	const current = currentCamera();

	if (!current) return;
	cameras.set(cameraKey(), change(current));
	requestFrame();
}

/** Fits once the viewport has a size, since a hidden panel reports zero. */
function currentCamera() {
	const key = cameraKey();

	if (pendingFrame && scene && hasSize()) {
		if (pendingFrame.key === key) {
			cameras.set(key, fitCamera(pendingFrame.bounds, size, scene.kind === 'pcb' && flipped));
		}

		pendingFrame = null;
	}

	let camera = cameras.get(key);

	if (!camera && scene && hasSize()) {
		camera =
			scene.kind === 'pcb'
				? fitCamera(scene.meta.bounds, size, flipped)
				: fitCamera(paperBounds(scene), size, false);
		cameras.set(key, camera);
	}

	return camera ?? null;
}

function paperBounds(schematic: SchematicScene): Bounds {
	const [width, height] = schematic.meta.pages[page].paper;

	return [0, 0, width, height];
}

/** Layer part indexes from bottom to top for one side of the board. */
function drawOrder(current: BoardScene, fromBack: boolean) {
	const ranks = current.layers.map((layer) => drawRank(layer, fromBack));

	return current.layers.map((_, layer) => layer).sort((a, b) => compareRanks(ranks[a], ranks[b]));
}

function open(x: number, y: number) {
	if (scene?.kind !== 'schematic') return;

	const item = itemAt(x, y);
	const target = item === null ? null : sheetTarget(scene.meta.items, item);

	if (target === null) return;
	openPage(scene, target);
	select(null, { net: highlighted });
}

function itemAt(x: number, y: number) {
	const current = currentCamera();

	if (!scene || !current) return null;

	const [sx, sy] = toBoard(current, size, x, y);

	const hits = pickIndex().hits(
		sx,
		sy,
		PICK_TOLERANCE_PX / current.zoom,
		(layer) => visible[layer]
	);

	if (scene.kind === 'pcb') {
		const order = drawOrder(scene, flipped);

		return bestHit(hits, scene, (layer) => order.indexOf(layer))?.item ?? null;
	}

	const order = pageLayers?.layers ?? [];
	const best = bestHit(hits, scene, (layer) => order.indexOf(layer));

	if (best && order.indexOf(best.layer) >= (pageLayers?.imagesBefore ?? 0)) return best.item;

	return imageAt(scene, sx, sy) ?? best?.item ?? null;
}

/** The topmost drawn image of the page under a point, since images have no geometry to pick. */
function imageAt(schematic: SchematicScene, x: number, y: number) {
	const images = pageLayers?.images ?? [];

	for (let index = images.length - 1; index >= 0; index--) {
		if (!bitmaps.get(images[index])) continue;

		const { bbox, item } = schematic.meta.images[images[index]];

		if (x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3]) return item;
	}

	return null;
}

function pickIndex() {
	const current = scene!;
	const key = current.kind === 'pcb' ? 0 : page;
	let index = indexes.get(key);

	if (!index) {
		index =
			current.kind === 'pcb'
				? new PickIndex(
						current,
						current.layers.map((_, layer) => layer),
						boardPickBounds(current)
					)
				: new PickIndex(current, pageLayers?.layers ?? [], paperBounds(current));
		indexes.set(key, index);
	}

	return index;
}

type SelectOptions = {
	/** The net to highlight. By default, the item's own net. */
	net?: string | null;
	frame?: boolean;
	announce?: boolean;
	probe?: boolean;
};

/** Selects an item with its children and highlights a net, both optional. Replaces a waiting probe. */
function select(item: number | null, options: SelectOptions = {}) {
	pendingProbe = null;

	if (!scene) return;

	const { items } = scene.meta;
	const net = options.net !== undefined ? options.net : item === null ? null : nets?.netOf(item);

	selected = item;
	highlighted = net && nets?.byName.has(net) ? net : null;
	flags = new Uint8Array(items.length);

	if (highlighted) for (const member of nets!.itemsOf(highlighted)) flags[member] = ON_NET;

	if (item !== null) {
		flags[item] = SELECTED;

		items.forEach(({ parent }, child) => {
			if (parent === item) flags[child] = SELECTED;
		});
	}

	renderer?.setFlags(flags);
	requestFrame();

	if (options.frame) frameSelection(scene);

	if (options.announce === false) return;

	post({
		type: 'selection',
		selection: { pick: describe(scene, item), net: highlighted, probe: options.probe ?? false }
	});
}

function describe(current: Scene, item: number | null) {
	if (item === null) return null;

	const { parent } = current.meta.items[item];

	return current.kind === 'pcb'
		? {
				kind: 'pcb' as const,
				item: describeBoardItem(current, item),
				parent: parent === null ? null : describeBoardItem(current, parent)
			}
		: {
				kind: 'schematic' as const,
				item: current.meta.items[item],
				parent: parent === null ? null : current.meta.items[parent]
			};
}

function find(target: SearchTarget) {
	if (scene !== searched) return;

	if ('item' in target) select(target.item, { frame: true });
	else select(null, { net: target.net, frame: true });
}

/** Waits for the scene, or a schematic's nets when the probe names only a net. */
function probe(request: Probe) {
	const { path, reference, net, frame } = request;

	if (!scene) {
		pendingProbe = request;

		return;
	}

	const part =
		path === null && reference === null ? null : findPart(scene.meta.items, path, reference);

	if (part !== null) return select(part, { frame, probe: true });

	if (net !== null && !nets) {
		pendingProbe = request;

		return;
	}

	select(null, { net, frame, probe: true });
}

/** Frames the selected item, else the highlighted net on this page or the first page it's on. */
function frameSelection(current: Scene) {
	const { items } = current.meta;
	let members = selected !== null ? [selected] : highlighted ? nets!.itemsOf(highlighted) : [];

	if (current.kind === 'schematic' && members.length > 0) {
		const onPage = members.filter((member) => current.meta.items[member].page === page);

		if (onPage.length === 0) {
			openPage(current, current.meta.items[members[0]].page);
			members = members.filter((member) => current.meta.items[member].page === page);
		} else {
			members = onPage;
		}
	}

	if (members.length === 0) return;

	let [minX, minY, maxX, maxY] = items[members[0]].bbox;

	for (const member of members) {
		const bbox = items[member].bbox;
		minX = Math.min(minX, bbox[0]);
		minY = Math.min(minY, bbox[1]);
		maxX = Math.max(maxX, bbox[2]);
		maxY = Math.max(maxY, bbox[3]);
	}

	const grow = (low: number, high: number) =>
		Math.max(MIN_FRAME_MM[current.kind] - (high - low), 0) / 2;

	const growX = grow(minX, maxX);
	const growY = grow(minY, maxY);

	pendingFrame = {
		key: cameraKey(),
		bounds: [minX - growX, minY - growY, maxX + growX, maxY + growY]
	};
	requestFrame();
}

function placeMeasure(x: number, y: number) {
	const point = snap(x, y);

	if (!point) return;

	measure =
		measure && !measure.fixed
			? { ...measure, b: point, fixed: true }
			: { a: point, b: point, fixed: false };
	requestFrame();
}

function followMeasure(x: number, y: number) {
	if (!measure || measure.fixed) return;
	measure.b = snap(x, y) ?? measure.b;
	requestFrame();
}

/**
 * The pad under the pointer's center, else the nearest segment end or circle center. A schematic
 * pin snaps only where it connects.
 */
function snap(x: number, y: number): Point | null {
	const current = currentCamera();

	if (!scene || !current) return null;

	const [bx, by] = toBoard(current, size, x, y);
	const index = pickIndex();

	if (scene.kind === 'pcb') {
		const { items } = scene.meta;

		const pad = index
			.hits(bx, by, 0, (layer) => visible[layer])
			.find(({ item }) => items[item].kind === 'pad' && items[item].position);

		if (pad) return [items[pad.item].position![0], items[pad.item].position![1]];
	}

	const accept = (layer: number, item: number, px: number, py: number) => {
		if (!visible[layer]) return false;

		if (scene!.kind === 'schematic') {
			if (!SCHEMATIC_ANCHORS.has(scene!.layers[layer].kind)) return false;

			const anchored = scene!.meta.items[item];

			return (
				anchored.kind !== 'pin' ||
				Math.hypot(anchored.position[0] - px, anchored.position[1] - py) < SAME_POINT_MM
			);
		}

		const kind = scene!.meta.items[item].kind;

		return scene!.layers[layer].part !== 'labels' && kind !== 'text' && kind !== 'dimension';
	};

	return index.nearestAnchor(bx, by, SNAP_PX / current.zoom, accept) ?? [bx, by];
}

function postMeasurement(current: Camera) {
	if (!measure) return post({ type: 'measurement', measurement: null });

	const { a, b } = measure;

	post({
		type: 'measurement',
		measurement: {
			a: toScreen(current, size, a[0], a[1]),
			b: toScreen(current, size, b[0], b[1]),
			dx: b[0] - a[0],
			dy: b[1] - a[1],
			distance: Math.hypot(b[0] - a[0], b[1] - a[1])
		}
	});
}

function describeBoardItem(board: BoardScene, item: number): BoardPickedItem {
	const { kind, layer, net, reference, value, footprint, number, text, position, path } =
		board.meta.items[item];

	return {
		kind,
		layer,
		net: net ? board.meta.nets[net] || null : null,
		reference,
		value,
		footprint,
		number,
		text,
		position,
		path
	};
}

function requestFrame() {
	if (frameRequested) return;
	frameRequested = true;

	if ('requestAnimationFrame' in self) self.requestAnimationFrame(drawFrame);
	else setTimeout(drawFrame, 16);
}

function drawFrame() {
	frameRequested = false;

	const current = currentCamera();

	if (shown !== '2d' || !scene || !renderer || !current || !hasSize() || gl?.isContextLost()) {
		return;
	}

	const { scale, offset } = clipTransform(current, size);
	const [r, g, b] = scene.kind === 'pcb' ? BACKGROUND : SCHEMATIC_BACKGROUND;

	const view = {
		scale,
		offset,
		pxPerMm: current.zoom * size.dpr,
		selection: selected !== null,
		dim: highlighted ? ([r, g, b, DIM_ALPHA[scene.kind]] satisfies Rgba) : null
	};

	renderer.draw(
		scene.kind === 'pcb' ? { ...view, ...boardFrame(scene) } : { ...view, ...schematicFrame(scene) }
	);

	if (measuring) postMeasurement(current);

	// Build the pick index after the first frame is on screen, so opening shows the drawing first.
	const drawn = scene;

	if (!indexes.has(scene.kind === 'pcb' ? 0 : page)) {
		setTimeout(() => scene === drawn && pickIndex(), 0);
	}
}

type LayerFrame = Omit<Frame, 'scale' | 'offset' | 'pxPerMm' | 'selection' | 'dim'>;

function boardFrame(board: BoardScene): LayerFrame {
	const layers: DrawLayer[] = [];
	const overlays: DrawLayer[] = [];

	for (const part of drawOrder(board, flipped)) {
		if (!visible[part]) continue;

		const layer = board.layers[part];

		(drawsOverSelection(drawRank(layer, flipped)) ? overlays : layers).push({
			index: part,
			color: layerColor(layer),
			minWidthPx: layer.part === 'labels' ? LABEL_MIN_STROKE_PX * size.dpr : 0
		});
	}

	return { background: BACKGROUND, selectionColor: SELECTION, layers, overlays, images: null };
}

function schematicFrame(schematic: SchematicScene): LayerFrame {
	const draw = pageLayers ?? pageDraw(schematic, page);

	// Transparent layers stay pickable, as KiCad selects a sheet by clicking inside it.
	const drawn = (indexes: number[]): DrawLayer[] =>
		indexes.flatMap((index) => {
			const color = schematicLayerColor(schematic.layers[index]);

			return color[3] > 0 ? [{ index, color, minWidthPx: 0 }] : [];
		});

	const below = drawn(draw.layers.slice(0, draw.imagesBefore));

	return {
		background: SCHEMATIC_BACKGROUND,
		selectionColor: SCHEMATIC_SELECTION,
		layers: [...below, ...drawn(draw.layers.slice(draw.imagesBefore))],
		overlays: [],
		images: { before: below.length, images: pageImages(schematic, draw.images) }
	};
}

/** The page's decoded images. Starts decoding the rest, which draw once they're ready. */
function pageImages(schematic: SchematicScene, indexes: number[]) {
	const ready: DrawImage[] = [];

	for (const index of indexes) {
		const bitmap = bitmaps.get(index);

		if (bitmap) ready.push({ key: index, bitmap, bbox: schematic.meta.images[index].bbox });
		else if (bitmap === undefined) decodeImage(schematic, index);
	}

	return ready;
}

function decodeImage(schematic: SchematicScene, index: number) {
	const { offset, length } = schematic.meta.images[index];
	const owner = bitmaps;
	const imagesStart = schematic.geometryOffset + schematic.geometryBytes;
	const bytes = new Uint8Array(schematic.buffer, imagesStart + offset, length);

	owner.set(index, null);
	createImageBitmap(new Blob([bytes], { type: 'image/png' }), { premultiplyAlpha: 'none' }).then(
		(bitmap) => {
			if (owner !== bitmaps) return bitmap.close();
			owner.set(index, bitmap);
			requestFrame();
		},
		() => {}
	);
}

function post(message: FromWorker) {
	self.postMessage(message);
}
