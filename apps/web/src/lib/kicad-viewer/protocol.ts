import type { Size } from '$lib/kicad-viewer/camera';
import type {
	BoardItem,
	SchematicItem,
	SchematicNets,
	SchematicPage
} from '$lib/kicad-viewer/scene';
import type { CameraQuaternion, Projection, ViewPreset } from '$lib/viewer-3d/viewport';

export type ViewportSize = Size & { dpr: number };

export type PointerPhase = 'down' | 'move' | 'up' | 'cancel';

export type View = '2d' | '3d';

/** The board scene, or the GLB of its component models from KiCad. */
export type Stream = 'scene' | 'models';

export type PointerInput = {
	phase: PointerPhase;
	id: number;
	x: number;
	y: number;
	/** Pressed button on `down`: 0 primary, 1 middle, 2 secondary. */
	button: number;
	shift: boolean;
};

export type WheelInput = {
	x: number;
	y: number;
	deltaY: number;
	deltaMode: number;
	pinch: boolean;
};

/**
 * Selects what the other view of a project selected: the symbol or footprint with `path`, else
 * the one named `reference`, else highlights `net`. All `null` clears the selection.
 */
export type Probe = {
	path: string | null;
	reference: string | null;
	net: string | null;
	frame: boolean;
};

/** An item's index means nothing outside the scene of `version`. */
export type SearchTarget = { item: number; version: string | null } | { net: string };

export type SearchResult = { label: string; detail: string; target: SearchTarget };

export type ToWorker =
	| ({ type: 'init'; view: View; canvas: OffscreenCanvas } & ViewportSize)
	| { type: 'chunk'; stream: Stream; load: number; bytes: Uint8Array<ArrayBuffer> }
	| { type: 'end'; stream: Stream; load: number; version: string | null }
	| ({ type: 'resize'; view: View } & ViewportSize)
	| ({ type: 'pointer'; view: View } & PointerInput)
	| ({ type: 'wheel'; view: View } & WheelInput)
	| { type: 'show'; view: View | null }
	| { type: 'layerVisible'; name: string; visible: boolean }
	| { type: 'componentsVisible'; visible: boolean }
	| { type: 'fit'; view: View }
	| { type: 'flip'; view: View; flipped: boolean }
	| { type: 'setProjection'; projection: Projection }
	| { type: 'setView'; preset: ViewPreset }
	| { type: 'clearSelection' }
	| { type: 'find'; target: SearchTarget }
	| { type: 'probe'; probe: Probe }
	| { type: 'nets'; version: string; nets: SchematicNets }
	| { type: 'search'; id: number; query: string }
	| { type: 'measure'; active: boolean }
	| { type: 'page'; path: string }
	| { type: 'open'; x: number; y: number };

export type ViewerLayer = {
	name: string;
	label: string;
	color: string;
	visible: boolean;
};

export type BoardPickedItem = Omit<BoardItem, 'parent' | 'net' | 'bbox'> & { net: string | null };

export type PickResult =
	| { kind: 'pcb'; item: BoardPickedItem; parent: BoardPickedItem | null }
	| { kind: 'schematic'; item: SchematicItem; parent: SchematicItem | null };

/** `probe` marks a selection another view asked for, which shouldn't probe back. */
export type Selection = { pick: PickResult | null; net: string | null; probe: boolean };

/** Ends in canvas pixels and lengths in mm. */
export type Measurement = {
	a: [number, number];
	b: [number, number];
	dx: number;
	dy: number;
	distance: number;
};

/** `page` is the page the worker shows, which a reload keeps by instance path. */
export type LoadedScene =
	| { kind: 'pcb'; layers: ViewerLayer[]; models: string | null }
	| { kind: 'schematic'; pages: SchematicPage[]; page: number };

export type FromWorker =
	| { type: 'loaded'; version: string | null; scene: LoadedScene }
	| { type: 'selection'; selection: Selection }
	| { type: 'searchResults'; id: number; results: SearchResult[] }
	| { type: 'measurement'; measurement: Measurement | null }
	/** The page the worker shows, after it opened one itself or answered a page request. */
	| { type: 'page'; page: number }
	| { type: 'camera'; quaternion: CameraQuaternion }
	| { type: 'error'; view: View; message: string }
	| { type: 'models'; error: string | null };
