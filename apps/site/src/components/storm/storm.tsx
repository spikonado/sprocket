import { useEffect, useRef, useState } from 'react';
import poster from '@/assets/storm/poster.webp';
import type { Product, Storm } from '@/components/storm/scene';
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
		id: 'board',
		label: 'Circuit board',
		credit: 'RP2350 dev board',
		by: 'designed by Sprocket',
		href: 'https://pcb-bench.vercel.app/runs/rp2350-devboard/sprocket--opus-5.5'
	},
	{
		id: 'app',
		label: 'App',
		credit: 'Sprocket',
		by: 'built with Sprocket',
		href: SPROCKET_GITHUB_URL
	}
];

const NEXT_PRODUCT_MS = 6000;

export default function StormHero() {
	const canvas = useRef<HTMLCanvasElement>(null);
	const storm = useRef<Storm>(undefined);
	const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
	const [product, setProduct] = useState<Product>('robot');
	const [playing, setPlaying] = useState(true);
	const [held, setHeld] = useState(false);

	const pick = (next: Product) => {
		setProduct(next);
		track('storm_product_picked', { product: next }, canvas.current ?? undefined);
	};

	const shown = products.find(({ id }) => id === product)!;

	useEffect(() => {
		let cancelled = false;
		const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

		void import('@/components/storm/scene')
			.then(({ createStorm }) =>
				createStorm(canvas.current!, {
					reducedMotion,
					onPick: pick,
					onHold: setHeld,
					onDrawable: (drawable) => setStatus(drawable ? 'ready' : 'loading')
				})
			)
			.then((created) => {
				if (cancelled) return created.dispose();
				storm.current = created;

				if (reducedMotion) setPlaying(false);
				setStatus('ready');
			})
			.catch((cause: unknown) => {
				if (cancelled) return;
				setStatus('failed');
				captureException(cause, 'storm_scene');
			});

		return () => {
			cancelled = true;
			storm.current?.dispose();
		};
	}, []);

	useEffect(() => {
		if (status === 'ready') storm.current?.show(product);
	}, [status, product]);

	useEffect(() => {
		if (status === 'ready') storm.current?.setPlaying(playing);
	}, [status, playing]);

	useEffect(() => {
		if (status !== 'ready' || !playing || held) return;

		const timer = setTimeout(() => {
			const next = products.findIndex(({ id }) => id === product) + 1;
			setProduct(products[next % products.length].id);
		}, NEXT_PRODUCT_MS);

		return () => clearTimeout(timer);
	}, [status, playing, held, product]);

	return (
		<div className="storm" data-status={status}>
			<img
				src={poster.src}
				width={poster.width}
				height={poster.height}
				alt=""
				fetchPriority="high"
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
										<span className="peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:outline-foreground block rounded-full px-3 py-2 text-[0.9375rem] font-medium peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 sm:px-4">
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
