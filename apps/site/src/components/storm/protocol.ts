export const PRODUCTS = ['robot', 'arm', 'watch', 'board', 'game', 'app'] as const;

export type Product = (typeof PRODUCTS)[number];

export type StormAssets = {
	parts: string;
	controllerTop: string;
	devboardTop: string;
	watchDial: string;
	app: { src: string; width: number; height: number };
};

export type StormView = {
	width: number;
	height: number;
	/** How far right of the canvas's middle the storm stands, in pixels. */
	centerOffset: number;
};

export type StormStart = {
	view: StormView;
	pixelRatio: number;
	product: Product;
	reducedMotion: boolean;
};

export type StormPointer = { id: number; x: number; y: number; time: number; mouse: boolean };

export type PointerPhase = 'down' | 'move' | 'up' | 'cancel' | 'leave';

export type StormCommand =
	| { type: 'show'; product: Product }
	| { type: 'play'; playing: boolean }
	| { type: 'resize'; view: StormView }
	| { type: 'visible'; visible: boolean }
	| { type: 'pointer'; phase: PointerPhase; pointer: StormPointer };

export type StormMessage =
	| { type: 'load'; assets: StormAssets }
	| ({ type: 'start'; canvas: OffscreenCanvas } & StormStart)
	| StormCommand;

export type StormEvent =
	| { type: 'drawable'; drawable: boolean }
	| { type: 'pick'; product: Product }
	| { type: 'hold'; held: boolean }
	| { type: 'cursor'; cursor: string }
	| { type: 'failed'; message: string };
