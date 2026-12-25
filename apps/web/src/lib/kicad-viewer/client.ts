import type {
	FromWorker,
	LoadedScene,
	Measurement,
	PointerPhase,
	Probe,
	SearchResult,
	SearchTarget,
	Selection,
	Stream,
	ToWorker,
	View
} from '$lib/kicad-viewer/protocol';
import type { SchematicNets } from '$lib/kicad-viewer/scene';
import type { CameraQuaternion, Projection, ViewPreset } from '$lib/viewer-3d/viewport';

type ViewerEvents = {
	onLoaded: (scene: LoadedScene, version: string | null) => void;
	onSelection: (selection: Selection) => void;
	onError: (view: View, message: string) => void;
	onCamera?: (quaternion: CameraQuaternion) => void;
	onModels?: (error: string | null) => void;
	/** The worker opened a schematic page, for a sheet or a found item. */
	onPage?: (page: number) => void;
	onMeasurement?: (measurement: Measurement | null) => void;
};

/**
 * Draws a board or a schematic. A board's 2D and 3D canvases share the worker, and the 3D canvas
 * and three.js start only on the first `show('3d')`.
 */
export class SceneViewerClient {
	private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
	private readonly canvases = new Map<View, HTMLCanvasElement>();
	private readonly sizes = new Map<View, { width: number; height: number }>();
	private readonly resizeObserver: ResizeObserver;
	private readonly listeners = new AbortController();
	private readonly loads: Record<Stream, number> = { scene: 0, models: 0 };
	private readonly searches = new Map<number, (results: SearchResult[]) => void>();
	private searchId = 0;
	/** Measuring follows the pointer without a pressed button. */
	private measuring = false;

	constructor(
		private readonly container: HTMLElement,
		events: ViewerEvents
	) {
		this.worker.addEventListener('message', ({ data }: MessageEvent<FromWorker>) => {
			if (data.type === 'loaded') events.onLoaded(data.scene, data.version);
			else if (data.type === 'selection') events.onSelection(data.selection);
			else if (data.type === 'searchResults') this.resolveSearch(data.id, data.results);
			else if (data.type === 'measurement') events.onMeasurement?.(data.measurement);
			else if (data.type === 'page') events.onPage?.(data.page);
			else if (data.type === 'camera') events.onCamera?.(data.quaternion);
			else if (data.type === 'models') events.onModels?.(data.error);
			else events.onError(data.view, data.message);
		});

		this.worker.addEventListener('error', (event) => {
			event.preventDefault();
			events.onError('2d', event.message || 'The KiCad viewer stopped.');
		});

		this.resizeObserver = new ResizeObserver((entries) => {
			for (const { target, contentRect } of entries) {
				const view = target === this.canvases.get('3d') ? '3d' : '2d';
				this.sizes.set(view, { width: contentRect.width, height: contentRect.height });
				this.post({ type: 'resize', view, ...this.viewport(view) });
			}
		});

		this.attach('2d');
		this.watchDpr();
	}

	/** Shows one view and draws only it, or hides both with `null`. */
	show(view: View | null) {
		if (view && !this.canvases.has(view)) this.attach(view);

		for (const [name, canvas] of this.canvases) canvas.hidden = name !== view;
		this.post({ type: 'show', view });
	}

	/**
	 * Moves each chunk of `stream` to the worker without copying, so the page never holds the
	 * whole file. Transferring the stream itself makes Firefox copy every chunk on this thread.
	 * A `null` stream sends an empty file.
	 */
	async load(
		kind: Stream,
		stream: ReadableStream<Uint8Array<ArrayBuffer>> | null,
		version: string | null = null
	) {
		const load = ++this.loads[kind];
		const reader = stream?.getReader();

		if (reader) {
			while (true) {
				const chunk = await reader.read();

				if (chunk.done) break;

				if (load !== this.loads[kind]) {
					await reader.cancel();

					return;
				}

				this.post({ type: 'chunk', stream: kind, load, bytes: chunk.value }, [chunk.value.buffer]);
			}
		}

		if (load === this.loads[kind]) this.post({ type: 'end', stream: kind, load, version });
	}

	setLayerVisible(name: string, visible: boolean) {
		this.post({ type: 'layerVisible', name, visible });
	}

	setComponentsVisible(visible: boolean) {
		this.post({ type: 'componentsVisible', visible });
	}

	fit(view: View) {
		this.post({ type: 'fit', view });
	}

	flip(view: View, flipped: boolean) {
		this.post({ type: 'flip', view, flipped });
	}

	setProjection(projection: Projection) {
		this.post({ type: 'setProjection', projection });
	}

	setView(preset: ViewPreset) {
		this.post({ type: 'setView', preset });
	}

	clearSelection() {
		this.post({ type: 'clearSelection' });
	}

	/** Pages go by instance path, which still means the same sheet if a reload renumbers them. */
	showPage(path: string) {
		this.post({ type: 'page', path });
	}

	/** Selects a found item or highlights a found net, and frames it. */
	find(target: SearchTarget) {
		this.post({ type: 'find', target });
	}

	probe(probe: Probe) {
		this.post({ type: 'probe', probe });
	}

	/** Names the nets of the scene of `version`. */
	setNets(version: string, nets: SchematicNets) {
		this.post({ type: 'nets', version, nets });
	}

	/** Only the latest search resolves. Older ones resolve empty. */
	search(query: string) {
		const id = ++this.searchId;

		for (const resolve of this.searches.values()) resolve([]);
		this.searches.clear();
		this.post({ type: 'search', id, query });

		return new Promise<SearchResult[]>((resolve) => this.searches.set(id, resolve));
	}

	setMeasuring(active: boolean) {
		this.measuring = active;
		this.post({ type: 'measure', active });
	}

	dispose() {
		this.worker.terminate();
		this.resizeObserver.disconnect();
		this.listeners.abort();

		for (const canvas of this.canvases.values()) canvas.remove();
	}

	private attach(view: View) {
		const canvas = document.createElement('canvas');
		const { signal } = this.listeners;

		canvas.style.cssText =
			'position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none';
		this.container.prepend(canvas);
		this.canvases.set(view, canvas);
		this.sizes.set(view, { width: 0, height: 0 });

		const offscreen = canvas.transferControlToOffscreen();
		this.post({ type: 'init', view, canvas: offscreen, ...this.viewport(view) }, [offscreen]);
		this.resizeObserver.observe(canvas);

		const maxButton = view === '3d' ? 2 : 1;

		const onPointer = (phase: PointerPhase) => (event: PointerEvent) => {
			if (phase === 'down') {
				if (event.button > maxButton) return;
				canvas.setPointerCapture(event.pointerId);
			} else if (
				phase === 'move' &&
				!canvas.hasPointerCapture(event.pointerId) &&
				!(this.measuring && view === '2d')
			) {
				return;
			}

			this.post({
				type: 'pointer',
				view,
				phase,
				id: event.pointerId,
				x: event.offsetX,
				y: event.offsetY,
				button: event.button,
				shift: event.shiftKey
			});
		};

		const onWheel = (event: WheelEvent) => {
			event.preventDefault();
			this.post({
				type: 'wheel',
				view,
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

		if (view === '3d') {
			canvas.addEventListener('dblclick', () => this.fit('3d'), { signal });
			canvas.addEventListener('contextmenu', (event) => event.preventDefault(), { signal });
		} else {
			canvas.addEventListener(
				'dblclick',
				(event) => this.post({ type: 'open', x: event.offsetX, y: event.offsetY }),
				{ signal }
			);
		}
	}

	private viewport(view: View) {
		return { ...this.sizes.get(view)!, dpr: devicePixelRatio };
	}

	private resolveSearch(id: number, results: SearchResult[]) {
		this.searches.get(id)?.(results);
		this.searches.delete(id);
	}

	/** A resolution query matches only the current ratio, so re-arm it after each change. */
	private watchDpr() {
		const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);

		const onChange = () => {
			for (const view of this.canvases.keys()) {
				this.post({ type: 'resize', view, ...this.viewport(view) });
			}

			this.watchDpr();
		};

		query.addEventListener('change', onChange, { once: true, signal: this.listeners.signal });
	}

	private post(message: ToWorker, transfer: Transferable[] = []) {
		this.worker.postMessage(message, transfer);
	}
}
