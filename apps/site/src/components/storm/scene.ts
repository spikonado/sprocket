import {
	Box3,
	BoxGeometry,
	BufferGeometry,
	CanvasTexture,
	CircleGeometry,
	Color,
	CylinderGeometry,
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
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
	PRODUCTS,
	type Product,
	type StormAssets,
	type StormCommand,
	type StormReply,
	type StormPointer,
	type StormStart,
	type StormView
} from '@/components/storm/protocol';

interface Part {
	object: Object3D;
	product: Product;
	home: Vector3;
	bounds: Sphere;
	/** How far the pointer has pulled it out of its path. */
	pull: Vector3;
	/** When it lands, from the bottom of the product up. In the arm, also how many joints move it. */
	layer: number;
	storm: { height: number; angle: number; speed: number; scale: number; tumble: Vector3 };
	/** Whether it circles the storm even while another product is shown. */
	drifts: boolean;
	/** 0 out of sight, 1 full size in the storm. */
	presence: number;
	/** 0 in the storm, 1 in the finished product. */
	landed: number;
	move?: { from: number; to: number; start: number; landAgain?: number };
}

interface Pose {
	scale: number;
	y: number;
	tilt: Euler;
	yaw: number;
	/** How a product with parts inside leans towards the camera until its last part closes it. */
	open?: { y: number; tilt: Euler; layerPauseMs: number };
}

const POSES: Record<Product, Pose> = {
	robot: {
		scale: 1.12,
		y: 0.16,
		tilt: new Euler(0.1, 0, 0),
		yaw: 0.55,
		open: { y: 0.75, tilt: new Euler(0.8, 0, 0), layerPauseMs: 850 }
	},
	arm: { scale: 0.8, y: 0.12, tilt: new Euler(), yaw: -0.3 },
	watch: {
		scale: 0.95,
		y: 1.2,
		tilt: new Euler(0.75, 0, 0),
		yaw: -0.35,
		open: { y: 1.2, tilt: new Euler(1, 0, 0), layerPauseMs: 560 }
	},
	board: { scale: 1.06, y: 1.08, tilt: new Euler(1.02, 0, -0.42, 'ZXY'), yaw: -0.2 },
	game: { scale: 1, y: 1.05, tilt: new Euler(0.92, 0, 0), yaw: 0.3 },
	app: { scale: 0.76, y: 1.05, tilt: new Euler(), yaw: -0.42 }
};

const MOVE_MS = 850;
const APPEAR_SECONDS = 0.35;
const VANISH_SECONDS = 0.6;
const LIFT_STAGGER_MS = 22;
const LAND_STAGGER_MS = 60;
const LAND_DELAY_MS = 380;
const FIRST_LAND_DELAY_MS = 900;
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
const VIEW_HEIGHT = 6;
const CAMERA_DISTANCE = 13;
const RIBBONS = 14;
const SPIN_UP_SECONDS = 1.6;

/** The arm's joints that sway while it stands finished, each turning every part past it. */
const ARM_SWAY = [
	{ joint: 1, axis: new Vector3(0, 1, 0), at: new Vector3(-1.2, 0.48, 0), reach: 0.42, pace: 0.62 },
	{ joint: 2, axis: new Vector3(0, 0, 1), at: new Vector3(-1.2, 1.25, 0), reach: 0.09, pace: 0.9 },
	{
		joint: 4,
		axis: new Vector3(0, 0, 1),
		at: new Vector3(-1.52, 2.77, 0),
		reach: 0.17,
		pace: 1.13
	},
	{ joint: 6, axis: new Vector3(0, 0, 1), at: new Vector3(0.11, 2.3, 0), reach: 0.34, pace: 1.7 }
];

/** A position from a real game, so the discs stand where play would leave them. */
const OTHELLO = [
	'........',
	'.wwwb...',
	'.wwbbbb.',
	'.w.bb.b.',
	'..bbbbw.',
	'..w.b...',
	'....b...',
	'........'
];

const OTHELLO_CELL = 0.36;

const SLOW_FRAME_SECONDS = 1 / 45;

/** Below the 30 fps that browsers cap pages at to save power, where drawing less wouldn't help. */
const VERY_SLOW_FRAME_SECONDS = 1 / 27;

/** How long the page can go without sending a frame before the worker draws its own. */
const PAGE_STALL_MS = 50;

/** The parts that keep the storm alive, from the bottom up. The rest appear when their product is built. */
const DRIFTING = [
	'game_8',
	'robot_0_wheel1',
	'watch_5_crown',
	'arm_2_shell',
	'board_part0',
	'app_5',
	'watch_2_neural',
	'robot_3_lidar',
	'game_12',
	'arm_4_servo',
	'watch_7_bezel',
	'robot_0_motor0',
	'app_7',
	'arm_7_tool',
	'game_20',
	'watch_4_mainboard',
	'robot_0_wheel2',
	'board_part2',
	'arm_5_shell',
	'watch_6_display'
];

/** Keeps drifting parts above the finished products. */
const DRIFT_FLOOR = 0.42;

/** Shared by the drifting parts, so they never bunch up on one side. */
const DRIFT_SPEED = 0.65;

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

/** An Othello board in four quarters, with its discs. */
function othelloParts(): { object: Mesh; home: Vector3 }[] {
	const cell = 64;
	const canvas = new OffscreenCanvas(cell * 4, cell * 4);
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#154d31';
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.fillStyle = '#1f7a4d';

	for (let i = 0; i < 16; i++)
		context.fillRect((i % 4) * cell + 2, Math.floor(i / 4) * cell + 2, cell - 4, cell - 4);

	const felt = new CanvasTexture(canvas);
	felt.colorSpace = SRGBColorSpace;
	felt.anisotropy = 8;
	const quarter = OTHELLO_CELL * 4;

	const quarters = [-1, 1].flatMap((x) =>
		[-1, 1].map((z) => ({
			object: texturedBox([quarter, 0.12, quarter], TOP, felt, '#3b2a1e'),
			home: new Vector3((x * quarter) / 2, 0, (z * quarter) / 2)
		}))
	);

	const disc = (top: string, bottom: string) => {
		const halves = [top, bottom].map((color, i) => {
			const half = new CylinderGeometry(0.145, 0.145, 0.03, 28);
			half.translate(0, i ? -0.015 : 0.015, 0);
			const { count } = half.getAttribute('position');
			const { r, g, b } = new Color(color);
			const colors = Array.from({ length: count }, () => [r, g, b]).flat();

			return half.setAttribute('color', new Float32BufferAttribute(colors, 3));
		});

		return mergeGeometries(halves);
	};

	const enamel = new MeshStandardMaterial({ vertexColors: true, roughness: 0.35 });
	const discs = { b: disc('#14171c', '#f6f3ec'), w: disc('#f6f3ec', '#14171c') };

	return [
		...quarters,
		...OTHELLO.flatMap((row, z) =>
			[...row].flatMap((color, x) =>
				color === 'b' || color === 'w'
					? {
							object: new Mesh(discs[color], enamel),
							home: new Vector3((x - 3.5) * OTHELLO_CELL, 0.09, (z - 3.5) * OTHELLO_CELL)
						}
					: []
			)
		)
	];
}

/** The Sprocket screenshot, cut into the panels its interface is made of. */
function appPanels(
	screenshot: Texture,
	{ width, height }: StormAssets['app']
): { object: Mesh; home: Vector3 }[] {
	const scale = 3.6 / width;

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

async function loadTexture(url: string) {
	const image = await new ImageBitmapLoader()
		.setOptions({ imageOrientation: 'flipY' })
		.loadAsync(url);

	const texture = new Texture(image);
	texture.needsUpdate = true;
	texture.colorSpace = SRGBColorSpace;
	texture.anisotropy = 8;

	return texture;
}

export async function loadStorm({
	parts,
	controllerTop,
	devboardTop,
	watchDial,
	app
}: StormAssets) {
	const [model, controller, devboard, dial, screenshot] = await Promise.all([
		new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(parts),
		loadTexture(controllerTop),
		loadTexture(devboardTop),
		loadTexture(watchDial),
		loadTexture(app.src)
	]);

	return { model, controller, devboard, dial, panels: appPanels(screenshot, app) };
}

export async function createStorm(
	canvas: OffscreenCanvas,
	loading: ReturnType<typeof loadStorm>,
	{ view, pixelRatio, product, reducedMotion }: StormStart,
	emit: (event: StormReply) => void
) {
	const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
	renderer.toneMapping = NeutralToneMapping;
	renderer.toneMappingExposure = 1.05;
	renderer.shadowMap.enabled = true;
	renderer.setPixelRatio(pixelRatio);
	renderer.setSize(view.width, view.height, false);
	renderer.debug.checkShaderErrors = import.meta.env.DEV;

	const { model, controller, devboard, dial, panels } = await loading;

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

	const addPart = (object: Object3D, name: string, product: Product, home: Vector3, layer = 0) => {
		const box = new Box3().setFromObject(object);
		const extent = box.getSize(new Vector3());
		const size = 0.4 + random() * 0.3;
		const drift = DRIFTING.indexOf(name);
		const drifts = drift >= 0;

		const height = drifts
			? MathUtils.lerp(DRIFT_FLOOR, 1, drift / DRIFTING.length)
			: 0.3 + 0.7 * random();

		parts.push({
			object,
			product,
			home,
			layer,
			bounds: box.getBoundingSphere(new Sphere()),
			pull: new Vector3(),
			landed: 0,
			drifts,
			presence: Number(drifts),
			storm: {
				height,
				speed: drifts ? DRIFT_SPEED : funnelSpeed(height),
				angle: drifts ? drift * 2.4 : random() * FULL_TURN,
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
		const [name, layer] = node.name.split('_');
		const product = PRODUCTS.find((id) => id === name);

		if (!product) throw new Error(`Unknown storm product in ${node.name}.`);

		// Meshopt quantization leaves its dequantizing scale on the node, so wrap it.
		const holder = new Group();
		const home = node.position.clone();
		node.position.set(0, 0, 0);
		holder.add(node);

		if (node.name === 'robot_1_urc') {
			const substrate = texturedBox([1.1, 0.016, 0.9], TOP, controller, '#b3201a');
			substrate.position.set(-0.15, 0.488, 0).sub(home);
			holder.add(substrate);
		}

		if (node.name === 'watch_6_display') {
			const face = new Mesh(
				new CircleGeometry(0.66, 64),
				new MeshStandardMaterial({ map: dial, roughness: 0.35 })
			);

			face.rotation.x = -Math.PI / 2;
			face.position.y = new Box3().setFromObject(node).max.y + 0.004;
			holder.add(face);
		}

		addPart(holder, node.name, product, home, Number(layer) || 0);
	}

	addPart(
		texturedBox([0.728, 0.04, 2.041], TOP, devboard, '#2f6b4a'),
		'board_substrate',
		'board',
		new Vector3(0, 0.02, 0)
	);

	othelloParts().forEach(({ object, home }, i) => addPart(object, `game_${i}`, 'game', home));

	panels.forEach(({ object, home }, i) => addPart(object, `app_${i}`, 'app', home));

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
	// Uploads every part now, so none of them stalls the storm when it first appears.
	renderer.render(scene, camera);
	renderer.shadowMap.autoUpdate = false;

	let current: Product | undefined;
	let playing = !reducedMotion;
	let visible = true;
	let frame = 0;
	let lastFrame = 0;
	let lastPageFrame = -Infinity;
	let shadowsDue = true;
	let built = false;
	let frameSeconds = 0;
	/** Milliseconds spent drawing, so parts wait for a visitor who scrolls away. */
	let clock = 0;
	let stormTime = 0;
	/** Rises from 0 to 1, so the storm starts from the poster's still frame. */
	let spinUp = 0;
	let gust = 0;
	let turn = 0;
	let turnSpeed = 0;
	/** The turn the storm springs to, which shows the product from the front. */
	let turnHome = 0;
	let announced = false;
	let drag: { id: number; x: number; time: number; moved: boolean } | undefined;
	let hovering = false;
	/** The loose part that sticks to the pointer until its path leads too far away. */
	let caught: Part | undefined;

	const pointer = new Vector2();
	const caster = new Raycaster();
	const { ray } = caster;

	const landedRotation = new Quaternion();
	const tiltRotation = new Quaternion();
	const openRotation = new Quaternion();
	const stormRotation = new Quaternion();
	const upright = new Vector3(0, 1, 0);
	const landing = new Vector3();
	const swayed = new Quaternion();
	const swing = new Quaternion();
	const spin = new Euler();

	/** Turns an arm part's place around each joint before it, starting from the farthest. */
	function sway(part: Part) {
		for (const { joint, axis, at, reach, pace } of ARM_SWAY.toReversed()) {
			if (part.layer < joint) continue;
			swing.setFromAxisAngle(axis, Math.sin(stormTime * pace) * reach);
			landing.sub(at).applyQuaternion(swing).add(at);
			swayed.premultiply(swing);
		}
	}

	const landingOrder = (product: Product | undefined) =>
		parts
			.filter((part) => part.product === product)
			.sort((a, b) => a.layer - b.layer || a.home.y - b.home.y || a.home.z - b.home.z);

	const builds = PRODUCTS.map((product) => ({
		pose: POSES[product],
		parts: landingOrder(product),
		y: 0,
		rotation: new Quaternion()
	}));

	type Build = (typeof builds)[number];

	function poseBuild(build: Build) {
		const { y, tilt, yaw, open } = build.pose;
		build.y = y;
		tiltRotation.setFromEuler(tilt);

		if (open) {
			const closed = ease(build.parts.at(-1)!.landed);
			build.y = MathUtils.lerp(open.y, y, closed);
			tiltRotation.slerp(openRotation.setFromEuler(open.tilt), 1 - closed);
		}

		build.rotation
			.setFromAxisAngle(upright, yaw + Math.sin(stormTime * 0.45) * 0.22 + turn)
			.multiply(tiltRotation);
	}

	function place(part: Part, build: Build) {
		const { object, storm, landed, product, home } = part;
		const { scale } = build.pose;
		landing.copy(home);
		swayed.identity();

		if (product === 'arm') sway(part);
		landing.multiplyScalar(scale).applyQuaternion(build.rotation);
		landing.y += build.y;

		const angle = storm.angle + stormTime * storm.speed - turn;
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
		object.quaternion
			.copy(stormRotation.setFromEuler(spin))
			.slerp(landedRotation.multiplyQuaternions(build.rotation, swayed), across);
		object.scale.setScalar(MathUtils.lerp(storm.scale * ease(part.presence), scale, across));
		object.visible = part.presence > 0 || landed > 0;
	}

	function partUnderPointer() {
		const center = new Vector3();
		const nearest = new Vector3();
		let found: { part: Part; along: number } | undefined;

		for (const part of parts) {
			const { object, bounds, landed } = part;

			if (!object.visible) continue;
			const reach = bounds.radius * object.scale.x;
			object.localToWorld(center.copy(bounds.center));
			ray.closestPointToPoint(center, nearest);
			const along = nearest.distanceTo(ray.origin);

			if (nearest.distanceTo(center) > (landed ? reach : Math.max(reach, TOUCH_REACH))) continue;

			if (!found || along < found.along) found = { part, along };
		}

		return found?.part;
	}

	let cursor = 'grab';

	function point(next: string) {
		if (next === cursor) return;
		cursor = next;
		emit({ type: 'cursor', cursor });
	}

	function touchParts() {
		const touched = hovering && !drag ? partUnderPointer() : undefined;

		if (!drag) point(touched ? 'pointer' : 'grab');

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
		gust = 1;
		const order = landingOrder(current);
		const times = landingTimes(order, clock + BURST_MS);
		order.forEach((part, index) => {
			part.move = {
				from: part.landed,
				to: 0,
				start: clock + (order.length - index) * BURST_STAGGER_MS,
				landAgain: times[index]
			};
		});
		announceBuilt(false);
		schedule();
	}

	/** Lands the parts in order, pausing between layers so each one shows before the next covers it. */
	function landingTimes(order: Part[], start: number) {
		let time = start;

		return order.map((part, index) => {
			const nextLayer = index > 0 && part.layer !== order[index - 1].layer;
			const pause = nextLayer && POSES[part.product].open?.layerPauseMs;
			time += pause || LAND_STAGGER_MS;

			return time;
		});
	}

	function announceBuilt(next: boolean) {
		if (next === built) return;
		built = next;
		emit({ type: 'built', built });
	}

	function draw(now: number) {
		frame = 0;
		const elapsed = MathUtils.clamp(now - lastFrame, 0, 50) / 1000;
		lastFrame = now;
		clock += elapsed * 1000;

		if (playing) {
			// Asks before drawing, so the page's answer arrives in time for its next frame.
			schedule();
			keepUp(elapsed);
			spinUp = Math.min(1, spinUp + elapsed / SPIN_UP_SECONDS);
			stormTime += elapsed * (spinUp ** 2 + gust * 3);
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
		let partsMoving = false;

		for (const part of parts) {
			if (part.move) {
				const progress = MathUtils.clamp((clock - part.move.start) / MOVE_MS, 0, 1);
				part.landed = MathUtils.lerp(part.move.from, part.move.to, progress);

				if (progress === 1) {
					const { landAgain } = part.move;
					part.move =
						landAgain === undefined ? undefined : { from: part.landed, to: 1, start: landAgain };
				}

				if (part.move) partsMoving = true;
			}

			const needed = part.drifts || part.product === current || part.landed > 0;

			if (part.presence !== Number(needed)) {
				const step = needed ? elapsed / APPEAR_SECONDS : -elapsed / VANISH_SECONDS;
				part.presence = reducedMotion
					? Number(needed)
					: MathUtils.clamp(part.presence + step, 0, 1);
				moving = true;
			}
		}

		moving ||= partsMoving;

		for (const build of builds) {
			poseBuild(build);

			for (const part of build.parts) place(part, build);
		}

		for (const { ribbon, speed } of ribbons) ribbon.rotation.y = turn - stormTime * speed;
		// Moving shadows are soft enough to redraw on every other frame.
		renderer.shadowMap.needsUpdate = shadowsDue || !(playing || moving);
		shadowsDue = !shadowsDue;
		renderer.render(scene, camera);

		if (!partsMoving) announceBuilt(true);

		if (!announced) {
			announced = true;
			// This frame reaches the screen before the next one, so the page never swaps in an empty canvas.
			requestAnimationFrame(() => emit({ type: 'drawable', drawable: true }));
		}

		if (playing || moving) schedule();
	}

	/** Trades sharpness for smoothness on GPUs that can't draw every pixel in time. */
	function keepUp(elapsed: number) {
		frameSeconds += (elapsed - frameSeconds) * 0.03;
		const ratio = renderer.getPixelRatio();

		const lowest = frameSeconds > VERY_SLOW_FRAME_SECONDS ? 0.75 : 1;

		if (frameSeconds < SLOW_FRAME_SECONDS || ratio <= lowest) return;
		frameSeconds = 0;
		renderer.setPixelRatio(Math.max(ratio * 0.75, lowest));
	}

	function schedule() {
		if (frame || !visible) return;
		frame = requestAnimationFrame(drawUnlessPageDoes);
		emit({ type: 'frame' });
	}

	function drawUnlessPageDoes(now: number) {
		frame = 0;

		if (now - lastPageFrame < PAGE_STALL_MS) frame = requestAnimationFrame(drawUnlessPageDoes);
		else draw(now);
	}

	function drawPageFrame(time: number) {
		lastPageFrame = time - performance.timeOrigin;

		if (!frame) return;
		cancelAnimationFrame(frame);
		draw(lastPageFrame);
	}

	function resize(next: StormView) {
		view = next;
		const { width, height, centerOffset } = view;
		const size = renderer.getSize(new Vector2());

		if (size.x !== width || size.y !== height) renderer.setSize(width, height, false);
		camera.aspect = width / height;
		camera.setViewOffset(width, height, -centerOffset, 0, width, height);
		schedule();
	}

	const aim = ({ x, y }: StormPointer) => {
		pointer.set((x / view.width) * 2 - 1, 1 - (y / view.height) * 2);
		caster.setFromCamera(pointer, camera);
	};

	const hold = (held: boolean) => emit({ type: 'hold', held });

	const pointers = {
		down(event: StormPointer) {
			aim(event);
			const { id, x, time } = event;
			drag = { id, x, time, moved: false };
			hold(true);
			turnSpeed = 0;
		},
		move(event: StormPointer) {
			aim(event);
			hovering = event.mouse;

			if (!drag) return touchParts();

			if (event.id !== drag.id) return;

			if (!drag.moved) {
				if (Math.abs(event.x - drag.x) < DRAG_THRESHOLD) return;
				drag.moved = true;
				point('grabbing');
			}

			const turned = (event.x - drag.x) * DRAG_RADIANS_PER_PIXEL;
			const seconds = Math.max(event.time - drag.time, 1) / 1000;
			turn += turned;
			turnSpeed = turnSpeed * 0.6 + (turned / seconds) * 0.4;
			drag.x = event.x;
			drag.time = event.time;
			schedule();
		},
		up(event: StormPointer) {
			if (event.id !== drag?.id) return;
			const { moved, time } = drag;
			drag = undefined;
			hold(false);
			point('grab');

			if (moved) {
				const held = event.time - time > 80;
				turnSpeed =
					held || reducedMotion ? 0 : MathUtils.clamp(turnSpeed, -MAX_TURN_SPEED, MAX_TURN_SPEED);
				turnHome = reducedMotion ? turn : nearestFront(turn + (turnSpeed * 2) / TURN_SPRING);
				schedule();

				return;
			}

			const part = caught ?? partUnderPointer();

			if (!part) return;

			if (part.product === current) burst();
			else emit({ type: 'pick', product: part.product });
		},
		cancel() {
			drag = undefined;
			hold(false);
			point('grab');
		},
		leave() {
			hovering = false;
		}
	};

	canvas.addEventListener('webglcontextlost', () => emit({ type: 'drawable', drawable: false }));

	canvas.addEventListener('webglcontextrestored', () => {
		// Three.js restores everything except what was rendered to a texture.
		lightRoom();
		announced = false;
		schedule();
	});

	function show(product: Product) {
		if (product === current) return;
		const arriving = landingOrder(product);

		if (reducedMotion) {
			for (const part of parts) part.landed = Number(part.product === product);
		} else {
			landingOrder(current)
				.reverse()
				.forEach((part, index) => {
					part.move = { from: part.landed, to: 0, start: clock + index * LIFT_STAGGER_MS };
				});

			// The poster shows the first product with only its bottom layer in place.
			const waiting = current ? arriving : arriving.filter(({ layer }) => layer > 0);
			const times = landingTimes(waiting, clock + (current ? LAND_DELAY_MS : FIRST_LAND_DELAY_MS));

			if (!current) for (const part of arriving) part.landed = Number(part.layer === 0);
			waiting.forEach((part, index) => {
				part.move = { from: part.landed, to: 1, start: times[index] };
			});
			announceBuilt(false);
		}

		turnHome = nearestFront(turn);

		if (reducedMotion) turn = turnHome;
		current = product;
		schedule();
	}

	show(product);
	resize(view);

	return (command: StormCommand) => {
		if (command.type === 'show') show(command.product);
		else if (command.type === 'frame') drawPageFrame(command.time);
		else if (command.type === 'play') {
			playing = command.playing;

			if (!playing) caught = undefined;
			schedule();
		} else if (command.type === 'resize') resize(command.view);
		else if (command.type === 'visible') {
			visible = command.visible;
			schedule();
		} else pointers[command.phase](command.pointer);
	};
}
