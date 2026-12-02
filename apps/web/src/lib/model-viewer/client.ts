import type {
	FromModelWorker,
	ModelStats,
	ShadingMode,
	ToModelWorker
} from '$lib/model-viewer/protocol';
import type { ModelFormat } from '$lib/viewer-3d/formats';
import type {
	CameraQuaternion,
	PointerPhase,
	Projection,
	ViewPreset
} from '$lib/viewer-3d/viewport';

type ModelViewerEvents = {
	onLoaded: (stats: ModelStats) => void;
	onCamera?: (quaternion: CameraQuaternion) => void;
	onError: (message: string) => void;
	/** Return false to let the wheel event scroll the page instead of zooming. */
	shouldCaptureWheel?: (event: WheelEvent) => boolean;
	/** Initial CSS touch-action on the canvas ('none' for full viewers, 'pan-y' for inline cards). */
	initialTouchAction?: 'none' | 'pan-y';
};

export class ModelViewerClient {
	private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
	private readonly canvas: HTMLCanvasElement;
	private readonly resizeObserver: ResizeObserver;
	private readonly listeners = new AbortController();
	private size = { width: 0, height: 0 };
	private loads = 0;
	private snapshotCounter = 0;
	private readonly pendingSnapshots = new Map<number, (blob: Blob | null) => void>();

	constructor(
		private readonly container: HTMLElement,
		private readonly events: ModelViewerEvents
	) {
		this.worker.addEventListener('message', ({ data }: MessageEvent<FromModelWorker>) => {
			if (data.type === 'loaded') {
				if (data.load === this.loads) events.onLoaded(data.stats);
			} else if (data.type === 'camera') events.onCamera?.(data.quaternion);
			else if (data.type === 'snapshot') {
				const resolve = this.pendingSnapshots.get(data.id);
				this.pendingSnapshots.delete(data.id);
				resolve?.(data.blob);
			} else {
				if (data.load === undefined || data.load === this.loads) events.onError(data.message);
			}
		});

		this.worker.addEventListener('error', (event) => {
			event.preventDefault();
			events.onError(event.message || 'The 3D viewer stopped.');
		});

		this.canvas = document.createElement('canvas');
		const touchAction = events.initialTouchAction ?? 'none';
		this.canvas.style.cssText = `position: absolute; inset: 0; width: 100%; height: 100%; touch-action: ${touchAction}; display: block`;
		this.container.prepend(this.canvas);

		const rect = this.canvas.getBoundingClientRect();
		this.size = { width: rect.width, height: rect.height };

		const offscreen = this.canvas.transferControlToOffscreen();

		const reducedMotion =
			globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

		this.post({ type: 'init', canvas: offscreen, reducedMotion, ...this.viewport() }, [offscreen]);

		this.resizeObserver = new ResizeObserver((entries) => {
			for (const { contentRect } of entries) {
				this.size = { width: contentRect.width, height: contentRect.height };
				this.post({ type: 'resize', ...this.viewport() });
			}
		});
		this.resizeObserver.observe(this.canvas);

		this.attachInput();
		this.watchDpr();
	}

	cancelLoad() {
		const load = ++this.loads;
		this.post({ type: 'cancel', load });
	}

	async load(
		stream: ReadableStream<Uint8Array>,
		format: ModelFormat,
		name: string,
		sourceUrl?: string
	) {
		const load = ++this.loads;
		this.post({ type: 'start', load });
		const reader = stream.getReader();

		while (true) {
			const chunk = await reader.read();

			if (chunk.done) break;

			if (load !== this.loads) return reader.cancel();

			const bytes: Uint8Array<ArrayBuffer> =
				chunk.value.buffer instanceof ArrayBuffer
					? new Uint8Array(chunk.value.buffer, chunk.value.byteOffset, chunk.value.byteLength)
					: new Uint8Array(chunk.value);

			this.post({ type: 'chunk', load, bytes }, [bytes.buffer]);
		}

		if (load === this.loads) this.post({ type: 'end', load, format, name, sourceUrl });
	}

	fit() {
		this.post({ type: 'fit' });
	}

	setView(preset: ViewPreset) {
		this.post({ type: 'setView', preset });
	}

	setProjection(projection: Projection) {
		this.post({ type: 'setProjection', projection });
	}

	setShading(shading: ShadingMode) {
		this.post({ type: 'setShading', shading });
	}

	setTouchInteractive(enabled: boolean) {
		this.canvas.style.touchAction = enabled ? 'none' : 'pan-y';
	}

	setGrid(visible: boolean) {
		this.post({ type: 'setGrid', visible });
	}

	setPartVisible(id: number, visible: boolean) {
		this.post({ type: 'setPartVisible', id, visible });
	}

	captureSnapshot(): Promise<Blob | null> {
		const id = ++this.snapshotCounter;

		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.pendingSnapshots.delete(id);
				resolve(null);
			}, 1_000);

			this.pendingSnapshots.set(id, (blob) => {
				clearTimeout(timer);
				resolve(blob);
			});
			this.post({ type: 'snapshot', id });
		});
	}

	dispose() {
		for (const resolve of this.pendingSnapshots.values()) resolve(null);
		this.pendingSnapshots.clear();
		this.worker.terminate();
		this.resizeObserver.disconnect();
		this.listeners.abort();
		this.canvas.remove();
	}

	private attachInput() {
		const { canvas } = this;
		const { signal } = this.listeners;

		const onPointer = (phase: PointerPhase) => (event: PointerEvent) => {
			if (phase === 'down') {
				if (event.button > 2) return;
				canvas.setPointerCapture(event.pointerId);
			} else if (!canvas.hasPointerCapture(event.pointerId) && phase === 'move') return;

			this.post({
				type: 'pointer',
				phase,
				id: event.pointerId,
				x: event.offsetX,
				y: event.offsetY,
				button: event.button,
				shift: event.shiftKey
			});
		};

		const onWheel = (event: WheelEvent) => {
			if (this.events.shouldCaptureWheel && !this.events.shouldCaptureWheel(event)) return;

			event.preventDefault();
			this.post({
				type: 'wheel',
				x: event.offsetX,
				y: event.offsetY,
				deltaY: event.deltaY,
				deltaMode: event.deltaMode,
				pinch: event.ctrlKey
			});
		};

		canvas.addEventListener('pointerdown', onPointer('down'), { signal });
		canvas.addEventListener('pointermove', onPointer('move'), { signal });
		canvas.addEventListener('pointerup', onPointer('up'), { signal });
		canvas.addEventListener('pointercancel', onPointer('cancel'), { signal });
		canvas.addEventListener('wheel', onWheel, { passive: false, signal });
		canvas.addEventListener('dblclick', () => this.fit(), { signal });
		canvas.addEventListener('contextmenu', (event) => event.preventDefault(), { signal });
	}

	private viewport() {
		return { ...this.size, dpr: devicePixelRatio };
	}

	private watchDpr() {
		const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);

		const onChange = () => {
			this.post({ type: 'resize', ...this.viewport() });
			this.watchDpr();
		};

		query.addEventListener('change', onChange, { once: true, signal: this.listeners.signal });
	}

	private post(message: ToModelWorker, transfer: Transferable[] = []) {
		this.worker.postMessage(message, transfer);
	}
}
