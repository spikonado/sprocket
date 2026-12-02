import {
	BufferGeometry,
	Color,
	DoubleSide,
	EdgesGeometry,
	Float32BufferAttribute,
	Group,
	LineBasicMaterial,
	LineSegments,
	type Material,
	Mesh,
	MeshStandardMaterial,
	type Object3D,
	SRGBColorSpace,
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
	fallbackName: string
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
			const { ThreeMFLoader } = await import('three/addons/loaders/3MFLoader.js');
			const group = new ThreeMFLoader().parse(buffer);

			return { group, zUp: true };
		}

		case 'glb':
		case 'gltf': {
			const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
			const gltf = await new GLTFLoader().parseAsync(buffer, '');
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
	name: string
): Promise<LoadedModel> {
	const { group, zUp } = await parseToGroup(buffer, format, name);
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
		mat.dispose();

		return replacement;
	});
}
