import type { ModelFormat } from '$lib/viewer-3d/formats';
import type {
	CameraQuaternion,
	PointerInput,
	Projection,
	ViewPreset,
	ViewportSize,
	WheelInput
} from '$lib/viewer-3d/viewport';

export type ShadingMode = 'shaded-edges' | 'shaded' | 'wireframe' | 'xray';

export type ModelPart = {
	id: number;
	name: string;
	color: string;
	visible: boolean;
};

export type ModelStats = {
	format: ModelFormat;
	/** Bounding box size in model units: [width, depth, height] (or [X, Y, Z]). */
	size: [number, number, number];
	triangles: number;
	zUp: boolean;
	parts: ModelPart[];
};

export type ToModelWorker =
	| ({ type: 'init'; canvas: OffscreenCanvas; reducedMotion: boolean } & ViewportSize)
	| { type: 'start'; load: number }
	| { type: 'cancel'; load: number }
	| { type: 'chunk'; load: number; bytes: Uint8Array<ArrayBuffer> }
	| { type: 'end'; load: number; format: ModelFormat; name: string; sourceUrl?: string }
	| ({ type: 'resize' } & ViewportSize)
	| ({ type: 'pointer' } & PointerInput)
	| ({ type: 'wheel' } & WheelInput)
	| { type: 'fit' }
	| { type: 'setView'; preset: ViewPreset }
	| { type: 'setProjection'; projection: Projection }
	| { type: 'setShading'; shading: ShadingMode }
	| { type: 'setGrid'; visible: boolean }
	| { type: 'setPartVisible'; id: number; visible: boolean }
	| { type: 'setReducedMotion'; reduced: boolean }
	| { type: 'snapshot'; id: number };

export type FromModelWorker =
	| { type: 'loaded'; load: number; stats: ModelStats }
	| { type: 'camera'; quaternion: CameraQuaternion }
	| { type: 'snapshot'; id: number; blob: Blob | null }
	| { type: 'error'; load?: number; message: string };
