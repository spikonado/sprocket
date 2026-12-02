import {
	BufferGeometry,
	Color,
	DoubleSide,
	EdgesGeometry,
	Float32BufferAttribute,
	Group,
	Line,
	LineBasicMaterial,
	LineSegments,
	LoadingManager,
	type Material,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	type Object3D,
	Points,
	SRGBColorSpace,
	Texture,
	Uint32BufferAttribute
} from 'three';
import type { ModelFormat } from '$lib/viewer-3d/formats';
import type { OcctModule } from 'occt-import-js';

const DEFAULT_COLOR = 0xb8c2cc;
const EDGE_THRESHOLD_DEG = 24;
const MAX_EDGE_TRIANGLES = 250_000;
const MAX_3MF_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_3MF_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_3MF_INSTANCES = 4_096;
const MAX_3MF_TRIANGLES = 5_000_000;

export type MaterialDefaults = {
	transparent: boolean;
	opacity: number;
	depthWrite: boolean;
};

export type LoadedModel = {
	root: Group;
	zUp: boolean;
	triangles: number;
	parts: { id: number; name: string; color: string; object: Object3D }[];
	edges: LineSegments[];
	materials: MeshStandardMaterial[];
	materialDefaults: Map<MeshStandardMaterial, MaterialDefaults>;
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
			const loader = new GLTFLoader(manager);

			if (sourceUrl) {
				manager.setURLModifier((uri) => resolveGltfResourceUrl(uri, sourceUrl));

				if (isCrossOriginUrl(sourceUrl)) loader.setWithCredentials(true);
			}

			const gltf = await loader.parseAsync(buffer, '');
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
	let hasRenderables = false;

	group.traverse((node) => {
		if (node instanceof Mesh) {
			hasRenderables = true;
			meshes.push(node);
			totalTriangles += triangleCount(node.geometry);
		} else if (node instanceof Line || node instanceof Points) {
			hasRenderables = true;
		}
	});

	if (!hasRenderables) {
		throw new Error('This file does not contain any 3D mesh geometry.');
	}

	const materials: MeshStandardMaterial[] = [];
	const materialDefaults = new Map<MeshStandardMaterial, MaterialDefaults>();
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

		for (const mat of normalized) {
			if (!materialDefaults.has(mat)) {
				materialDefaults.set(mat, {
					transparent: mat.transparent,
					opacity: mat.opacity,
					depthWrite: mat.depthWrite
				});
			}
		}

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

	return { root, zUp, triangles: totalTriangles, parts, edges, materials, materialDefaults };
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

			return next.origin === origin ? `${next.pathname}${next.search}` : next.toString();
		}
	}

	return new URL(uri, parsedSource).toString();
}

function isCrossOriginUrl(url: string): boolean {
	if (!/^https?:\/\//i.test(url)) return false;

	const origin = globalThis.location?.origin;

	if (!origin || origin === 'null') return false;

	return new URL(url, origin).origin !== origin;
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
	triangles: number;
	components: { objectId: string; transform?: Matrix4 }[];
};

/**
 * Worker-compatible 3MF parser using Three's bundled fflate without DOMParser.
 * Supports meshes, basematerials colors, component assemblies, and build transforms.
 */
async function parse3mfInWorker(buffer: ArrayBuffer, fallbackName: string): Promise<Group> {
	const { unzipSync } = await import('three/addons/libs/fflate.module.js');
	let totalDecodedBytes = 0;
	let budgetExceeded = false;

	const entries = unzipSync(new Uint8Array(buffer), {
		filter: (file) => {
			const lower = file.name.toLowerCase();
			const wanted = lower.endsWith('.model') || lower === '_rels/.rels';

			if (!wanted) return false;

			if (
				file.originalSize > MAX_3MF_ENTRY_BYTES ||
				totalDecodedBytes + file.originalSize > MAX_3MF_TOTAL_BYTES
			) {
				budgetExceeded = true;

				return false;
			}

			totalDecodedBytes += file.originalSize;

			return true;
		}
	});

	if (budgetExceeded) {
		throw new Error('This 3MF archive exceeds the maximum uncompressed size limit.');
	}

	const decoder = new TextDecoder();
	const entryMap = new Map<string, Uint8Array>();

	for (const [entryPath, bytes] of Object.entries(entries)) {
		entryMap.set(entryPath.replace(/^\/+/, '').toLowerCase(), bytes);
	}

	const primaryPath = resolve3mfStartPart(entryMap, decoder);

	if (!primaryPath) {
		throw new Error('This 3MF archive does not contain a 3D model file.');
	}

	const primaryBytes = entryMap.get(primaryPath);

	if (!primaryBytes) {
		throw new Error('This 3MF archive does not contain a 3D model file.');
	}

	return parse3mfModelXml(decoder.decode(primaryBytes), fallbackName);
}

function resolve3mfStartPart(
	entries: Map<string, Uint8Array>,
	decoder: TextDecoder
): string | null {
	const relsBytes = entries.get('_rels/.rels');

	if (relsBytes) {
		const relsXml = stripXmlCommentsAndCdata(decoder.decode(relsBytes));
		const relPattern = /<(?:[a-zA-Z_][\w.-]*:)?Relationship\b([^>]*)\/?>/gi;
		let match: RegExpExecArray | null;

		while ((match = relPattern.exec(relsXml)) !== null) {
			const relType = xmlAttr(match[1], 'Type');
			const target = xmlAttr(match[1], 'Target');

			if (relType?.toLowerCase().endsWith('/3dmodel') && target) {
				const normalized = target.replace(/^\/+/, '').toLowerCase();

				if (entries.has(normalized)) return normalized;
			}
		}
	}

	for (const key of entries.keys()) {
		if (key.endsWith('.model')) return key;
	}

	return null;
}

function stripXmlCommentsAndCdata(xml: string): string {
	const parts: string[] = [];
	let cursor = 0;

	while (cursor < xml.length) {
		const marker = xml.indexOf('<!', cursor);

		if (marker < 0) {
			parts.push(xml.slice(cursor));

			break;
		}

		if (xml.startsWith('<!--', marker)) {
			parts.push(xml.slice(cursor, marker));
			const end = xml.indexOf('-->', marker + 4);

			if (end < 0) break;

			cursor = end + 3;
		} else if (xml.startsWith('<![CDATA[', marker)) {
			parts.push(xml.slice(cursor, marker));
			const end = xml.indexOf(']]>', marker + 9);

			if (end < 0) break;

			cursor = end + 3;
		} else {
			parts.push(xml.slice(cursor, marker + 2));
			cursor = marker + 2;
		}
	}

	return parts.join('');
}

function parse3mfModelXml(xml: string, fallbackName: string): Group {
	const cleanXml = stripXmlCommentsAndCdata(xml);
	const palettes = new Map<string, Color[]>();

	const baseMatRe =
		/<(?:[a-zA-Z_][\w.-]*:)?basematerials\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?basematerials>/gi;

	let matMatch: RegExpExecArray | null;

	while ((matMatch = baseMatRe.exec(cleanXml)) !== null) {
		const id = xmlAttr(matMatch[1], 'id');

		if (!id) continue;

		const colors: Color[] = [];
		const baseRe = /<(?:[a-zA-Z_][\w.-]*:)?base\b([^>]*)\/?>/gi;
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

	const objectRe =
		/<(?:[a-zA-Z_][\w.-]*:)?object\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?object>/gi;

	let objMatch: RegExpExecArray | null;

	while ((objMatch = objectRe.exec(cleanXml)) !== null) {
		const attrs = objMatch[1];
		const body = objMatch[2];
		const id = xmlAttr(attrs, 'id');

		if (!id) continue;

		const name = xmlAttr(attrs, 'name');
		const pid = xmlAttr(attrs, 'pid');
		const pindexRaw = xmlAttr(attrs, 'pindex');
		const pindex = pindexRaw !== undefined ? Number.parseInt(pindexRaw, 10) : undefined;
		const components: ThreeMfObject['components'] = [];
		const componentPattern = /<(?:[a-zA-Z_][\w.-]*:)?component\b([^>]*)\/?>/gi;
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
		const triangles = geometry ? triangleCount(geometry) : 0;
		objects.set(id, { id, name, pid, pindex, geometry, triangles, components });
	}

	const group = new Group();

	const buildMatch =
		/<(?:[a-zA-Z_][\w.-]*:)?build\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?build>/i.exec(cleanXml);

	const items: { objectId: string; transform?: Matrix4 }[] = [];

	if (buildMatch) {
		const itemRe = /<(?:[a-zA-Z_][\w.-]*:)?item\b([^>]*)\/?>/gi;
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

	let totalInstances = 0;
	let totalTriangles = 0;

	const instantiate = (
		objectId: string,
		transform: Matrix4 | undefined,
		depth: number
	): Object3D | null => {
		if (depth > 32) return null;

		if (++totalInstances > MAX_3MF_INSTANCES) {
			throw new Error('This 3MF assembly exceeds the maximum instance limit.');
		}

		const def = objects.get(objectId);

		if (!def) return null;

		const node = new Group();
		node.name = def.name || fallbackName;

		if (transform) {
			node.matrixAutoUpdate = false;
			node.matrix.copy(transform);
			node.matrixWorldNeedsUpdate = true;
		}

		if (def.geometry) {
			totalTriangles += def.triangles;

			if (totalTriangles > MAX_3MF_TRIANGLES) {
				throw new Error('This 3MF model exceeds the maximum triangle budget.');
			}

			const palette = def.pid ? palettes.get(def.pid) : undefined;

			const color =
				palette && def.pindex !== undefined && palette[def.pindex]
					? palette[def.pindex]
					: DEFAULT_COLOR;

			const mesh = new Mesh(def.geometry, createStandardMaterial(color));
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
	const vertexRe = /<(?:[a-zA-Z_][\w.-]*:)?vertex\b([^>]*)\/?>/gi;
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
	const triRe = /<(?:[a-zA-Z_][\w.-]*:)?triangle\b([^>]*)\/?>/gi;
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
