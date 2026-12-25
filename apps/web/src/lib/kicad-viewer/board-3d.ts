import {
	AlwaysStencilFunc,
	BufferGeometry,
	Box3,
	Color,
	DoubleSide,
	EqualStencilFunc,
	Float32BufferAttribute,
	GLSL3,
	Group,
	InstancedBufferGeometry,
	InstancedInterleavedBuffer,
	InterleavedBuffer,
	InterleavedBufferAttribute,
	KeepStencilOp,
	Mesh,
	MeshStandardMaterial,
	type Object3D,
	ReplaceStencilOp,
	ShaderMaterial,
	Sphere,
	SRGBColorSpace,
	Vector2,
	Vector3
} from 'three';
import * as Three from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type {
	FromWorker,
	PointerInput,
	ViewportSize,
	WheelInput
} from '$lib/kicad-viewer/protocol';
import {
	CIRCLE_BYTES,
	SEGMENT_BYTES,
	VERTEX_BYTES,
	type ColorRgba,
	type BoardScene,
	type BoardLayer
} from '$lib/kicad-viewer/scene';
import {
	disposeObject,
	type Projection,
	type ViewPreset,
	Viewport3d
} from '$lib/viewer-3d/viewport';

/** Heights above the outer copper, from KiCad's `STEP_PCB_MODEL::getLayerZPlacement`. */
const MASK_ABOVE_COPPER = 0.015;
const SILK_ABOVE_COPPER = 0.04;

const FOV = 35;
const VIEW_DIRECTION = new Vector3(0, 1, 0.8).normalize();
const WALL_SEGMENTS = 12;

/** Stencil bits for drills, mask openings and the board outline. */
const HOLE_BIT = 1;
const OPENING_BIT = 2;
const BOARD_BIT = 4;

type Role =
	| { kind: 'paint'; color: ColorRgba; clip: number }
	| { kind: 'mark'; bit: number }
	| { kind: 'glass'; color: ColorRgba; clip: number };

const SHARED_VERTEX = `
uniform float u_height;
uniform float u_pxPerDistance;

vec4 place(vec2 board) {
	return projectionMatrix * viewMatrix * vec4(board.x, u_height, board.y, 1.0);
}

float devicePx(vec2 board) {
	return length((viewMatrix * vec4(board.x, u_height, board.y, 1.0)).xyz) * u_pxPerDistance;
}
`;

const SHARED_FRAGMENT = `
uniform vec3 u_color;
uniform float u_opacity;
out vec4 outColor;

void cover(float distance) {
	float coverage = clamp(0.5 - distance / max(fwidth(distance), 1e-6), 0.0, 1.0);
	if (coverage <= 0.0) discard;
	outColor = vec4(u_color, u_opacity * coverage);
}
`;

/** The 2D viewer's segment and circle records, drawn flat at `u_height`. */
const SHADERS = {
	segments: {
		vertex: `${SHARED_VERTEX}
in vec4 a_line;
in float a_width;
out vec2 v_local;
out float v_length;
out float v_radius;

void main() {
	vec2 delta = a_line.zw - a_line.xy;
	float len = length(delta);
	vec2 along = len > 0.0 ? delta / len : vec2(1.0, 0.0);
	vec2 across = vec2(-along.y, along.x);
	float px = devicePx((a_line.xy + a_line.zw) * 0.5);
	float radius = max(a_width * 0.5, 0.5 * px);
	float reach = radius + px;
	v_local = vec2(mix(-reach, len + reach, position.x), mix(-reach, reach, position.y));
	v_length = len;
	v_radius = radius;
	gl_Position = place(a_line.xy + along * v_local.x + across * v_local.y);
}`,
		fragment: `${SHARED_FRAGMENT}
in vec2 v_local;
in float v_length;
in float v_radius;

void main() {
	cover(length(vec2(v_local.x - clamp(v_local.x, 0.0, v_length), v_local.y)) - v_radius);
}`
	},
	circles: {
		vertex: `${SHARED_VERTEX}
in vec4 a_circle;
out vec2 v_local;
out float v_radius;
out float v_half;

void main() {
	float px = devicePx(a_circle.xy);
	v_half = a_circle.w > 0.0 ? max(a_circle.w * 0.5, 0.5 * px) : 0.0;
	v_radius = a_circle.w > 0.0 ? a_circle.z : max(a_circle.z, 0.5 * px);
	float reach = v_radius + v_half + px;
	v_local = (position.xy * 2.0 - 1.0) * reach;
	gl_Position = place(a_circle.xy + v_local);
}`,
		fragment: `${SHARED_FRAGMENT}
in vec2 v_local;
in float v_radius;
in float v_half;

void main() {
	float d = length(v_local) - v_radius;
	cover(v_half > 0.0 ? abs(d) - v_half : d);
}`
	},
	triangles: {
		vertex: `${SHARED_VERTEX}
void main() {
	gl_Position = place(position.xy);
}`,
		fragment: `
uniform vec3 u_color;
uniform float u_opacity;
out vec4 outColor;

void main() {
	outColor = vec4(u_color, u_opacity);
}`
	}
};

/** Hole walls: a stadium around each segment, or a cylinder around each circle. */
const WALL_VERTEX = `
in vec2 a_start;
in vec2 a_end;
in float a_size;
uniform float u_radiusPerSize;
uniform float u_bottom;
uniform float u_top;
out vec3 v_normal;
out vec3 v_toCamera;

void main() {
	vec2 delta = a_end - a_start;
	float len = length(delta);
	vec2 along = len > 0.0 ? delta / len : vec2(1.0, 0.0);
	vec2 outward = cos(position.x) * along + sin(position.x) * vec2(-along.y, along.x);
	vec2 board = (position.y > 0.5 ? a_end : a_start) + outward * a_size * u_radiusPerSize;
	vec3 world = vec3(board.x, mix(u_bottom, u_top, position.z), board.y);
	v_normal = vec3(outward.x, 0.0, outward.y);
	v_toCamera = cameraPosition - world;
	gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const WALL_FRAGMENT = `
uniform vec3 u_color;
in vec3 v_normal;
in vec3 v_toCamera;
out vec4 outColor;

void main() {
	float facing = abs(dot(normalize(v_normal), normalize(v_toCamera)));
	outColor = vec4(u_color * (0.35 + 0.65 * facing), 1.0);
}`;

const QUAD = (() => {
	const geometry = new BufferGeometry();
	geometry.setAttribute(
		'position',
		new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0], 3)
	);
	geometry.setIndex([0, 1, 2, 2, 1, 3]);

	return geometry;
})();

const WALL = (() => {
	const ring: number[] = [];

	for (const end of [1, 0]) {
		for (let step = 0; step <= WALL_SEGMENTS; step++) {
			ring.push(Math.PI * (step / WALL_SEGMENTS + (end ? -0.5 : 0.5)), end);
		}
	}

	const count = ring.length / 2;
	const positions: number[] = [];
	const index: number[] = [];

	for (const level of [0, 1]) {
		for (let point = 0; point < count; point++) {
			positions.push(ring[point * 2], ring[point * 2 + 1], level);
		}
	}

	for (let point = 0; point < count; point++) {
		const next = (point + 1) % count;
		index.push(point, next, point + count, point + count, next, next + count);
	}

	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setIndex(index);

	return geometry;
})();

type Uniforms = { u_pxPerDistance: { value: number } };

/**
 * Stencil masks avoid triangulating thousands of drill holes and solder mask openings
 * into the board outline.
 */
export class Board3d {
	private readonly viewport: Viewport3d;
	private readonly uniforms: Uniforms = { u_pxPerDistance: { value: 0 } };
	private board: { group: Group; front: Group; back: Group; body: number } | null = null;
	private models: Object3D | null = null;
	private modelsLoad = 0;
	private componentsVisible = true;
	private boardBounds: Box3 | null = null;
	private flipped = false;

	constructor(
		canvas: OffscreenCanvas,
		viewport: ViewportSize,
		private readonly post: (message: FromWorker) => void
	) {
		this.viewport = new Viewport3d(canvas, viewport, {
			stencil: true,
			defaultDirection: VIEW_DIRECTION,
			onCameraChange: (quaternion) => this.post({ type: 'camera', quaternion }),
			onBeforeRender: (camera) => {
				if (!this.board) return;
				// One side's layers show at a time, which lets both sides share the stencil bits.
				const { front, back, body } = this.board;
				const height = camera.position.y;
				front.visible = height > body;
				back.visible = height < 0;

				const { height: vh, dpr } = this.viewport.viewportSize;
				this.uniforms.u_pxPerDistance.value =
					(2 * Math.tan((FOV * Math.PI) / 360)) / Math.max(vh * dpr, 1);
			}
		});
		this.viewport.setShown(false);
	}

	setShown(shown: boolean) {
		this.viewport.setShown(shown);
	}

	setScene(scene: BoardScene) {
		if (this.board) {
			this.viewport.scene.remove(this.board.group);
			disposeObject(this.board.group);
		}

		this.board = buildBoard(scene, this.uniforms);
		this.viewport.scene.add(this.board.group);

		const [minX, minY, maxX, maxY] = scene.meta.bounds;
		this.boardBounds = new Box3(
			new Vector3(minX, 0, minY),
			new Vector3(maxX, this.board.body, maxY)
		);
		this.updateBounds();

		this.viewport.requestFrame();
	}

	/** Shows KiCad's GLB of the component models, or none for an empty buffer. */
	async setModels(glb: ArrayBuffer) {
		const load = ++this.modelsLoad;

		try {
			const next = glb.byteLength > 0 ? (await new GLTFLoader().parseAsync(glb, '')).scene : null;

			if (load !== this.modelsLoad) {
				if (next) disposeObject(next);

				return;
			}

			if (this.models) {
				this.viewport.scene.remove(this.models);
				disposeObject(this.models);
			}

			this.models = next;

			if (next) {
				// KiCad exports meters in glTF's frame, which is this view's frame in mm.
				next.scale.setScalar(1000);
				next.visible = this.componentsVisible;
				this.viewport.scene.add(next);
			}

			this.updateBounds();
			this.post({ type: 'models', error: null });
			this.viewport.requestFrame();
		} catch (error) {
			if (load !== this.modelsLoad) return;
			this.post({
				type: 'models',
				error: error instanceof Error ? error.message : 'Could not read the component models.'
			});
		}
	}

	setComponentsVisible(visible: boolean) {
		this.componentsVisible = visible;

		if (this.models) this.models.visible = visible;
		this.updateBounds();
		this.viewport.requestFrame();
	}

	private updateBounds() {
		if (!this.boardBounds) return;

		const bounds = this.boardBounds.clone();

		if (this.models && this.componentsVisible) bounds.union(new Box3().setFromObject(this.models));

		this.viewport.setBounds(bounds);
	}

	resize(viewport: ViewportSize) {
		this.viewport.resize(viewport);
	}

	fit() {
		this.viewport.fit(true);
	}

	/** Turns the board over, keeping how far the camera is tilted. */
	flip(flipped: boolean) {
		if (flipped === this.flipped) return;
		this.flipped = flipped;

		if (this.viewport.isUnderside() !== flipped) this.viewport.flip(true);
	}

	setProjection(projection: Projection) {
		this.viewport.setProjection(projection);
	}

	setView(preset: ViewPreset) {
		this.flipped = preset === 'bottom';
		this.viewport.setView(preset, true);
	}

	pointer(input: PointerInput) {
		this.viewport.pointer(input);
	}

	wheel(input: WheelInput) {
		this.viewport.wheel(input);
	}
}

function buildBoard(scene: BoardScene, uniforms: Uniforms) {
	const { board } = scene.meta;
	const { body, colors } = board;
	const [frontCopper, backCopper] = board.copper;
	const group = new Group();
	const front = new Group();
	const back = new Group();
	const outline = outlineGeometry(board.outlines);

	const holes = scene.layers.filter(
		(layer) =>
			layer.kind === 'holes' &&
			(layer.part === 'padHoles' || layer.part === 'viaHoles' || layer.part === 'npth')
	);

	const walls = new Mesh(
		outline.walls,
		new MeshStandardMaterial({
			color: new Color().setRGB(...rgbParts(colors.body), SRGBColorSpace),
			roughness: 0.8,
			side: DoubleSide
		})
	);

	walls.scale.y = body;
	group.add(walls, front, back);

	for (const hole of holes) {
		const plated = hole.part !== 'npth';
		group.add(
			...holeWalls(
				scene,
				hole,
				plated ? colors.finish : darker(colors.body),
				plated ? -backCopper : 0,
				plated ? body + frontCopper : body
			)
		);
	}

	for (const side of ['front', 'back'] as const) {
		const into = side === 'front' ? front : back;
		const sign = side === 'front' ? 1 : -1;
		const surface = side === 'front' ? body : 0;
		const copper = side === 'front' ? body + frontCopper : -backCopper;
		const mask = copper + sign * MASK_ABOVE_COPPER;
		const silk = copper + sign * SILK_ABOVE_COPPER;

		const onSide = (kind: BoardLayer['kind']) =>
			scene.layers.filter(
				(layer) => layer.kind === kind && layer.side === side && layer.part !== 'labels'
			);

		const add = (layers: BoardLayer[], height: number, role: Role, order: number) => {
			for (const layer of layers) {
				into.add(...flatMeshes(scene, layer, height, role, order, uniforms));
			}
		};

		add(holes, copper, { kind: 'mark', bit: HOLE_BIT }, -2);
		add(onSide('mask'), mask, { kind: 'mark', bit: OPENING_BIT }, -1);
		into.add(
			flatMesh(outline.cap, 'triangles', surface, { kind: 'mark', bit: BOARD_BIT }, -3, uniforms)
		);
		into.add(
			flatMesh(
				outline.cap,
				'triangles',
				surface,
				{ kind: 'paint', color: colors.body, clip: HOLE_BIT },
				0,
				uniforms
			)
		);
		add(onSide('copper'), copper, { kind: 'paint', color: colors.finish, clip: HOLE_BIT }, 0);
		add(
			onSide('silk'),
			silk,
			{
				kind: 'paint',
				color: side === 'front' ? colors.silkFront : colors.silkBack,
				clip: HOLE_BIT | OPENING_BIT
			},
			1
		);
		into.add(
			flatMesh(
				outline.cap,
				'triangles',
				mask,
				{
					kind: 'glass',
					color: side === 'front' ? colors.maskFront : colors.maskBack,
					clip: HOLE_BIT | OPENING_BIT
				},
				2,
				uniforms
			)
		);
	}

	return { group, front, back, body };
}

/** The outline's face as triangles in board mm, and its side walls one mm tall. */
function outlineGeometry(outlines: BoardScene['meta']['board']['outlines']) {
	const cap: number[] = [];
	const positions: number[] = [];
	const normals: number[] = [];

	for (const { outer, holes } of outlines) {
		const contour = toVectors(outer);
		const cutouts = holes.map(toVectors);
		const triangles = Three.ShapeUtils.triangulateShape(contour, cutouts);
		const points = [contour, ...cutouts].flat();

		for (const triangle of triangles) {
			for (const corner of triangle) cap.push(points[corner].x, points[corner].y, 0);
		}

		for (const ring of [contour, ...cutouts]) {
			ring.forEach((a, index) => {
				const b = ring[(index + 1) % ring.length];
				const nx = b.y - a.y;
				const nz = a.x - b.x;
				const length = Math.hypot(nx, nz) || 1;

				for (const [x, y, z] of [
					[a.x, 0, a.y],
					[b.x, 0, b.y],
					[a.x, 1, a.y],
					[a.x, 1, a.y],
					[b.x, 0, b.y],
					[b.x, 1, b.y]
				]) {
					positions.push(x, y, z);
					normals.push(nx / length, 0, nz / length);
				}
			});
		}
	}

	const capGeometry = new BufferGeometry();
	capGeometry.setAttribute('position', new Float32BufferAttribute(cap, 3));

	const walls = new BufferGeometry();
	walls.setAttribute('position', new Float32BufferAttribute(positions, 3));
	walls.setAttribute('normal', new Float32BufferAttribute(normals, 3));

	return { cap: capGeometry, walls };
}

function toVectors(ring: number[]) {
	const points: Vector2[] = [];

	for (let index = 0; index + 1 < ring.length; index += 2) {
		points.push(new Vector2(ring[index], ring[index + 1]));
	}

	return points;
}

function flatMeshes(
	scene: BoardScene,
	layer: BoardLayer,
	height: number,
	role: Role,
	order: number,
	uniforms: Uniforms
) {
	const meshes: Mesh[] = [];

	if (layer.segments > 0) {
		const records = layerRecords(scene, layer.segmentOffset, layer.segments, SEGMENT_BYTES);
		const geometry = instanced(layer.segments);
		geometry.setAttribute('a_line', new InterleavedBufferAttribute(records, 4, 0));
		geometry.setAttribute('a_width', new InterleavedBufferAttribute(records, 1, 4));
		meshes.push(flatMesh(geometry, 'segments', height, role, order, uniforms));
	}

	if (layer.circles > 0) {
		const records = layerRecords(scene, layer.circleOffset, layer.circles, CIRCLE_BYTES);
		const geometry = instanced(layer.circles);
		geometry.setAttribute('a_circle', new InterleavedBufferAttribute(records, 4, 0));
		meshes.push(flatMesh(geometry, 'circles', height, role, order, uniforms));
	}

	if (layer.triangleVertices > 0) {
		const records = new InterleavedBuffer(
			new Float32Array(
				scene.buffer,
				layer.triangleOffset,
				(layer.triangleVertices * VERTEX_BYTES) / 4
			),
			VERTEX_BYTES / 4
		);

		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new InterleavedBufferAttribute(records, 2, 0));
		meshes.push(flatMesh(geometry, 'triangles', height, role, order, uniforms));
	}

	return meshes;
}

function instanced(count: number) {
	const geometry = new InstancedBufferGeometry();
	geometry.index = QUAD.index;
	geometry.setAttribute('position', QUAD.getAttribute('position'));
	geometry.instanceCount = count;

	return geometry;
}

function flatMesh(
	geometry: BufferGeometry,
	primitive: keyof typeof SHADERS,
	height: number,
	role: Role,
	order: number,
	uniforms: Uniforms
) {
	const color: ColorRgba = role.kind === 'mark' ? [0, 0, 0, 1] : role.color;

	const material = new ShaderMaterial({
		glslVersion: GLSL3,
		vertexShader: SHADERS[primitive].vertex,
		fragmentShader: SHADERS[primitive].fragment,
		uniforms: {
			...uniforms,
			u_height: { value: height },
			u_color: { value: rgb(color) },
			u_opacity: { value: role.kind === 'glass' ? color[3] : 1 }
		},
		side: DoubleSide,
		transparent: role.kind === 'glass',
		depthWrite: role.kind === 'paint',
		alphaToCoverage: role.kind !== 'glass'
	});

	material.stencilWrite = true;

	if (role.kind === 'mark') {
		material.colorWrite = false;
		material.depthTest = false;
		material.stencilRef = role.bit;
		material.stencilWriteMask = role.bit;
		material.stencilFunc = AlwaysStencilFunc;
		material.stencilZPass = ReplaceStencilOp;
	} else {
		material.stencilRef = BOARD_BIT;
		material.stencilFuncMask = role.clip | BOARD_BIT;
		material.stencilWriteMask = 0;
		material.stencilFunc = EqualStencilFunc;
		material.stencilZPass = KeepStencilOp;
	}

	const mesh = new Mesh(geometry, material);
	geometry.boundingSphere = UNBOUNDED;
	mesh.frustumCulled = false;
	mesh.renderOrder = order;

	return mesh;
}

/** Plated walls span both outer coppers, unplated ones only the body. */
function holeWalls(
	scene: BoardScene,
	layer: BoardLayer,
	color: ColorRgba,
	bottom: number,
	top: number
) {
	const meshes: Mesh[] = [];

	const add = (
		records: InstancedInterleavedBuffer,
		count: number,
		end: number,
		size: number,
		radiusPerSize: number
	) => {
		const geometry = new InstancedBufferGeometry();
		geometry.index = WALL.index;
		geometry.setAttribute('position', WALL.getAttribute('position'));
		geometry.setAttribute('a_start', new InterleavedBufferAttribute(records, 2, 0));
		geometry.setAttribute('a_end', new InterleavedBufferAttribute(records, 2, end));
		geometry.setAttribute('a_size', new InterleavedBufferAttribute(records, 1, size));
		geometry.instanceCount = count;

		const mesh = new Mesh(
			geometry,
			new ShaderMaterial({
				glslVersion: GLSL3,
				vertexShader: WALL_VERTEX,
				fragmentShader: WALL_FRAGMENT,
				uniforms: {
					u_color: { value: rgb(color) },
					u_radiusPerSize: { value: radiusPerSize },
					u_bottom: { value: bottom },
					u_top: { value: top }
				},
				side: DoubleSide
			})
		);

		geometry.boundingSphere = UNBOUNDED;
		mesh.frustumCulled = false;
		meshes.push(mesh);
	};

	if (layer.segments > 0) {
		const records = layerRecords(scene, layer.segmentOffset, layer.segments, SEGMENT_BYTES);
		add(records, layer.segments, 2, 4, 0.5);
	}

	if (layer.circles > 0) {
		const records = layerRecords(scene, layer.circleOffset, layer.circles, CIRCLE_BYTES);
		add(records, layer.circles, 0, 2, 1);
	}

	return meshes;
}

function layerRecords(scene: BoardScene, offset: number, count: number, bytes: number) {
	return new InstancedInterleavedBuffer(
		new Float32Array(scene.buffer, offset, (count * bytes) / 4),
		bytes / 4
	);
}

function rgbParts([r, g, b]: ColorRgba): [number, number, number] {
	return [r, g, b];
}

/** Shader colors skip three's color management, so they stay in sRGB like KiCad's. */
function rgb(color: ColorRgba) {
	return new Vector3(...rgbParts(color));
}

/** Instanced layers have no meaningful bounds, and three only sorts by their center. */
const UNBOUNDED = new Sphere(new Vector3(), Infinity);

function darker([r, g, b, a]: ColorRgba): ColorRgba {
	return [r * 0.6, g * 0.6, b * 0.6, a];
}
