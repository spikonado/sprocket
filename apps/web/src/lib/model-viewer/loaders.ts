import {
	BufferGeometry,
	Color,
	DoubleSide,
	EdgesGeometry,
	Float32BufferAttribute,
	Group,
	LineBasicMaterial,
	LineSegments,
	LoadingManager,
	type Material,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	type Object3D,
	SRGBColorSpace,
	Texture,
	Uint32BufferAttribute
} from 'three';
import type { ModelFormat } from '$lib/viewer-3d/formats';
import type { OcctModule } from 'occt-import-js';

const DEFAULT_COLOR = 0xb8c2cc;
const EDGE_THRESHOLD_DEG = 24;
const MAX_EDGE_TRIANGLES = 250_000;

export type LoadedModel = {
	root: Group;
	zUp: boolean;
	triangles: number;
	parts: { id: number; name: string; color: string; object: Object3D }[];
	edges: LineSegments[];
	materials: MeshStandardMaterial[];
};

let occtPromise: Promise<OcctModule> | null = null;

function loadOcct(): Promise<OcctModule> {
	if (!occtPromise) {
		occtPromise = Promise.all([
			import('occt-import-js'),
			import('occt-import-js/dist/occt-import-js.wasm?url')
		]).then(([mod, wasm]) => mod.default({ locateFile: () => wasm.default }));
	}

	return occtPromise;
}

function createStandardMaterial(color: Color | number = DEFAULT_COLOR, vertexColors = false) {
	return new MeshStandardMaterial({
		color: vertexColors ? 0xffffff : color,
		vertexColors,
		roughness: 0.45,
		metalness: 0.08,
		side: DoubleSide,
		polygonOffset: true,
		polygonOffsetFactor: 1,
		polygonOffsetUnits: 1
	});
}

function colorFromRgb([r, g, b]: [number, number, number]) {
	const scale = r > 1 || g > 1 || b > 1 ? 1 / 255 : 1;

	return new Color().setRGB(r * scale, g * scale, b * scale, SRGBColorSpace);
}

async function parseOcct(
	buffer: ArrayBuffer,
	format: 'step' | 'iges' | 'brep',
	fallbackName: string
): Promise<Group> {
	const occt = await loadOcct();
	const bytes = new Uint8Array(buffer);

	const params = {
		linearUnit: 'millimeter',
		linearDeflectionType: 'bounding_box_ratio',
		linearDeflection: 0.0015,
		angularDeflection: 0.35
	};

	const result =
		format === 'step'
			? occt.ReadStepFile(bytes, params)
			: format === 'iges'
				? occt.ReadIgesFile(bytes, params)
				: occt.ReadBrepFile(bytes, null);

	if (!result.success || result.meshes.length === 0) {
		throw new Error(`Could not read ${format.toUpperCase()} geometry from this file.`);
	}

	const group = new Group();

	result.meshes.forEach((entry, index) => {
		const geometry = new BufferGeometry();
		geometry.setAttribute(
			'position',
			new Float32BufferAttribute(entry.attributes.position.array, 3)
		);

		if (entry.attributes.normal?.array?.length) {
			geometry.setAttribute('normal', new Float32BufferAttribute(entry.attributes.normal.array, 3));
		}

		geometry.setIndex(new Uint32BufferAttribute(entry.index.array, 1));

		if (!entry.attributes.normal?.array?.length) {
			geometry.computeVertexNormals();
		}

		const baseColor = entry.color ? colorFromRgb(entry.color) : new Color(DEFAULT_COLOR);
		const coloredFaces = entry.brep_faces?.filter((face) => face.color) ?? [];

		let material: Material | Material[];

		if (coloredFaces.length > 0 && entry.brep_faces) {
			const materials: MeshStandardMaterial[] = [createStandardMaterial(baseColor)];
			const indexByHex = new Map<string, number>();

			for (const face of entry.brep_faces) {
				const count = (face.last - face.first + 1) * 3;

				if (count <= 0) continue;

				let matIndex = 0;

				if (face.color) {
					const color = colorFromRgb(face.color);
					const key = color.getHexString();
					const existing = indexByHex.get(key);

					if (existing !== undefined) {
						matIndex = existing;
					} else {
						matIndex = materials.length;
						materials.push(createStandardMaterial(color));
						indexByHex.set(key, matIndex);
					}
				}

				geometry.addGroup(face.first * 3, count, matIndex);
			}

			material = materials;
		} else {
			material = createStandardMaterial(baseColor);
		}

		const mesh = new Mesh(geometry, material);
		mesh.name = entry.name?.trim() || `${fallbackName} ${index + 1}`;
		group.add(mesh);
	});

	return group;
}

async function parseToGroup(
	buffer: ArrayBuffer,
	format: ModelFormat,
	fallbackName: string,
	sourceUrl?: string
): Promise<{ group: Group; zUp: boolean }> {
	switch (format) {
		case 'step':
		case 'iges':
		case 'brep':
			return { group: await parseOcct(buffer, format, fallbackName), zUp: true };

		case 'stl': {
			const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
			const geometry = new STLLoader().parse(buffer);

			if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();

			const mesh = new Mesh(geometry, createStandardMaterial(DEFAULT_COLOR));
			mesh.name = fallbackName;
			const group = new Group();
			group.add(mesh);

			return { group, zUp: true };
		}

		case 'obj': {
			const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
			const text = new TextDecoder().decode(buffer);
			const group = new OBJLoader().parse(text);

			return { group, zUp: false };
		}

		case '3mf': {
			const group = await parse3mfInWorker(buffer, fallbackName);

			return { group, zUp: true };
		}

		case 'glb':
		case 'gltf': {
			const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
			const manager = new LoadingManager();

			if (sourceUrl) {
				manager.setURLModifier((uri) => resolveGltfResourceUrl(uri, sourceUrl));
			}

			const gltf = await new GLTFLoader(manager).parseAsync(buffer, '');
			const group = new Group();
			group.add(gltf.scene);

			return { group, zUp: false };
		}

		case 'ply': {
			const { PLYLoader } = await import('three/addons/loaders/PLYLoader.js');
			const geometry = new PLYLoader().parse(buffer);

			if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();

			const hasColor = geometry.hasAttribute('color');
			const mesh = new Mesh(geometry, createStandardMaterial(DEFAULT_COLOR, hasColor));
			mesh.name = fallbackName;
			const group = new Group();
			group.add(mesh);

			return { group, zUp: false };
		}
	}
}

function triangleCount(geometry: BufferGeometry) {
	if (geometry.index) return Math.floor(geometry.index.count / 3);

	const position = geometry.getAttribute('position');

	return position ? Math.floor(position.count / 3) : 0;
}

function materialHex(material: Material | Material[]) {
	const first = Array.isArray(material) ? material[0] : material;

	if (first && 'color' in first && first.color instanceof Color) {
		return `#${first.color.getHexString()}`;
	}

	return '#b8c2cc';
}

/** Parses any supported 3D model format into a normalized Three.js scene graph with crease edges. */
export async function loadModel(
	buffer: ArrayBuffer,
	format: ModelFormat,
	name: string,
	sourceUrl?: string
): Promise<LoadedModel> {
	const { group, zUp } = await parseToGroup(buffer, format, name, sourceUrl);
	const root = new Group();

	if (zUp) group.rotation.x = -Math.PI / 2;
	root.add(group);

	const meshes: Mesh[] = [];
	let totalTriangles = 0;

	group.traverse((node) => {
		if (!(node instanceof Mesh)) return;

		meshes.push(node);
		totalTriangles += triangleCount(node.geometry);
	});

	if (meshes.length === 0) {
		throw new Error('This file does not contain any 3D mesh geometry.');
	}

	const materials: MeshStandardMaterial[] = [];
	const edges: LineSegments[] = [];
	const parts: LoadedModel['parts'] = [];
	const buildEdges = totalTriangles <= MAX_EDGE_TRIANGLES;

	const edgeMaterial = new LineBasicMaterial({
		color: 0x1b222c,
		transparent: true,
		opacity: 0.42
	});

	meshes.forEach((mesh, index) => {
		const normalized = normalizeMaterials(mesh.material);
		mesh.material = normalized.length === 1 ? normalized[0] : normalized;
		materials.push(...normalized);

		if (buildEdges) {
			const edgeGeometry = new EdgesGeometry(mesh.geometry, EDGE_THRESHOLD_DEG);
			const lines = new LineSegments(edgeGeometry, edgeMaterial);
			lines.raycast = () => {};

			mesh.add(lines);
			edges.push(lines);
		}

		parts.push({
			id: index,
			name: mesh.name?.trim() || `Part ${index + 1}`,
			color: materialHex(mesh.material),
			object: mesh
		});
	});

	return { root, zUp, triangles: totalTriangles, parts, edges, materials };
}

function normalizeMaterials(raw: Material | Material[]): MeshStandardMaterial[] {
	const list = Array.isArray(raw) ? raw : [raw];

	return list.map((mat) => {
		if (mat instanceof MeshStandardMaterial) {
			mat.polygonOffset = true;
			mat.polygonOffsetFactor = 1;
			mat.polygonOffsetUnits = 1;

			return mat;
		}

		const color =
			'color' in mat && mat.color instanceof Color ? mat.color.clone() : new Color(DEFAULT_COLOR);

		const vertexColors = 'vertexColors' in mat && Boolean(mat.vertexColors);
		const replacement = createStandardMaterial(color, vertexColors);
		copyMaterialMapsAndProps(mat, replacement);
		mat.dispose();

		return replacement;
	});
}

function copyMaterialMapsAndProps(source: Material, target: MeshStandardMaterial) {
	target.transparent = source.transparent;
	target.opacity = source.opacity;
	target.alphaTest = source.alphaTest;
	target.side = source.side;

	if ('map' in source && source.map instanceof Texture) target.map = source.map;

	if ('alphaMap' in source && source.alphaMap instanceof Texture) target.alphaMap = source.alphaMap;

	if ('aoMap' in source && source.aoMap instanceof Texture) target.aoMap = source.aoMap;

	if ('emissiveMap' in source && source.emissiveMap instanceof Texture) {
		target.emissiveMap = source.emissiveMap;
	}

	if ('bumpMap' in source && source.bumpMap instanceof Texture) target.bumpMap = source.bumpMap;

	if ('normalMap' in source && source.normalMap instanceof Texture) {
		target.normalMap = source.normalMap;
	}
}

function resolveGltfResourceUrl(uri: string, sourceUrl: string): string {
	if (/^(?:data:|blob:|https?:|\/\/)/i.test(uri)) return uri;

	const origin = globalThis.location?.origin ?? 'http://localhost';
	const parsedSource = new URL(sourceUrl, origin);

	if (parsedSource.pathname.endsWith('/api/workspace/model')) {
		const modelPath = parsedSource.searchParams.get('path');

		if (modelPath) {
			const normalizedModel = modelPath.replaceAll('\\', '/');
			const lastSlash = normalizedModel.lastIndexOf('/');
			const baseDir = lastSlash >= 0 ? normalizedModel.slice(0, lastSlash + 1) : '';
			const joined = normalizeRelativePath(baseDir + decodeURIComponent(uri));
			const next = new URL(parsedSource.toString());
			next.searchParams.set('path', joined);
			next.searchParams.delete('v');

			return next.origin === origin ? `${next.pathname}${next.search}` : next.toString();
		}
	}

	return new URL(uri, parsedSource).toString();
}

function normalizeRelativePath(path: string): string {
	const leadingSlash = path.startsWith('/');
	const parts: string[] = [];

	for (const segment of path.split('/')) {
		if (!segment || segment === '.') continue;

		if (segment === '..') {
			if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
			else if (!leadingSlash) parts.push('..');
		} else {
			parts.push(segment);
		}
	}

	return (leadingSlash ? '/' : '') + parts.join('/');
}

type ThreeMfObject = {
	id: string;
	name?: string;
	pid?: string;
	pindex?: number;
	geometry?: BufferGeometry;
	components: { objectId: string; transform?: Matrix4 }[];
};

/**
 * Worker-compatible 3MF parser using Three's bundled fflate without DOMParser.
 * Supports meshes, basematerials colors, component assemblies, and build transforms.
 */
async function parse3mfInWorker(buffer: ArrayBuffer, fallbackName: string): Promise<Group> {
	const { unzipSync } = await import('three/addons/libs/fflate.module.js');
	const entries = unzipSync(new Uint8Array(buffer));
	const decoder = new TextDecoder();

	const modelEntries = Object.entries(entries).filter(([entryPath]) =>
		entryPath.toLowerCase().endsWith('.model')
	);

	if (modelEntries.length === 0) {
		throw new Error('This 3MF archive does not contain a 3D model file.');
	}

	const root = new Group();

	for (const [, bytes] of modelEntries) {
		const xml = decoder.decode(bytes);
		const parsed = parse3mfModelXml(xml, fallbackName);
		root.add(parsed);
	}

	return root;
}

function parse3mfModelXml(xml: string, fallbackName: string): Group {
	const palettes = new Map<string, Color[]>();
	const baseMatRe = /<basematerials\b([^>]*)>([\s\S]*?)<\/basematerials>/gi;
	let matMatch: RegExpExecArray | null;

	while ((matMatch = baseMatRe.exec(xml)) !== null) {
		const id = xmlAttr(matMatch[1], 'id');

		if (!id) continue;

		const colors: Color[] = [];
		const baseRe = /<base\b([^>]*)\/?>/gi;
		let baseMatch: RegExpExecArray | null;

		while ((baseMatch = baseRe.exec(matMatch[2])) !== null) {
			const hex = xmlAttr(baseMatch[1], 'displaycolor');
			const color = new Color(DEFAULT_COLOR);

			if (hex && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) {
				color.setStyle(hex.slice(0, 7), SRGBColorSpace);
			}

			colors.push(color);
		}

		palettes.set(id, colors);
	}

	const objects = new Map<string, ThreeMfObject>();
	const objectRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
	let objMatch: RegExpExecArray | null;

	while ((objMatch = objectRe.exec(xml)) !== null) {
		const attrs = objMatch[1];
		const body = objMatch[2];
		const id = xmlAttr(attrs, 'id');

		if (!id) continue;

		const name = xmlAttr(attrs, 'name');
		const pid = xmlAttr(attrs, 'pid');
		const pindexRaw = xmlAttr(attrs, 'pindex');
		const pindex = pindexRaw !== undefined ? Number.parseInt(pindexRaw, 10) : undefined;
		const components: ThreeMfObject['components'] = [];
		const componentPattern = /<component\b([^>]*)\/?>/gi;
		let compMatch: RegExpExecArray | null;

		while ((compMatch = componentPattern.exec(body)) !== null) {
			const objectId = xmlAttr(compMatch[1], 'objectid');

			if (!objectId) continue;

			const transformAttr = xmlAttr(compMatch[1], 'transform');
			components.push({
				objectId,
				transform: transformAttr ? parse3mfTransform(transformAttr) : undefined
			});
		}

		const geometry = parse3mfMeshGeometry(body);
		objects.set(id, { id, name, pid, pindex, geometry, components });
	}

	const group = new Group();
	const buildMatch = /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(xml);
	const items: { objectId: string; transform?: Matrix4 }[] = [];

	if (buildMatch) {
		const itemRe = /<item\b([^>]*)\/?>/gi;
		let itemMatch: RegExpExecArray | null;

		while ((itemMatch = itemRe.exec(buildMatch[1])) !== null) {
			const objectId = xmlAttr(itemMatch[1], 'objectid');

			if (!objectId) continue;

			const transformAttr = xmlAttr(itemMatch[1], 'transform');
			items.push({
				objectId,
				transform: transformAttr ? parse3mfTransform(transformAttr) : undefined
			});
		}
	}

	const instantiate = (
		objectId: string,
		transform: Matrix4 | undefined,
		depth: number
	): Object3D | null => {
		if (depth > 32) return null;

		const def = objects.get(objectId);

		if (!def) return null;

		const node = new Group();
		node.name = def.name || fallbackName;

		if (transform) node.applyMatrix4(transform);

		if (def.geometry) {
			const palette = def.pid ? palettes.get(def.pid) : undefined;

			const color =
				palette && def.pindex !== undefined && palette[def.pindex]
					? palette[def.pindex]
					: DEFAULT_COLOR;

			const mesh = new Mesh(def.geometry.clone(), createStandardMaterial(color));
			mesh.name = def.name || fallbackName;
			node.add(mesh);
		}

		for (const comp of def.components) {
			const child = instantiate(comp.objectId, comp.transform, depth + 1);

			if (child) node.add(child);
		}

		return node;
	};

	if (items.length > 0) {
		for (const item of items) {
			const node = instantiate(item.objectId, item.transform, 0);

			if (node) group.add(node);
		}
	} else {
		for (const id of objects.keys()) {
			const node = instantiate(id, undefined, 0);

			if (node) group.add(node);
		}
	}

	return group;
}

function parse3mfMeshGeometry(objectBody: string): BufferGeometry | undefined {
	const vertices: number[] = [];
	const vertexRe = /<vertex\b([^>]*)\/?>/gi;
	let vMatch: RegExpExecArray | null;

	while ((vMatch = vertexRe.exec(objectBody)) !== null) {
		const x = Number.parseFloat(xmlAttr(vMatch[1], 'x') ?? '');
		const y = Number.parseFloat(xmlAttr(vMatch[1], 'y') ?? '');
		const z = Number.parseFloat(xmlAttr(vMatch[1], 'z') ?? '');

		if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
			vertices.push(x, y, z);
		}
	}

	if (vertices.length === 0) return undefined;

	const indices: number[] = [];
	const triRe = /<triangle\b([^>]*)\/?>/gi;
	let tMatch: RegExpExecArray | null;

	while ((tMatch = triRe.exec(objectBody)) !== null) {
		const v1 = Number.parseInt(xmlAttr(tMatch[1], 'v1') ?? '', 10);
		const v2 = Number.parseInt(xmlAttr(tMatch[1], 'v2') ?? '', 10);
		const v3 = Number.parseInt(xmlAttr(tMatch[1], 'v3') ?? '', 10);

		if (Number.isInteger(v1) && Number.isInteger(v2) && Number.isInteger(v3)) {
			indices.push(v1, v2, v3);
		}
	}

	if (indices.length === 0) return undefined;

	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
	geometry.setIndex(new Uint32BufferAttribute(indices, 1));
	geometry.computeVertexNormals();

	return geometry;
}

function parse3mfTransform(raw: string): Matrix4 | undefined {
	const values = raw
		.trim()
		.split(/\s+/)
		.map((part) => Number.parseFloat(part));

	if (values.length !== 12 || values.some((value) => !Number.isFinite(value))) return undefined;

	// 3MF specifies a 4x3 row-vector affine matrix [m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32].
	const matrix = new Matrix4();
	matrix.set(
		values[0],
		values[3],
		values[6],
		values[9],
		values[1],
		values[4],
		values[7],
		values[10],
		values[2],
		values[5],
		values[8],
		values[11],
		0,
		0,
		0,
		1
	);

	return matrix;
}

function xmlAttr(attrs: string, name: string): string | undefined {
	const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs);

	return match ? (match[1] ?? match[2]) : undefined;
}
