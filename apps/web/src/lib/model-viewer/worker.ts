import { Box3, Color, GridHelper, Vector3 } from 'three';
import { loadModel, type LoadedModel } from '$lib/model-viewer/loaders';
import type { FromModelWorker, ShadingMode, ToModelWorker } from '$lib/model-viewer/protocol';
import type { ModelFormat } from '$lib/viewer-3d/formats';
import { disposeObject, Viewport3d } from '$lib/viewer-3d/viewport';

let viewport: Viewport3d | null = null;
let model: LoadedModel | null = null;
let grid: GridHelper | null = null;
let gridVisible = false;
let shading: ShadingMode = 'shaded-edges';
let activeLoad = 0;
let chunks: Uint8Array[] = [];

self.addEventListener('message', ({ data }: MessageEvent<ToModelWorker>) => {
	try {
		handle(data);
	} catch (error) {
		post({ type: 'error', message: errorMessage(error) });
	}
});

function handle(message: ToModelWorker) {
	switch (message.type) {
		case 'init': {
			viewport = new Viewport3d(message.canvas, message, {
				onCameraChange: (quaternion) => post({ type: 'camera', quaternion })
			});
			viewport.setReducedMotion(message.reducedMotion);

			return;
		}

		case 'start': {
			if (message.load > activeLoad) {
				activeLoad = message.load;
				chunks = [];
			}

			return;
		}

		case 'cancel': {
			if (message.load >= activeLoad) {
				activeLoad = message.load;
				chunks = [];
			}

			return;
		}

		case 'chunk': {
			if (message.load > activeLoad) {
				activeLoad = message.load;
				chunks = [];
			}

			if (message.load === activeLoad) chunks.push(message.bytes);

			return;
		}

		case 'end': {
			if (message.load !== activeLoad) return;
			const buffer = concat(chunks.splice(0));
			void loadIntoScene(buffer, message.format, message.name, message.load, message.sourceUrl);

			return;
		}

		case 'resize':
			viewport?.resize(message);

			return;
		case 'pointer':
			viewport?.pointer(message);

			return;
		case 'wheel':
			viewport?.wheel(message);

			return;
		case 'fit':
			viewport?.fit(true);

			return;
		case 'setView':
			viewport?.setView(message.preset, true);

			return;
		case 'setProjection':
			viewport?.setProjection(message.projection);

			return;
		case 'setShading':
			shading = message.shading;
			applyShading();
			viewport?.requestFrame();

			return;
		case 'setGrid':
			gridVisible = message.visible;

			if (grid) grid.visible = gridVisible;
			viewport?.requestFrame();

			return;
		case 'setPartVisible': {
			const part = model?.parts.find((item) => item.id === message.id);

			if (part) {
				part.object.visible = message.visible;
				viewport?.requestFrame();
			}

			return;
		}

		case 'setReducedMotion':
			viewport?.setReducedMotion(message.reduced);

			return;
		case 'snapshot':
			void captureSnapshot(message.id);

			return;
	}
}

async function loadIntoScene(
	buffer: ArrayBuffer,
	format: ModelFormat,
	name: string,
	loadId: number,
	sourceUrl?: string
) {
	try {
		const next = await loadModel(buffer, format, name, sourceUrl);

		if (loadId !== activeLoad) {
			disposeObject(next.root);

			return;
		}

		if (!viewport) {
			disposeObject(next.root);
			post({ type: 'error', load: loadId, message: 'This browser can’t draw 3D models.' });

			return;
		}

		const isReload = model !== null;

		if (model) {
			viewport.scene.remove(model.root);
			disposeObject(model.root);
		}

		if (grid) {
			viewport.scene.remove(grid);
			disposeObject(grid);
			grid = null;
		}

		model = next;
		viewport.scene.add(next.root);
		applyShading();

		const box = new Box3().setFromObject(next.root);
		const size = box.getSize(new Vector3());
		viewport.setBounds(box);

		grid = buildGrid(box);
		grid.visible = gridVisible;
		viewport.scene.add(grid);

		if (!isReload) viewport.fit(false);
		else viewport.requestFrame();

		// Report CAD dimensions in intuitive [X, Y, Z] order for Z-up models.
		const dimensions: [number, number, number] = next.zUp
			? [size.x, size.z, size.y]
			: [size.x, size.y, size.z];

		post({
			type: 'loaded',
			load: loadId,
			stats: {
				format,
				size: dimensions,
				triangles: next.triangles,
				zUp: next.zUp,
				parts: next.parts.map(({ id, name: partName, color, object }) => ({
					id,
					name: partName,
					color,
					visible: object.visible
				}))
			}
		});
	} catch (error) {
		if (loadId !== activeLoad) return;
		post({ type: 'error', load: loadId, message: errorMessage(error) });
	}
}

function applyShading() {
	if (!model) return;

	const showEdges = shading === 'shaded-edges' || shading === 'xray';
	const isWireframe = shading === 'wireframe';
	const isXray = shading === 'xray';

	for (const material of model.materials) {
		const defaults = model.materialDefaults.get(material);
		const baseTransparent = defaults?.transparent ?? false;
		const baseOpacity = defaults?.opacity ?? 1;
		const baseDepthWrite = defaults?.depthWrite ?? true;

		material.wireframe = isWireframe;
		material.transparent = isXray || baseTransparent;
		material.opacity = isXray ? Math.min(baseOpacity, 0.28) : baseOpacity;
		material.depthWrite = isXray ? false : baseDepthWrite;
		material.needsUpdate = true;
	}

	for (const edge of model.edges) {
		edge.visible = showEdges;
		const mat = edge.material;

		if (!Array.isArray(mat) && 'opacity' in mat) {
			mat.opacity = isXray ? 0.52 : 0.42;
		}
	}
}

function buildGrid(box: Box3) {
	const size = box.getSize(new Vector3());
	const center = box.getCenter(new Vector3());
	const span = Math.max(size.x, size.z, 1) * 2.2;
	const step = niceGridStep(span / 12);
	const divisions = Math.max(4, Math.min(40, Math.ceil(span / step / 2) * 2));
	const totalSize = divisions * step;
	const helper = new GridHelper(totalSize, divisions, new Color(0x6b7280), new Color(0x9ca3af));
	const materials = Array.isArray(helper.material) ? helper.material : [helper.material];

	for (const mat of materials) {
		mat.transparent = true;
		mat.opacity = 0.25;
	}

	helper.position.set(center.x, box.min.y, center.z);

	return helper;
}

function niceGridStep(raw: number) {
	const exponent = Math.floor(Math.log10(Math.max(raw, 1e-6)));
	const base = Math.pow(10, exponent);
	const scaled = raw / base;

	if (scaled <= 1.5) return base;

	if (scaled <= 3.5) return base * 2;

	if (scaled <= 7.5) return base * 5;

	return base * 10;
}

async function captureSnapshot(id: number) {
	const blob = viewport ? await viewport.captureSnapshot() : null;
	post({ type: 'snapshot', id, blob });
}

function concat(list: Uint8Array[]) {
	const bytes = new Uint8Array(list.reduce((total, chunk) => total + chunk.length, 0));
	let offset = 0;

	for (const chunk of list) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}

	return bytes.buffer;
}

function errorMessage(cause: unknown) {
	return cause instanceof Error ? cause.message : String(cause);
}

function post(message: FromModelWorker) {
	self.postMessage(message);
}
