import { useEffect, useRef, useState } from 'react';
import type {
	PointerPhase,
	Product,
	StormEvent,
	StormReply,
	StormView
} from '@/components/storm/protocol';
import type { ResponsiveImage } from '@/lib/responsive-image';
import { captureException, track } from '@/lib/analytics/client';
import { SPROCKET_GITHUB_URL } from '@/lib/sprocket-releases';

const products: { id: Product; label: string; credit: string; by: string; href: string }[] = [
	{
		id: 'robot',
		label: 'Robot',
		credit: 'VarioBot',
		by: 'our open source robot',
		href: 'https://github.com/spikonado/variobot'
	},
	{
		id: 'arm',
		label: 'Arm',
		credit: 'Seven-axis robot arm',
		by: 'designed by Sprocket',
		href: '#demo'
	},
	{
		id: 'watch',
		label: 'Watch',
		credit: 'Meridian One',
		by: 'designed with Sprocket',
		href: '#projects'
	},
	{
		id: 'board',
		label: 'PCB',
		credit: 'RP2350 dev board',
		by: 'designed by Sprocket',
		href: 'https://pcb-bench.vercel.app/runs/rp2350-devboard/sprocket--opus-5.5'
	},
	{
		id: 'game',
		label: 'Game',
		credit: 'Othello',
		by: 'built with Sprocket',
		href: 'https://github.com/Amronos/othello'
	},
	{
		id: 'app',
		label: 'App',
		credit: 'Sprocket',
		by: 'built with Sprocket',
		href: SPROCKET_GITHUB_URL
	}
];

const ADMIRE_MS = 3500;
const MAX_PIXEL_RATIO = 1.5;

const POINTER_EVENTS = [
	['pointerdown', 'down'],
	['pointermove', 'move'],
	['pointerup', 'up'],
	['pointercancel', 'cancel'],
	['pointerleave', 'leave']
] as const satisfies [keyof HTMLElementEventMap, PointerPhase][];

function viewOf(canvas: HTMLCanvasElement): StormView {
	return {
		width: canvas.clientWidth,
		height: canvas.clientHeight,
		centerOffset:
			parseFloat(getComputedStyle(canvas).getPropertyValue('--storm-offset')) * canvas.clientWidth
	};
}

type StormClient = typeof import('@/components/storm/client');

/** Hands the canvas to the worker and passes on what happens to it. */
function connect(
	{ stormWorker, tellStorm }: StormClient,
	canvas: HTMLCanvasElement,
	reducedMotion: boolean,
	onEvent: (event: StormEvent) => void
) {
	const offscreen = canvas.transferControlToOffscreen();
	const listening = new AbortController();
	const { signal } = listening;

	let frame = 0;

	stormWorker.addEventListener(
		'message',
		({ data }: MessageEvent<StormReply>) => {
			if (data.type !== 'frame') return onEvent(data);

			// Firefox draws at most 60 frames a second in a worker, so the page's faster frames drive it.
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame((time) =>
				tellStorm({ type: 'frame', time: performance.timeOrigin + time })
			);
		},
		{ signal }
	);

	stormWorker.addEventListener('error', ({ message }) => onEvent({ type: 'failed', message }), {
		signal
	});

	tellStorm(
		{
			type: 'start',
			canvas: offscreen,
			view: viewOf(canvas),
			pixelRatio: Math.min(devicePixelRatio, MAX_PIXEL_RATIO),
			product: products[0].id,
			reducedMotion
		},
		[offscreen]
	);

	const resizing = new ResizeObserver(() => {
		if (canvas.clientWidth) tellStorm({ type: 'resize', view: viewOf(canvas) });
	});

	resizing.observe(canvas);

	const seeing = new IntersectionObserver(([entry]) =>
		tellStorm({ type: 'visible', visible: entry.isIntersecting })
	);

	seeing.observe(canvas);

	for (const [name, phase] of POINTER_EVENTS) {
		canvas.addEventListener(
			name,
			(event) => {
				if (phase === 'down') {
					if (event.button !== 0 || !event.isPrimary) return;
					canvas.setPointerCapture(event.pointerId);
				}

				tellStorm({
					type: 'pointer',
					phase,
					pointer: {
						id: event.pointerId,
						x: event.offsetX,
						y: event.offsetY,
						time: event.timeStamp,
						mouse: event.pointerType === 'mouse'
					}
				});
			},
			{ signal }
		);
	}

	return () => {
		listening.abort();
		cancelAnimationFrame(frame);
		resizing.disconnect();
		seeing.disconnect();
		stormWorker.terminate();
	};
}

/** The poster's rendered width, which the hero's CSS derives from its height. */
const POSTER_SIZES =
	'(min-width: 64rem) calc((clamp(42rem, 100vh - 2rem, 60rem) - 2.5rem) * 1.24), 615px';

export default function StormHero({ poster }: { poster: ResponsiveImage }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const client = useRef<StormClient>(undefined);
	const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
	const [product, setProduct] = useState<Product>(products[0].id);
	const [playing, setPlaying] = useState(true);
	const [built, setBuilt] = useState(false);
	const [held, setHeld] = useState(false);

	const pick = (next: Product) => {
		setProduct(next);
		track('storm_product_picked', { product: next }, canvas.current ?? undefined);
	};

	const shown = products.find(({ id }) => id === product)!;

	useEffect(() => {
		let disconnect: (() => void) | undefined;
		let cancelled = false;

		const fail = (cause: unknown) => {
			setStatus('failed');
			captureException(cause, 'storm_scene');
		};

		const onEvent = (event: StormEvent) => {
			if (event.type === 'drawable') setStatus(event.drawable ? 'ready' : 'loading');
			else if (event.type === 'built') setBuilt(event.built);
			else if (event.type === 'pick') pick(event.product);
			else if (event.type === 'hold') setHeld(event.held);
			else if (event.type === 'cursor') canvas.current!.style.cursor = event.cursor;
			else fail(new Error(event.message));
		};

		const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

		if (reducedMotion) setPlaying(false);

		void import('@/components/storm/client')
			.then((loaded) => {
				if (cancelled) return;
				disconnect = connect(loaded, canvas.current!, reducedMotion, onEvent);
				client.current = loaded;
			})
			.catch(fail);

		return () => {
			cancelled = true;
			disconnect?.();
		};
	}, []);

	useEffect(() => {
		if (status === 'ready') client.current?.tellStorm({ type: 'show', product });
	}, [status, product]);

	useEffect(() => {
		if (status === 'ready') client.current?.tellStorm({ type: 'play', playing });
	}, [status, playing]);

	useEffect(() => {
		if (status !== 'ready' || !playing || held || !built) return;

		const timer = setTimeout(() => {
			const next = products.findIndex(({ id }) => id === product) + 1;
			setProduct(products[next % products.length].id);
		}, ADMIRE_MS);

		return () => clearTimeout(timer);
	}, [status, playing, held, built, product]);

	return (
		<div className="storm" data-status={status}>
			<img
				src={poster.src}
				srcSet={poster.srcSet}
				sizes={POSTER_SIZES}
				width={poster.width}
				height={poster.height}
				alt=""
				fetchPriority="high"
				decoding="sync"
			/>
			{status !== 'failed' && (
				<>
					<canvas ref={canvas} aria-hidden="true" />
					<div className="storm-controls">
						<div className="flex items-center gap-2">
							<fieldset className="bg-surface flex rounded-full p-1">
								<legend className="sr-only">Build a</legend>
								{products.map(({ id, label }) => (
									<label key={id} className="cursor-pointer">
										<input
											type="radio"
											name="storm-product"
											value={id}
											checked={product === id}
											onChange={() => pick(id)}
											className="peer sr-only"
										/>
										<span className="peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:outline-foreground block rounded-full px-1.5 py-2 text-[0.9375rem] font-medium peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 max-[380px]:text-[0.8125rem] max-[350px]:px-1 sm:px-4">
											{label}
										</span>
									</label>
								))}
							</fieldset>
							<button
								type="button"
								onClick={() => setPlaying(!playing)}
								aria-label={playing ? 'Pause animation' : 'Play animation'}
								className="bg-surface grid size-11 place-items-center rounded-full"
							>
								<svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden="true">
									<path d={playing ? 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z' : 'M4 2v12l10-6z'} />
								</svg>
							</button>
						</div>
						<p className="text-center text-[0.9375rem]">
							<a
								href={shown.href}
								className="decoration-foreground/35 hover:decoration-foreground underline underline-offset-4"
							>
								{shown.credit}
							</a>
							, {shown.by}. Drag to spin it, or click any part.
						</p>
					</div>
				</>
			)}
		</div>
	);
}
