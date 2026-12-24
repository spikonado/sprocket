const LAPS_PER_SECOND = 0.035;
const CLIMB_SECONDS = 48;
const FLATTEN = 0.17;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const RIBBONS = 14;
const RIBBON_STEPS = 56;

const smoothstep = (from: number, to: number, value: number) => {
	const t = Math.min(1, Math.max(0, (value - from) / (to - from)));

	return t * t * (3 - 2 * t);
};

const loadImage = async (src: string) => {
	const image = new Image();
	image.src = src;
	await image.decode();

	return image;
};

export async function startProjectStorm(canvas: HTMLCanvasElement, sources: string[]) {
	const context = canvas.getContext('2d');

	if (!context) return;

	const images = await Promise.all(sources.map(loadImage));

	let width = 0;
	let height = 0;
	let time = 0;
	let lastFrame = 0;
	let frame = 0;
	let visible = false;
	let playing = false;

	/** `rise` is 0 where the storm touches the demo and 1 at its rim. */
	function funnelPoint(rise: number, angle: number) {
		const radius = 10 + Math.min(width * 0.43, 610) * rise ** 1.35;

		return {
			x: width / 2 + Math.cos(angle) * radius,
			y: height * (1 - 0.76 * rise) + Math.sin(angle) * radius * FLATTEN
		};
	}

	const drawRibbons = (front: boolean) => {
		context.fillStyle = front ? '#ffffff' : 'rgb(255 255 255 / 0.6)';

		for (let ribbon = 0; ribbon < RIBBONS; ribbon++) {
			const base = (ribbon + 0.5) / RIBBONS;
			const start = ribbon * GOLDEN_ANGLE + time * (1.5 - 0.9 * base);
			const sweep = 2 + (ribbon % 4) * 0.45;
			const thickness = (4 + 9 * base) * Math.min(1, width / 900 + 0.3);
			let run: { x: number; y: number; half: number }[] = [];

			const fillRun = () => {
				const outline = [
					...run.map(({ x, y, half }) => ({ x, y: y - half })),
					...run.toReversed().map(({ x, y, half }) => ({ x, y: y + half }))
				];

				context.beginPath();
				outline.forEach(({ x, y }) => context.lineTo(x, y));
				context.fill();
				run = [];
			};

			for (let step = 0; step <= RIBBON_STEPS; step++) {
				const along = step / RIBBON_STEPS;
				const angle = start + sweep * along;

				if (Math.sin(angle) >= 0 === front) {
					const half = (thickness * Math.sin(Math.PI * along) ** 0.7) / 2;
					run.push({ ...funnelPoint(base + 0.05 * along, angle), half });
				} else fillRun();
			}

			fillRun();
		}
	};

	const drawProjects = (front: boolean) => {
		const projects = images
			.map((image, index) => {
				const rise = (index / images.length + time / CLIMB_SECONDS) % 1;
				const angle = index * GOLDEN_ANGLE + time * LAPS_PER_SECOND * Math.PI * 2;

				return { image, index, rise, angle, depth: Math.sin(angle) };
			})
			.filter(({ depth }) => depth >= 0 === front)
			.sort((a, b) => a.depth - b.depth);

		for (const { image, index, rise, angle, depth } of projects) {
			const { x, y } = funnelPoint(rise, angle);

			const size =
				Math.min(190, 70 + width * 0.09) * smoothstep(0.02, 0.6, rise) * (0.86 + 0.18 * depth);

			const scale = size / Math.max(image.width, image.height);
			context.save();
			context.globalAlpha = 1 - smoothstep(0.93, 1, rise);
			context.translate(x, y);
			context.rotate(Math.sin(time * 0.5 + index * 2) * 0.16);
			context.scale(scale, scale);
			context.drawImage(image, -image.width / 2, -image.height / 2);
			context.restore();
		}
	};

	const draw = (now: number) => {
		frame = 0;

		if (playing) time += Math.min(now - lastFrame, 50) / 1000;
		lastFrame = now;

		context.clearRect(0, 0, width, height);

		for (const front of [false, true]) {
			drawRibbons(front);
			drawProjects(front);
		}

		if (playing) schedule();
	};

	function schedule() {
		if (visible && !frame) frame = requestAnimationFrame(draw);
	}

	new ResizeObserver(() => {
		const density = Math.min(window.devicePixelRatio, 2);
		width = canvas.clientWidth;
		height = canvas.clientHeight;
		canvas.width = width * density;
		canvas.height = height * density;
		context.scale(density, density);
		schedule();
	}).observe(canvas);

	new IntersectionObserver(([entry]) => {
		visible = entry.isIntersecting;
		schedule();
	}).observe(canvas);

	return (next: boolean) => {
		playing = next;
		schedule();
	};
}
