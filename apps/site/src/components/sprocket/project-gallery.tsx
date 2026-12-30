import { useEffect, useRef, useState } from 'react';
import type { Project } from '@/lib/projects';
import type { ResponsiveImage } from '@/lib/responsive-image';
import './project-gallery.css';

type GalleryProject = Project<ResponsiveImage>;

function ProjectPreview({ project, playing }: { project: GalleryProject; playing: boolean }) {
	const [index, setIndex] = useState(0);
	const videoRef = useRef<HTMLVideoElement>(null);
	const { views, name } = project;
	const { image, label, motion, video } = views[index];

	useEffect(() => {
		const player = videoRef.current;

		if (!player) return;

		if (playing) void player.play().catch(() => {});
		else player.pause();
	}, [playing, video]);

	const next = () => setIndex((current) => (current + 1) % views.length);

	const preview = video ? (
		<video
			ref={videoRef}
			aria-label={`${name}: ${label}`}
			className="size-full object-cover"
			src={video}
			poster={image.src}
			muted
			loop={views.length === 1}
			onEnded={next}
			playsInline
			preload="none"
		/>
	) : (
		<img
			src={image.src}
			srcSet={image.srcSet}
			sizes="(min-width: 64rem) 384px, (min-width: 40rem) 50vw, 100vw"
			width={image.width}
			height={image.height}
			alt={`${name}: ${label}`}
			loading="lazy"
			className="project-view size-full object-contain"
			data-motion={motion}
			style={{ animationPlayState: playing ? 'running' : 'paused' }}
			onAnimationIteration={views.length > 1 ? next : undefined}
		/>
	);

	const frame = 'block aspect-square w-full overflow-hidden rounded-2xl bg-foreground/5';

	if (views.length === 1) return <div className={frame}>{preview}</div>;

	return (
		<button
			type="button"
			className={`${frame} relative`}
			aria-label={`${name}: ${label}. Show next view`}
			onClick={next}
		>
			{preview}
			<span className="bg-surface/95 absolute bottom-3 left-3 rounded-full px-3 py-1 text-xs font-medium">
				{label} <span aria-hidden="true">→</span>
			</span>
		</button>
	);
}

const control =
	'grid size-10 place-items-center rounded-full bg-foreground/6 hover:bg-foreground/10';

function move(list: HTMLUListElement, direction: number) {
	const last = list.scrollWidth - list.clientWidth;

	const step =
		list.children[1].getBoundingClientRect().left - list.children[0].getBoundingClientRect().left;

	const target = list.scrollLeft + step * direction;

	list.scrollTo({ left: target > last + 1 ? 0 : target < -1 ? last : target });
}

export default function ProjectGallery({ projects }: { projects: GalleryProject[] }) {
	const rail = useRef<HTMLUListElement>(null);
	const [visible, setVisible] = useState(false);
	const [paused, setPaused] = useState(true);
	const playing = visible && !paused;

	useEffect(() => {
		const reduced = matchMedia('(prefers-reduced-motion: reduce)');
		const sync = () => setPaused(reduced.matches);
		const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));

		sync();
		reduced.addEventListener('change', sync);

		if (rail.current) observer.observe(rail.current);

		return () => {
			reduced.removeEventListener('change', sync);
			observer.disconnect();
		};
	}, []);

	useEffect(() => {
		const list = rail.current;

		if (!list || !playing) return;

		const timer = setInterval(() => {
			if (!list.matches(':hover, :focus-within')) move(list, 1);
		}, 7500);

		return () => clearInterval(timer);
	}, [playing]);

	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-5">
				<h2 id="projects-heading" className="section-title">
					Created with the help of Sprocket
				</h2>
				<div className="flex gap-2">
					<button
						type="button"
						className={control}
						aria-label={paused ? 'Play projects' : 'Pause projects'}
						onClick={() => setPaused(!paused)}
					>
						<svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="currentColor">
							<path d={paused ? 'M5 3v14l12-7z' : 'M5 3h3v14H5zM12 3h3v14h-3z'} />
						</svg>
					</button>
					{[-1, 1].map((direction) => (
						<button
							type="button"
							key={direction}
							className={control}
							aria-label={direction < 0 ? 'Previous project' : 'Next project'}
							onClick={() => rail.current && move(rail.current, direction)}
						>
							<svg
								width="20"
								height="20"
								viewBox="0 0 20 20"
								aria-hidden="true"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.6"
								style={{ scale: `${direction} 1` }}
							>
								<path d="M2 10h16m-7-7 7 7-7 7" />
							</svg>
						</button>
					))}
				</div>
			</div>
			<ul
				ref={rail}
				className="mt-8 grid snap-x snap-mandatory [scrollbar-width:thin] auto-cols-[100%] grid-flow-col gap-6 overflow-x-auto pb-4 motion-safe:scroll-smooth sm:auto-cols-[calc((100%-1.5rem)/2)] lg:auto-cols-[calc((100%-3rem)/3)]"
			>
				{projects.map((project) => (
					<li key={project.name} className="min-w-0 snap-start">
						<ProjectPreview project={project} playing={playing} />
						<h3 className="mt-4 text-xl font-semibold tracking-tight">
							{project.href ? (
								<a href={project.href} className="hover:text-accent-strong">
									{project.name} <span aria-hidden="true">↗</span>
								</a>
							) : (
								project.name
							)}
						</h3>
						<p className="mt-1 text-[0.9375rem] leading-relaxed text-pretty">
							{project.description}
						</p>
						<p className="text-muted-foreground mt-2 text-sm">
							By{' '}
							<a
								href={project.creator.href}
								className="hover:text-foreground underline underline-offset-4"
							>
								{project.creator.name}
							</a>
						</p>
					</li>
				))}
			</ul>
		</>
	);
}
