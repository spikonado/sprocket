import {
	Box3,
	BoxGeometry,
	BufferGeometry,
	Color,
	DirectionalLight,
	DoubleSide,
	Euler,
	Float32BufferAttribute,
	Group,
	ImageBitmapLoader,
	MathUtils,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	NeutralToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	PMREMGenerator,
	Quaternion,
	Raycaster,
	Scene,
	ShadowMaterial,
	Sphere,
	SRGBColorSpace,
	Texture,
	Vector2,
	Vector3,
	WebGLRenderer,
	type Object3D
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import controllerTop from '@/assets/storm/controller-top.webp';
import devboardTop from '@/assets/storm/devboard-top.webp';
import partsUrl from '@/assets/storm/parts.glb?url';
import sprocketApp from '@/assets/storm/sprocket-dark.webp';

export type Product = 'robot' | 'board' | 'app';

export interface Storm {
	show: (product: Product) => void;
	setPlaying: (playing: boolean) => void;
	dispose: () => void;
}

interface Part {
	object: Object3D;
	product: Product;
	home: Vector3;
	bounds: Sphere;
	/** How far the pointer has pulled it out of its path. */
	pull: Vector3;
	storm: { height: number; angle: number; scale: number; tumble: Vector3 };
	/** 0 in the storm, 1 in the finished product. */
	landed: number;
	move?: { from: number; to: number; start: number; landAgain?: number };
}

const POSES: Record<Product, { scale: number; y: number; tilt: Euler; yaw: number }> = {
	robot: { scale: 0.82, y: 0.2, tilt: new Euler(), yaw: 0.55 },
	board: { scale: 1.06, y: 1.08, tilt: new Euler(1.02, 0, -0.42, 'ZXY'), yaw: -0.2 },
	app: { scale: 0.76, y: 1.05, tilt: new Euler(), yaw: -0.42 }
};

const MOVE_MS = 850;
const LIFT_STAGGER_MS = 22;
const LAND_STAGGER_MS = 60;
const LAND_DELAY_MS = 380;
const BURST_STAGGER_MS = 12;
const BURST_MS = 1300;
const DRAG_THRESHOLD = 6;
const DRAG_RADIANS_PER_PIXEL = 0.009;
const MAX_TURN_SPEED = 14;
const TURN_SPRING = 2.6;
const FULL_TURN = Math.PI * 2;
const NO_PULL = new Vector3();
const LET_GO_REACH = 1.1;
const TOUCH_REACH = 0.35;
const WIDE_SCREEN = 1024;
const VIEW_HEIGHT = 6;
const CAMERA_DISTANCE = 13;
const RIBBONS = 13;
const MAX_PIXEL_RATIO = 1.5;

/** Below the 30 fps that browsers cap pages at to save power, where drawing less wouldn't help. */
const SLOW_FRAME_SECONDS = 1 / 27;

/** Holds VarioBot's layers apart so the parts inside its opaque walls stay visible. */
const LAYER_GAP = 0.24;
const TOP = 2;
const FRONT = 4;

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const funnelRadius = (height: number) => 0.6 + 1.75 * height ** 1.3;
const funnelY = (height: number) => 2.3 + 1.75 * height;
const funnelSpeed = (height: number) => 1 - 0.55 * height;

const nearestFront = (turn: number) => Math.round(turn / FULL_TURN) * FULL_TURN;

function seededRandom(seed: number) {
	return () => {
		seed = (seed * 16807) % 2147483647;

		return seed / 2147483647;
	};
}

function texturedBox(size: [number, number, number], face: number, map: Texture, sides: string) {
	const plain = new MeshStandardMaterial({ color: sides, roughness: 0.6 });
	const materials = Array.from({ length: 6 }, () => plain);
	materials[face] = new MeshStandardMaterial({ map, roughness: 0.55 });

	return new Mesh(new BoxGeometry(...size), materials);
}

/** The Sprocket screenshot, cut into the panels its interface is made of. */
function appPanels(screenshot: Texture): { object: Mesh; home: Vector3 }[] {
	const scale = 3.6 / sprocketApp.width;
	const { width, height } = sprocketApp;

	const crop = (left: number, top: number, right: number, bottom: number, z: number) => {
		const map = screenshot.clone();
		map.repeat.set((right - left) / width, (bottom - top) / height);
		map.offset.set(left / width, 1 - bottom / height);

		return {
			object: texturedBox(
				[(right - left) * scale, (bottom - top) * scale, 0.05],
				FRONT,
				map,
				'#1d2a35'
			),
			home: new Vector3(
				((left + right - width) / 2) * scale,
				((height - top - bottom) / 2) * scale,
				z
			)
		};
	};

	const backing = new Mesh(
		new BoxGeometry(width * scale + 0.1, height * scale + 0.1, 0.07),
		new MeshStandardMaterial({ color: '#0a1118', roughness: 0.5 })
	);

	return [
		{ object: backing, home: new Vector3() },
		crop(0, 0, 360, height, 0.08),
		crop(361, 0, 1241, height, 0.06),
		crop(1242, 0, width, 629, 0.12),
		crop(1242, 630, width, height, 0.12),
		crop(14, 191, 345, 301, 0.17),
		crop(384, 66, 1219, 508, 0.2),
		crop(395, 1104, 1208, 1310, 0.17)
	];
}

function windRibbon(height: number, start: number, sweep: number, width: number) {
	const steps = 48;
	const positions: number[] = [];
	const indices: number[] = [];

	for (let i = 0; i <= steps; i++) {
		const along = i / steps;
		const angle = start + sweep * along;
		const h = height + 0.07 * along;
		const half = (width * Math.sin(Math.PI * along) ** 0.7) / 2;
		const r = funnelRadius(h) + 0.12;
		const [x, z] = [Math.cos(angle) * r, Math.sin(angle) * r];
		positions.push(x, funnelY(h) - half, z, x, funnelY(h) + half, z);

		if (i < steps) indices.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
	}

	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setIndex(indices);

	return geometry;
}

export async function createStorm(
	canvas: HTMLCanvasElement,
	{
		reducedMotion,
		onPick,
		onHold,
		onDrawable
	}: {
		reducedMotion: boolean;
		onPick: (product: Product) => void;
		onHold: (held: boolean) => void;
		onDrawable: (drawable: boolean) => void;
	}
): Promise<Storm> {
	const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
	renderer.toneMapping = NeutralToneMapping;
	renderer.toneMappingExposure = 1.05;
	renderer.shadowMap.enabled = true;
	// Resizing waits for the GPU, so do it before there is work to wait for.
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
	renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);

	// Checking for shader errors blocks the page until each shader has compiled.
	renderer.debug.checkShaderErrors = import.meta.env.DEV;

	const loadTexture = async (url: string) => {
		const image = await new ImageBitmapLoader()
			.setOptions({ imageOrientation: 'flipY' })
			.loadAsync(url);

		const texture = new Texture(image);
		texture.needsUpdate = true;
		texture.colorSpace = SRGBColorSpace;
		texture.anisotropy = 8;

		return texture;
	};

	const [model, controllerMap, devboardMap, appMap] = await Promise.all([
		new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(partsUrl),
		loadTexture(controllerTop.src),
		loadTexture(devboardTop.src),
		loadTexture(sprocketApp.src)
	]).catch((cause: unknown) => {
		renderer.dispose();
		throw cause;
	});

	const scene = new Scene();
	scene.environmentIntensity = 0.62;

	const lightRoom = () => {
		const environment = new PMREMGenerator(renderer);
		scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
		environment.dispose();
	};

	lightRoom();

	const sun = new DirectionalLight('#fff6e6', 2.1);
	sun.position.set(-4, 9, 5);
	sun.castShadow = true;
	sun.shadow.mapSize.set(1024, 1024);
	sun.shadow.radius = 5;
	sun.shadow.normalBias = 0.02;
	Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 5, bottom: -4, near: 1, far: 20 });
	scene.add(sun);

	const ground = new Mesh(
		new PlaneGeometry(14, 14),
		new ShadowMaterial({ color: new Color('#17466b'), opacity: 0.24 })
	);

	ground.rotation.x = -Math.PI / 2;
	ground.receiveShadow = true;
	scene.add(ground);

	const random = seededRandom(11);
	const parts: Part[] = [];

	const addPart = (object: Object3D, product: Product, home: Vector3) => {
		const box = new Box3().setFromObject(object);
		const extent = box.getSize(new Vector3());
		const size = 0.4 + random() * 0.3;
		parts.push({
			object,
			product,
			home,
			bounds: box.getBoundingSphere(new Sphere()),
			pull: new Vector3(),
			landed: 0,
			storm: {
				height: 0.08 + 0.92 * random(),
				angle: random() * Math.PI * 2,
				scale: Math.min(size / Math.max(...extent), 2.4),
				tumble: new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(2.4)
			}
		});
		object.traverse((child) => {
			child.castShadow = child.receiveShadow = true;
		});
		scene.add(object);
	};

	for (const node of model.scene.children.slice()) {
		const [product, layer] = node.name.split('_');
		// Meshopt quantization leaves its dequantizing scale on the node, so wrap it.
		const holder = new Group();
		const home = node.position.clone();
		node.position.set(0, 0, 0);
		holder.add(node);

		if (node.name === 'robot_1_urc') {
			const substrate = texturedBox([1.1, 0.016, 0.9], TOP, controllerMap, '#b3201a');
			substrate.position.set(-0.15, 0.488, 0).sub(home);
			holder.add(substrate);
		}

		if (product === 'robot') home.y += Number(layer) * LAYER_GAP;
		addPart(holder, product === 'robot' ? 'robot' : 'board', home);
	}

	addPart(
		texturedBox([0.728, 0.04, 2.041], TOP, devboardMap, '#2f6b4a'),
		'board',
		new Vector3(0, 0.02, 0)
	);

	for (const { object, home } of appPanels(appMap)) addPart(object, 'app', home);

	const wind = new MeshBasicMaterial({ color: '#ffffff', side: DoubleSide, toneMapped: false });

	const ribbons = Array.from({ length: RIBBONS }, (_, i) => {
		const height = i / RIBBONS;

		const ribbon = new Mesh(
			windRibbon(height, random() * 6.3, 1.5 + random() * 1.6, 0.035 + 0.06 * height),
			wind
		);

		scene.add(ribbon);

		return { ribbon, speed: funnelSpeed(height) * 1.7 };
	});

	const camera = new PerspectiveCamera(
		MathUtils.radToDeg(2 * Math.atan(VIEW_HEIGHT / 2 / CAMERA_DISTANCE)),
		1,
		1,
		40
	);

	const target = new Vector3(0, 1.85, 0);
	camera.position.set(0, target.y + CAMERA_DISTANCE * 0.27, CAMERA_DISTANCE * 0.963);
	camera.lookAt(target);

	await renderer.compileAsync(scene, camera);

	let current: Product | undefined;
	let playing = !reducedMotion;
	let visible = true;
	let frame = 0;
	let lastFrame = 0;
	let frameSeconds = 0;
	let stormTime = 0;
	let gust = 0;
	let turn = 0;
	let turnSpeed = 0;
	/** The turn the storm springs to, which shows the product from the front. */
	let turnHome = 0;
	let drag: { id: number; startX: number; x: number; time: number; moved: boolean } | undefined;
	let hovering = false;
	/** The loose part that sticks to the pointer until its path leads too far away. */
	let caught: Part | undefined;

	const pointer = new Vector2();
	const caster = new Raycaster();
	const { ray } = caster;

	const poseRotation = new Quaternion();
	const tiltRotation = new Quaternion();
	const stormRotation = new Quaternion();
	const upright = new Vector3(0, 1, 0);
	const landing = new Vector3();
	const spin = new Euler();

	function place(part: Part) {
		const { object, storm, landed, product, home } = part;
		const pose = POSES[product];
		const yaw = pose.yaw + Math.sin(stormTime * 0.45) * 0.22 + turn;
		poseRotation.setFromAxisAngle(upright, yaw).multiply(tiltRotation.setFromEuler(pose.tilt));
		landing.copy(home).multiplyScalar(pose.scale).applyQuaternion(poseRotation);
		landing.y += pose.y;

		const angle = storm.angle + stormTime * funnelSpeed(storm.height) - turn;
		const radius = funnelRadius(storm.height);
		const across = ease(Math.min(1, landed * 1.4));
		const down = ease(landed);
		object.position.set(
			MathUtils.lerp(Math.cos(angle) * radius, landing.x, across),
			MathUtils.lerp(funnelY(storm.height), landing.y, down),
			MathUtils.lerp(Math.sin(angle) * radius, landing.z, across)
		);
		object.position.addScaledVector(part.pull, 1 - across);
		spin.set(
			storm.angle + storm.tumble.x * stormTime,
			storm.tumble.y * stormTime,
			storm.angle * 2 + storm.tumble.z * stormTime
		);
		object.quaternion.copy(stormRotation.setFromEuler(spin)).slerp(poseRotation, across);
		object.scale.setScalar(MathUtils.lerp(storm.scale, pose.scale, across));
	}

	function partUnderPointer() {
		const center = new Vector3();
		const nearest = new Vector3();
		let found: { part: Part; along: number } | undefined;

		for (const part of parts) {
			const { object, bounds, landed } = part;
			const reach = bounds.radius * object.scale.x;
			object.localToWorld(center.copy(bounds.center));
			ray.closestPointToPoint(center, nearest);
			const along = nearest.distanceTo(ray.origin);

			if (nearest.distanceTo(center) > (landed ? reach : Math.max(reach, TOUCH_REACH))) continue;

			if (!found || along < found.along) found = { part, along };
		}

		return found?.part;
	}

	function touchParts() {
		const touched = hovering && !drag ? partUnderPointer() : undefined;

		if (!drag) canvas.style.cursor = touched ? 'pointer' : 'grab';

		if (playing && touched?.landed === 0) caught ??= touched;
	}

	function pullCaught(elapsed: number) {
		const follow = 1 - Math.exp(-9 * elapsed);
		const path = new Vector3();
		const pull = new Vector3();

		if (caught) {
			path.subVectors(caught.object.position, caught.pull);
			ray.closestPointToPoint(path, pull).sub(path);

			if (!hovering || drag?.moved || caught.landed || pull.length() > LET_GO_REACH)
				caught = undefined;
		}

		for (const part of parts) part.pull.lerp(part === caught ? pull : NO_PULL, follow);
	}

	/** Throws the finished product into the storm, which then builds it again. */
	function burst() {
		if (reducedMotion) return;
		const now = performance.now();
		gust = 1;
		landingOrder(current).forEach((part, index, { length }) => {
			part.move = {
				from: part.landed,
				to: 0,
				start: now + (length - index) * BURST_STAGGER_MS,
				landAgain: now + BURST_MS + index * LAND_STAGGER_MS
			};
		});
		schedule();
	}

	const landingOrder = (product: Product | undefined) =>
		parts
			.filter((part) => part.product === product)
			.sort((a, b) => a.home.y - b.home.y || a.home.z - b.home.z);

	function draw(now: number) {
		frame = 0;
		const elapsed = Math.min(now - lastFrame, 50) / 1000;
		lastFrame = now;

		if (playing) {
			keepUp(elapsed);
			stormTime += elapsed * (1 + gust * 3);
		}

		gust *= Math.exp(-1.6 * elapsed);

		if (!drag) {
			turnSpeed += (TURN_SPRING ** 2 * (turnHome - turn) - 2 * TURN_SPRING * turnSpeed) * elapsed;
			turn += turnSpeed * elapsed;

			if (Math.abs(turnHome - turn) < 0.001 && Math.abs(turnSpeed) < 0.01) {
				turn = turnHome;
				turnSpeed = 0;
			}
		}

		if (playing) {
			touchParts();
			pullCaught(elapsed);
		}

		let moving = turn !== turnHome;

		for (const part of parts) {
			if (part.move) {
				const progress = MathUtils.clamp((now - part.move.start) / MOVE_MS, 0, 1);
				part.landed = MathUtils.lerp(part.move.from, part.move.to, progress);

				if (progress === 1) {
					const { landAgain } = part.move;
					part.move =
						landAgain === undefined ? undefined : { from: part.landed, to: 1, start: landAgain };
				}

				if (part.move) moving = true;
			}

			place(part);
		}

		for (const { ribbon, speed } of ribbons) ribbon.rotation.y = turn - stormTime * speed;
		renderer.render(scene, camera);

		if (playing || moving) schedule();
	}

	/** Trades sharpness for smoothness on GPUs that can't draw every pixel in time. */
	function keepUp(elapsed: number) {
		frameSeconds += (elapsed - frameSeconds) * 0.03;
		const ratio = renderer.getPixelRatio();

		if (frameSeconds < SLOW_FRAME_SECONDS || ratio <= 0.75) return;
		frameSeconds = 0;
		renderer.setPixelRatio(ratio * 0.75);
	}

	function schedule() {
		if (frame || !visible) return;
		frame = requestAnimationFrame(draw);
	}

	function resize() {
		const { clientWidth: width, clientHeight: height } = canvas;

		if (!width || !height) return;
		const size = renderer.getSize(new Vector2());

		if (size.x !== width || size.y !== height) renderer.setSize(width, height, false);
		camera.aspect = width / height;
		const shift = window.innerWidth >= WIDE_SCREEN ? width * 0.215 : 0;
		camera.setViewOffset(width, height, -shift, 0, width, height);
		schedule();
	}

	const resizing = new ResizeObserver(resize);
	resizing.observe(canvas);

	const seeing = new IntersectionObserver(([entry]) => {
		visible = entry.isIntersecting;
		schedule();
	});

	seeing.observe(canvas);

	const aim = (event: PointerEvent) => {
		const { left, top, width, height } = canvas.getBoundingClientRect();
		pointer.set(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2);
		caster.setFromCamera(pointer, camera);
	};

	canvas.addEventListener('pointerdown', (event) => {
		if (event.button !== 0 || !event.isPrimary) return;
		aim(event);
		const { pointerId: id, clientX: x, timeStamp: time } = event;
		drag = { id, startX: x, x, time, moved: false };
		onHold(true);
		turnSpeed = 0;
		canvas.setPointerCapture(id);
	});

	canvas.addEventListener('pointermove', (event) => {
		aim(event);
		hovering = event.pointerType === 'mouse';

		if (!drag) {
			touchParts();

			return;
		}

		if (event.pointerId !== drag.id) return;

		if (!drag.moved) {
			if (Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD) return;
			drag.moved = true;
			drag.x = event.clientX;
			canvas.style.cursor = 'grabbing';
		}

		const turned = (event.clientX - drag.x) * DRAG_RADIANS_PER_PIXEL;
		const seconds = Math.max(event.timeStamp - drag.time, 1) / 1000;
		turn += turned;
		turnSpeed = turnSpeed * 0.6 + (turned / seconds) * 0.4;
		drag.x = event.clientX;
		drag.time = event.timeStamp;
		schedule();
	});

	canvas.addEventListener('pointerup', (event) => {
		if (event.pointerId !== drag?.id) return;
		const { moved, time } = drag;
		drag = undefined;
		onHold(false);
		canvas.style.cursor = 'grab';

		if (moved) {
			const held = event.timeStamp - time > 80;
			turnSpeed =
				held || reducedMotion ? 0 : MathUtils.clamp(turnSpeed, -MAX_TURN_SPEED, MAX_TURN_SPEED);
			turnHome = reducedMotion ? turn : nearestFront(turn + (turnSpeed * 2) / TURN_SPRING);
			schedule();

			return;
		}

		const part = caught ?? partUnderPointer();

		if (!part) return;

		if (part.product === current) burst();
		else onPick(part.product);
	});

	canvas.addEventListener('pointercancel', () => {
		drag = undefined;
		onHold(false);
		canvas.style.cursor = 'grab';
	});

	canvas.addEventListener('webglcontextlost', () => onDrawable(false));

	canvas.addEventListener('webglcontextrestored', () => {
		// Three.js restores everything except what was rendered to a texture.
		lightRoom();
		onDrawable(true);
	});

	canvas.addEventListener('pointerleave', () => {
		hovering = false;
	});

	return {
		show(product) {
			if (product === current) return;
			const now = performance.now();
			const leaving = landingOrder(current);
			const arriving = landingOrder(product);

			for (const [group, to, delay, stagger] of [
				[leaving.reverse(), 0, 0, LIFT_STAGGER_MS],
				[arriving, 1, current ? LAND_DELAY_MS : 0, LAND_STAGGER_MS]
			] as const) {
				group.forEach((part, index) => {
					if (reducedMotion || !current) part.landed = to;
					else part.move = { from: part.landed, to, start: now + delay + index * stagger };
				});
			}

			turnHome = nearestFront(turn);

			if (reducedMotion) turn = turnHome;
			current = product;
			schedule();
		},
		setPlaying(next) {
			playing = next;

			if (!playing) caught = undefined;
			schedule();
		},
		dispose() {
			cancelAnimationFrame(frame);
			resizing.disconnect();
			seeing.disconnect();
			renderer.dispose();
		}
	};
}
