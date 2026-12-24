import type { Size } from '$lib/kicad-viewer/camera';
import type { BoardItem, SchematicItem, SchematicPage } from '$lib/kicad-viewer/scene';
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

export type ToWorker =
	| ({ type: 'init'; view: View; canvas: OffscreenCanvas } & ViewportSize)
	| { type: 'chunk'; stream: Stream; load: number; bytes: Uint8Array<ArrayBuffer> }
	| { type: 'end'; stream: Stream; load: number }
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

/** `page` is the page the worker shows, which a reload keeps by instance path. */
export type LoadedScene =
	| { kind: 'pcb'; layers: ViewerLayer[]; models: string | null }
	| { kind: 'schematic'; pages: SchematicPage[]; page: number };

export type FromWorker =
	| { type: 'loaded'; scene: LoadedScene }
	| { type: 'pick'; pick: PickResult | null }
	| { type: 'enter'; page: number }
	| { type: 'camera'; quaternion: CameraQuaternion }
	| { type: 'error'; view: View; message: string }
	| { type: 'models'; error: string | null };
