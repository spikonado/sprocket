import {
	ACESFilmicToneMapping,
	Box3,
	type BufferGeometry,
	DirectionalLight,
	HemisphereLight,
	Line,
	type Material,
	Mesh,
	type Object3D,
	OrthographicCamera,
	PerspectiveCamera,
	Plane,
	Points,
	PMREMGenerator,
	Quaternion,
	Ray,
	Scene,
	Sphere,
	Spherical,
	Texture,
	Vector3,
	WebGLRenderer,
	type WebGLRenderTarget
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { wheelZoomFactor } from '$lib/kicad-viewer/camera';

export type ViewportSize = { width: number; height: number; dpr: number };

export type PointerPhase = 'down' | 'move' | 'up' | 'cancel';

export type PointerInput = {
	phase: PointerPhase;
	id: number;
	x: number;
	y: number;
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

export type Projection = 'perspective' | 'orthographic';

export type ViewPreset = 'iso' | 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right';

export type CameraQuaternion = [number, number, number, number];

const FOV = 35;
const FOV_RAD = (FOV * Math.PI) / 180;
const HALF_TAN = Math.tan(FOV_RAD / 2);
const ORBIT_PER_PX = 0.0075;
const MIN_PHI = 1e-3;
const MAX_PHI = Math.PI - 1e-3;
const TRANSITION_MS = 200;

const PRESET_DIRECTIONS: Record<ViewPreset, Vector3> = {
	iso: new Vector3(1, 0.85, 1).normalize(),
	front: new Vector3(0, 0, 1),
	back: new Vector3(0, 0, -1),
	right: new Vector3(1, 0, 0),
	left: new Vector3(-1, 0, 0),
	top: new Vector3(0, 1, 1e-4).normalize(),
	bottom: new Vector3(0, -1, 1e-4).normalize()
};

type OrbitState = { target: Vector3; spherical: Spherical };

type Transition = {
	startedAt: number;
	fromTarget: Vector3;
	toTarget: Vector3;
	fromSpherical: Spherical;
	toSpherical: Spherical;
};

export type ViewportOptions = {
	stencil?: boolean;
	defaultDirection?: Vector3;
	studioLights?: boolean;
	onBeforeRender?: (camera: PerspectiveCamera | OrthographicCamera) => void;
	onCameraChange?: (quaternion: CameraQuaternion) => void;
};

/**
 * Shared WebGL2 3D viewport engine for OffscreenCanvas workers.
 * Handles Perspective/Orthographic cameras, smooth view transitions, orbit/pan/zoom,
 * studio lighting, on-demand rendering, and snapshot capture.
 */
export class Viewport3d {
	readonly renderer: WebGLRenderer;
	readonly scene = new Scene();
	readonly perspective = new PerspectiveCamera(FOV, 1);
	readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, -100, 100);

	private readonly pointers = new Map<number, { x: number; y: number }>();
	private readonly orbit: OrbitState = { target: new Vector3(), spherical: new Spherical() };
	private readonly defaultDirection: Vector3;
	private readonly onBeforeRender?: (camera: PerspectiveCamera | OrthographicCamera) => void;
	private readonly onCameraChange?: (quaternion: CameraQuaternion) => void;

	private drag: 'orbit' | 'pan' = 'orbit';
	private pinchDistance = 0;
	private size: ViewportSize;
	private projection: Projection = 'perspective';
	private bounds: { box: Box3; center: Vector3; radius: number } | null = null;
	private placed = false;
	private shown = true;
	private reducedMotion = false;
	private frameRequested = false;
	private transition: Transition | null = null;
	private lastQuaternion: CameraQuaternion | null = null;
	private readonly envTarget: WebGLRenderTarget;

	constructor(
		private readonly canvas: OffscreenCanvas,
		viewport: ViewportSize,
		options: ViewportOptions = {}
	) {
		try {
			this.renderer = new WebGLRenderer({
				canvas,
				antialias: true,
				alpha: true,
				stencil: options.stencil ?? false
			});
		} catch (cause) {
			throw new Error('This browser can’t draw 3D models: it couldn’t start WebGL2.', { cause });
		}

		this.renderer.toneMapping = ACESFilmicToneMapping;
		this.renderer.toneMappingExposure = 1.05;
		this.size = viewport;
		this.defaultDirection = (options.defaultDirection ?? PRESET_DIRECTIONS.iso).clone().normalize();
		this.onBeforeRender = options.onBeforeRender;
		this.onCameraChange = options.onCameraChange;

		const pmrem = new PMREMGenerator(this.renderer);
		const room = new RoomEnvironment();
		this.envTarget = pmrem.fromScene(room, 0.04);
		this.scene.environment = this.envTarget.texture;
		room.dispose();
		pmrem.dispose();

		if (options.studioLights !== false) {
			const hemi = new HemisphereLight(0xffffff, 0x8a95a5, 0.65);
			const key = new DirectionalLight(0xffffff, 0.95);
			key.position.set(4, 7, 5);
			const fill = new DirectionalLight(0xdbe8ff, 0.4);
			fill.position.set(-5, -2, -4);
			this.scene.add(hemi, key, fill);
		}

		this.resize(viewport);
	}

	get activeCamera(): PerspectiveCamera | OrthographicCamera {
		return this.projection === 'orthographic' ? this.orthographic : this.perspective;
	}

	get viewportSize(): ViewportSize {
		return this.size;
	}

	setShown(shown: boolean) {
		this.shown = shown;

		if (shown) this.requestFrame();
	}

	setReducedMotion(reduced: boolean) {
		this.reducedMotion = reduced;
	}

	setBounds(box: Box3 | null) {
		if (!box || box.isEmpty()) {
			this.bounds = null;

			return;
		}

		const sphere = box.getBoundingSphere(new Sphere());
		this.bounds = {
			box: box.clone(),
			center: sphere.center,
			radius: Math.max(sphere.radius, 1e-3)
		};
	}

	setProjection(projection: Projection) {
		if (this.projection === projection) return;
		this.projection = projection;
		this.requestFrame();
	}

	resize(viewport: ViewportSize) {
		this.size = viewport;

		// A hidden viewer reports zero. Keeping the old size avoids a blank frame on return.
		if (!this.hasSize()) return;
		this.renderer.setPixelRatio(viewport.dpr);
		this.renderer.setSize(viewport.width, viewport.height, false);
		this.perspective.aspect = viewport.width / viewport.height;
		this.requestFrame();
	}

	fit(animate = true) {
		if (!this.bounds || !this.hasSize()) {
			this.placed = false;
			this.requestFrame();

			return;
		}

		const target = this.bounds.center.clone();
		const spherical = this.fitSpherical(this.defaultDirection);

		if (!this.placed || !animate || this.reducedMotion) {
			this.orbit.target.copy(target);
			this.orbit.spherical.copy(spherical);
			this.placed = true;
			this.transition = null;
		} else {
			this.startTransition(target, spherical);
		}

		this.requestFrame();
	}

	setView(preset: ViewPreset, animate = true) {
		if (!this.bounds || !this.hasSize()) return;

		const target = this.bounds.center.clone();
		const spherical = this.fitSpherical(PRESET_DIRECTIONS[preset]);

		if (!this.placed || !animate || this.reducedMotion) {
			this.orbit.target.copy(target);
			this.orbit.spherical.copy(spherical);
			this.placed = true;
			this.transition = null;
		} else {
			this.startTransition(target, spherical);
		}

		this.requestFrame();
	}

	/** Turns the camera to the opposite side, keeping the current tilt. */
	flip(animate = true) {
		if (!this.place()) return;

		const next = (this.transition?.toSpherical ?? this.orbit.spherical).clone();
		next.phi = clampPhi(Math.PI - next.phi);
		next.theta += Math.PI;

		if (!animate || this.reducedMotion) {
			this.orbit.spherical.copy(next);
			this.transition = null;
		} else {
			this.startTransition(this.orbit.target.clone(), next);
		}

		this.requestFrame();
	}

	isUnderside(): boolean {
		return (this.transition?.toSpherical ?? this.orbit.spherical).phi > Math.PI / 2;
	}

	pointer({ phase, id, x, y, button, shift }: PointerInput) {
		const previous = this.pointers.get(id);

		if (phase === 'down') {
			this.transition = null;
			this.pointers.set(id, { x, y });

			if (this.pointers.size === 1) this.drag = button === 0 && !shift ? 'orbit' : 'pan';
			else this.pinchDistance = this.pinch().distance;

			return;
		}

		if (!previous) return;

		if (phase !== 'move') {
			this.pointers.delete(id);

			if (this.pointers.size > 1) this.pinchDistance = this.pinch().distance;

			return;
		}

		const before = this.pinch();
		this.pointers.set(id, { x, y });

		if (!this.place()) return;

		if (this.pointers.size === 1) {
			if (this.drag === 'orbit') this.rotate(x - previous.x, y - previous.y);
			else this.pan(x - previous.x, y - previous.y);
		} else {
			const after = this.pinch();
			this.pan(after.x - before.x, after.y - before.y);

			if (this.pinchDistance > 0 && after.distance > 0) {
				this.zoom(this.pinchDistance / after.distance, after.x, after.y);
			}

			this.pinchDistance = after.distance;
		}

		this.requestFrame();
	}

	wheel(input: WheelInput) {
		this.transition = null;

		if (!this.place()) return;

		this.zoom(wheelZoomFactor(input, this.size.height), input.x, input.y);
		this.requestFrame();
	}

	/** Renders a fresh frame and encodes it for off-screen caching. */
	async captureSnapshot(): Promise<Blob | null> {
		if (!this.hasSize() || !this.place()) return null;
		this.renderNow();

		try {
			return await this.canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
		} catch {
			try {
				return await this.canvas.convertToBlob({ type: 'image/png' });
			} catch {
				return null;
			}
		}
	}

	requestFrame() {
		if (this.frameRequested) return;
		this.frameRequested = true;

		if ('requestAnimationFrame' in self) self.requestAnimationFrame(() => this.draw());
		else setTimeout(() => this.draw(), 16);
	}

	dispose() {
		this.envTarget.dispose();
		this.renderer.dispose();
	}

	/** Units per CSS pixel at `distance` from the camera. */
	unitsPerPx(distance = this.orbit.spherical.radius) {
		return (2 * distance * HALF_TAN) / Math.max(this.size.height, 1);
	}

	private hasSize() {
		return this.size.width > 0 && this.size.height > 0;
	}

	private fitSpherical(direction: Vector3) {
		const halfFov = FOV_RAD / 2;
		const aspect = this.size.width / this.size.height;
		const narrowerHalfFov = Math.min(halfFov, Math.atan(HALF_TAN * aspect));
		const spherical = new Spherical().setFromVector3(direction);
		spherical.phi = clampPhi(spherical.phi);
		spherical.radius = ((this.bounds?.radius ?? 1) / Math.sin(narrowerHalfFov)) * 1.08;

		return spherical;
	}

	private place() {
		if (this.placed) return true;

		if (!this.bounds || !this.hasSize()) return false;

		this.orbit.target.copy(this.bounds.center);
		this.orbit.spherical.copy(this.fitSpherical(this.defaultDirection));
		this.placed = true;

		return true;
	}

	private startTransition(toTarget: Vector3, toSpherical: Spherical) {
		const fromSpherical = this.orbit.spherical.clone();
		// Wrap target theta to the shortest angular path from current theta.
		const deltaTheta = wrapAngle(toSpherical.theta - fromSpherical.theta);
		const wrapped = toSpherical.clone();
		wrapped.theta = fromSpherical.theta + deltaTheta;

		this.transition = {
			startedAt: performance.now(),
			fromTarget: this.orbit.target.clone(),
			toTarget,
			fromSpherical,
			toSpherical: wrapped
		};
	}

	private stepTransition() {
		if (!this.transition) return false;

		const elapsed = performance.now() - this.transition.startedAt;
		const progress = Math.min(elapsed / TRANSITION_MS, 1);
		const eased = 1 - Math.pow(1 - progress, 3);

		this.orbit.target.lerpVectors(this.transition.fromTarget, this.transition.toTarget, eased);
		this.orbit.spherical.radius = lerp(
			this.transition.fromSpherical.radius,
			this.transition.toSpherical.radius,
			eased
		);
		this.orbit.spherical.phi = clampPhi(
			lerp(this.transition.fromSpherical.phi, this.transition.toSpherical.phi, eased)
		);
		this.orbit.spherical.theta = lerp(
			this.transition.fromSpherical.theta,
			this.transition.toSpherical.theta,
			eased
		);

		if (progress >= 1) {
			this.transition = null;

			return false;
		}

		return true;
	}

	private rotate(dx: number, dy: number) {
		const { spherical } = this.orbit;
		spherical.theta -= dx * ORBIT_PER_PX;
		spherical.phi = clampPhi(spherical.phi - dy * ORBIT_PER_PX);
	}

	private pan(dx: number, dy: number) {
		this.updateCamera();
		const camera = this.activeCamera;
		const perPx = this.unitsPerPx(this.orbit.spherical.radius);
		const right = new Vector3().setFromMatrixColumn(camera.matrix, 0);
		const up = new Vector3().setFromMatrixColumn(camera.matrix, 1);
		this.orbit.target.addScaledVector(right, -dx * perPx).addScaledVector(up, dy * perPx);
	}

	private zoom(factor: number, x: number, y: number) {
		const { target, spherical } = this.orbit;
		const minRadius = Math.max((this.bounds?.radius ?? 1) * 0.02, 1e-3);
		const maxRadius = this.maxRadius();
		const radius = Math.min(Math.max(spherical.radius * factor, minRadius), maxRadius);
		const toward = this.targetPlanePoint(x, y);

		if (toward) target.lerp(toward, 1 - radius / spherical.radius);
		spherical.radius = radius;
	}

	private maxRadius() {
		const fitRadius = this.bounds ? this.fitSpherical(this.defaultDirection).radius : 0;

		return Math.max((this.bounds?.radius ?? 100) * 20, fitRadius * 4, 10);
	}

	/** Intersects the cursor ray with a camera-facing plane through the orbit target. */
	private targetPlanePoint(x: number, y: number) {
		this.updateCamera();
		const camera = this.activeCamera;
		const nx = (x / this.size.width) * 2 - 1;
		const ny = 1 - (y / this.size.height) * 2;
		const viewNormal = new Vector3().subVectors(camera.position, this.orbit.target).normalize();
		const plane = new Plane().setFromNormalAndCoplanarPoint(viewNormal, this.orbit.target);

		if (this.projection === 'orthographic') {
			const origin = new Vector3(nx, ny, -1).unproject(this.orthographic);
			const direction = new Vector3(0, 0, -1).applyQuaternion(this.orthographic.quaternion);

			return new Ray(origin, direction).intersectPlane(plane, new Vector3());
		}

		const direction = new Vector3(nx, ny, 0.5)
			.unproject(this.perspective)
			.sub(this.perspective.position)
			.normalize();

		return new Ray(this.perspective.position, direction).intersectPlane(plane, new Vector3());
	}

	private pinch() {
		const [a, b] = [...this.pointers.values()];

		if (!a || !b) return { x: a?.x ?? 0, y: a?.y ?? 0, distance: 0 };

		return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
	}

	private updateCamera() {
		const { target, spherical } = this.orbit;
		const position = new Vector3().setFromSpherical(spherical).add(target);
		const maxR = this.maxRadius();

		this.perspective.position.copy(position);
		this.perspective.near = Math.max(spherical.radius / 100, 1e-4);
		this.perspective.far = spherical.radius + maxR * 2;
		this.perspective.lookAt(target);
		this.perspective.updateProjectionMatrix();
		this.perspective.updateMatrixWorld();

		const halfHeight = spherical.radius * HALF_TAN;
		const halfWidth = halfHeight * (this.size.width / Math.max(this.size.height, 1));
		this.orthographic.left = -halfWidth;
		this.orthographic.right = halfWidth;
		this.orthographic.top = halfHeight;
		this.orthographic.bottom = -halfHeight;
		this.orthographic.near = -maxR * 2;
		this.orthographic.far = spherical.radius + maxR * 4;
		this.orthographic.position.copy(position);
		this.orthographic.lookAt(target);
		this.orthographic.updateProjectionMatrix();
		this.orthographic.updateMatrixWorld();

		this.emitCameraOrientation(this.perspective.quaternion);
	}

	private emitCameraOrientation(q: Quaternion) {
		if (!this.onCameraChange) return;

		const next: CameraQuaternion = [q.x, q.y, q.z, q.w];

		if (
			this.lastQuaternion &&
			Math.abs(this.lastQuaternion[0] - next[0]) < 1e-4 &&
			Math.abs(this.lastQuaternion[1] - next[1]) < 1e-4 &&
			Math.abs(this.lastQuaternion[2] - next[2]) < 1e-4 &&
			Math.abs(this.lastQuaternion[3] - next[3]) < 1e-4
		) {
			return;
		}

		this.lastQuaternion = next;
		this.onCameraChange(next);
	}

	private draw() {
		this.frameRequested = false;

		if (!this.shown || !this.place()) return;

		const animating = this.stepTransition();
		this.renderNow();

		if (animating) this.requestFrame();
	}

	private renderNow() {
		this.updateCamera();
		const camera = this.activeCamera;
		this.onBeforeRender?.(camera);
		this.renderer.render(this.scene, camera);
	}
}

export function disposeObject(root: Object3D) {
	const disposedGeometries = new Set<BufferGeometry>();
	const disposedMaterials = new Set<Material>();
	const disposedTextures = new Set<Texture>();

	root.traverse((node) => {
		if (!(node instanceof Mesh) && !(node instanceof Line) && !(node instanceof Points)) return;

		if (!disposedGeometries.has(node.geometry)) {
			disposedGeometries.add(node.geometry);
			node.geometry.dispose();
		}

		const materials: Material[] = Array.isArray(node.material) ? node.material : [node.material];

		for (const material of materials) {
			if (disposedMaterials.has(material)) continue;
			disposedMaterials.add(material);

			for (const value of Object.values(material)) {
				if (value instanceof Texture && !disposedTextures.has(value)) {
					disposedTextures.add(value);

					if (typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap) {
						value.image.close();
					}

					value.dispose();
				}
			}

			material.dispose();
		}
	});
}

function clampPhi(phi: number) {
	return Math.min(Math.max(phi, MIN_PHI), MAX_PHI);
}

function lerp(a: number, b: number, t: number) {
	return a + (b - a) * t;
}

function wrapAngle(delta: number) {
	let angle = (delta + Math.PI) % (Math.PI * 2);

	if (angle < 0) angle += Math.PI * 2;

	return angle - Math.PI;
}
