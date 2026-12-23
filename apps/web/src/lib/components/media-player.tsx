import {
	Download,
	ExternalLink,
	FileWarning,
	Fullscreen,
	Minimize,
	Pause,
	Play,
	Volume2,
	VolumeX
} from 'lucide-react';
import {
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent,
	type ReactNode
} from 'react';
import type { MediaKind } from '$lib/media/formats';
import { formatTime, usePlayback, type Playback } from '$lib/media/use-playback';
import { loadWaveform, MAX_WAVEFORM_SECONDS } from '$lib/media/waveform';
import { cn } from '$lib/utils';
import './media-player.css';

const MAX_VIDEO_HEIGHT_REM = 26;
const CONTROLS_HIDE_MS = 2_500;
const WAVEFORM_BARS = 72;

type Props = {
	src: string;
	kind: MediaKind;
	name: string;
	title?: string;
	/** Fills its container, as in the file viewer. */
	fill?: boolean;
	preload?: 'metadata' | 'none';
	className?: string;
	onOpenFile?: () => void;
};

type PlayerProps = Omit<Props, 'kind' | 'title'> & { title: string; autoPlay?: boolean };

export default function MediaPlayer(props: Props) {
	return <Player key={props.src} {...props} />;
}

function Player({ kind, title, ...props }: Props) {
	const [audioOnly, setAudioOnly] = useState(kind === 'audio');
	const [autoPlay, setAutoPlay] = useState(false);
	const playerProps = { ...props, title: title?.trim() || props.name };

	return audioOnly ? (
		<AudioPlayer {...playerProps} autoPlay={autoPlay} />
	) : (
		<VideoPlayer
			{...playerProps}
			onAudioOnly={(playing) => {
				setAudioOnly(true);
				setAutoPlay(playing);
			}}
		/>
	);
}

function VideoPlayer({
	src,
	name,
	title,
	fill,
	preload = 'metadata',
	className,
	onOpenFile,
	onAudioOnly
}: PlayerProps & { onAudioOnly: (playing: boolean) => void }) {
	const frameRef = useRef<HTMLElement>(null);
	const videoRef = useRef<HTMLVideoElement>(null);
	const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const playback = usePlayback(videoRef);
	const [ratio, setRatio] = useState(16 / 9);
	const [started, setStarted] = useState(false);
	const [awake, setAwake] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	const { status, playing, time, duration, muted, mediaProps } = playback;

	useEffect(() => () => clearTimeout(hideTimer.current), []);

	useEffect(() => {
		const update = () => setFullscreen(document.fullscreenElement === frameRef.current);
		document.addEventListener('fullscreenchange', update);

		return () => document.removeEventListener('fullscreenchange', update);
	}, []);

	if (status === 'error') return <Unplayable src={src} name={name} fill={fill} />;

	function wake() {
		setAwake(true);
		clearTimeout(hideTimer.current);
		hideTimer.current = setTimeout(() => setAwake(false), CONTROLS_HIDE_MS);
	}

	function toggleFullscreen() {
		// iPhones can only make the video element itself fullscreen.
		const video: (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null =
			videoRef.current;

		if (document.fullscreenElement) void document.exitFullscreen();
		else if (frameRef.current?.requestFullscreen) void frameRef.current.requestFullscreen();
		else video?.webkitEnterFullscreen?.();
	}

	function onKeyDown(event: KeyboardEvent) {
		wake();

		if (event.key === 'f' && !event.ctrlKey && !event.metaKey && !event.altKey) toggleFullscreen();
		else playback.onKeyDown(event);
	}

	const overlayClass = cn(
		'transition-opacity duration-200 has-[:focus-visible]:opacity-100 motion-reduce:transition-none',
		playing && !awake && 'pointer-events-none opacity-0 **:pointer-events-none'
	);

	return (
		<figure
			ref={frameRef}
			role="group"
			aria-label={`Video: ${title}`}
			tabIndex={0}
			onPointerMove={wake}
			onKeyDown={onKeyDown}
			style={
				fill
					? undefined
					: { aspectRatio: ratio, width: `min(100%, ${ratio * MAX_VIDEO_HEIGHT_REM}rem)` }
			}
			className={cn(
				'focus-visible:ring-ring relative overflow-hidden bg-black text-white select-none focus-visible:ring-2 focus-visible:outline-none',
				fill ? 'min-h-0 flex-1' : 'my-3 min-w-[min(100%,16rem)] rounded-xl',
				playing && !awake && 'cursor-none',
				className
			)}
		>
			<video
				ref={videoRef}
				// Safari shows nothing until it seeks to a frame.
				src={`${src}#t=0.001`}
				preload={preload}
				playsInline
				className="absolute inset-0 size-full object-contain"
				onClick={playback.toggle}
				{...mediaProps}
				onLoadedMetadata={(event) => {
					const { videoWidth, videoHeight, paused } = event.currentTarget;

					if (!videoWidth || !videoHeight) {
						onAudioOnly(!paused);

						return;
					}

					setRatio(videoWidth / videoHeight);
					mediaProps.onLoadedMetadata();
				}}
				onPlay={() => {
					setStarted(true);
					mediaProps.onPlay();
				}}
			/>

			<div
				className={cn(
					overlayClass,
					'pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1 bg-linear-to-b from-black/65 to-transparent p-2 pb-8 pl-3 text-sm'
				)}
			>
				<figcaption className="min-w-0 flex-1 truncate font-medium">{title}</figcaption>
				<FileActions src={src} name={name} onOpenFile={onOpenFile} onVideo />
			</div>

			{started ? (
				<div
					className={cn(
						overlayClass,
						'absolute inset-x-0 bottom-0 bg-linear-to-t from-black/75 to-transparent px-3 pt-8 pb-2'
					)}
				>
					<Seek playback={playback} className="media-seek" />
					<div className="flex items-center gap-1 pt-1">
						<IconButton label={playing ? 'Pause' : 'Play'} onVideo onClick={playback.toggle}>
							{playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
						</IconButton>
						<span className="flex-1 pl-1 text-xs tabular-nums">
							{formatTime(time)} / {formatTime(duration)}
						</span>
						<IconButton label={muted ? 'Unmute' : 'Mute'} onVideo onClick={playback.toggleMuted}>
							{muted ? <VolumeX /> : <Volume2 />}
						</IconButton>
						<RateButton playback={playback} onVideo />
						<IconButton
							label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
							onVideo
							onClick={toggleFullscreen}
						>
							{fullscreen ? <Minimize /> : <Fullscreen />}
						</IconButton>
					</div>
				</div>
			) : (
				<>
					<button
						type="button"
						aria-label={`Play ${title}`}
						onClick={() => {
							// This button goes away once playback starts, so keep the shortcuts working.
							frameRef.current?.focus({ preventScroll: true });
							playback.toggle();
						}}
						className="absolute top-1/2 left-1/2 flex size-14 -translate-1/2 cursor-pointer items-center justify-center rounded-full bg-black/60 backdrop-blur-sm transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none motion-reduce:transition-none"
					>
						<Play className="ml-0.5 size-6 fill-current" aria-hidden="true" />
					</button>
					{duration > 0 ? (
						<span className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-md bg-black/65 px-1.5 py-0.5 text-xs tabular-nums">
							{formatTime(duration)}
						</span>
					) : null}
				</>
			)}
		</figure>
	);
}

function AudioPlayer({
	src,
	name,
	title,
	fill,
	preload = 'metadata',
	className,
	onOpenFile,
	autoPlay
}: PlayerProps) {
	const audioRef = useRef<HTMLAudioElement>(null);
	const playback = usePlayback(audioRef);
	const { status, playing, time, duration, mediaProps } = playback;
	const [bars, setBars] = useState<number[] | null>(null);
	// Other sites can ignore the byte range that limits the waveform download.
	const hasWaveform = isSameOrigin(src) && duration > 0 && duration <= MAX_WAVEFORM_SECONDS;

	useEffect(() => {
		if (!hasWaveform) return;

		const controller = new AbortController();

		// Without a waveform the bars stay flat and still show progress.
		void loadWaveform(src, WAVEFORM_BARS, controller.signal)
			.then((next) => {
				if (!controller.signal.aborted) setBars(next);
			})
			.catch(() => {});

		return () => controller.abort();
	}, [src, hasWaveform]);

	if (status === 'error') return <Unplayable src={src} name={name} fill={fill} />;

	const played = duration ? (time / duration) * WAVEFORM_BARS : 0;

	const card = (
		<figure
			role="group"
			aria-label={`Audio: ${title}`}
			tabIndex={0}
			onKeyDown={playback.onKeyDown}
			className={cn(
				'border-hairline bg-surface text-foreground focus-visible:ring-ring flex w-full items-center gap-3 rounded-xl border p-3 focus-visible:ring-2 focus-visible:outline-none',
				fill ? 'max-w-2xl' : 'my-3 max-w-lg',
				className
			)}
		>
			<audio ref={audioRef} src={src} preload={preload} autoPlay={autoPlay} {...mediaProps} />
			<button
				type="button"
				aria-label={`${playing ? 'Pause' : 'Play'} ${title}`}
				onClick={playback.toggle}
				className="bg-primary text-primary-foreground focus-visible:ring-ring flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
			>
				{playing ? (
					<Pause className="size-5 fill-current" aria-hidden="true" />
				) : (
					<Play className="ml-0.5 size-5 fill-current" aria-hidden="true" />
				)}
			</button>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-0.5">
					<figcaption className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>
						{title}
					</figcaption>
					<RateButton playback={playback} />
					<FileActions src={src} name={name} onOpenFile={onOpenFile} />
				</div>
				<div
					className={cn(
						'has-[:focus-visible]:ring-ring relative flex items-center gap-0.5 rounded-sm has-[:focus-visible]:ring-2',
						fill ? 'h-20' : 'h-8'
					)}
				>
					{Array.from({ length: WAVEFORM_BARS }, (_, index) => (
						<span
							key={index}
							className="media-waveform-bar"
							data-played={index < played ? '' : undefined}
							style={{ height: `${Math.max(9, (bars?.[index] ?? 0) * 100)}%` }}
						/>
					))}
					<Seek
						playback={playback}
						className="absolute inset-0 size-full cursor-pointer opacity-0"
					/>
				</div>
				<div className="text-muted-foreground flex justify-between text-xs tabular-nums">
					<span>{formatTime(time)}</span>
					<span>{duration ? formatTime(duration) : '–:––'}</span>
				</div>
			</div>
		</figure>
	);

	return fill ? (
		<div className="flex min-h-0 flex-1 items-center justify-center p-4">{card}</div>
	) : (
		card
	);
}

function Seek({ playback, className }: { playback: Playback; className: string }) {
	const { time, duration, seek } = playback;

	const style: CSSProperties & Record<'--progress', string> = {
		'--progress': `${duration ? (time / duration) * 100 : 0}%`
	};

	return (
		<input
			type="range"
			aria-label="Seek"
			aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`}
			min={0}
			max={duration || 1}
			step="any"
			value={time}
			disabled={!duration}
			onChange={(event) => seek(event.currentTarget.valueAsNumber)}
			className={className}
			style={style}
		/>
	);
}

function actionClass(onVideo?: boolean) {
	return cn(
		'pointer-events-auto inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center rounded-md px-1.5 text-xs tabular-nums transition-colors focus-visible:ring-2 focus-visible:outline-none [&_svg]:size-4',
		onVideo
			? 'text-white hover:bg-white/20 focus-visible:ring-white'
			: 'text-muted-foreground hover:text-foreground hover:bg-hover-fill focus-visible:ring-ring'
	);
}

function IconButton({
	label,
	onVideo,
	onClick,
	children
}: {
	label: string;
	onVideo?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			onClick={onClick}
			className={actionClass(onVideo)}
		>
			{children}
		</button>
	);
}

function RateButton({ playback, onVideo }: { playback: Playback; onVideo?: boolean }) {
	return (
		<IconButton
			label={`Playback speed ${playback.rate}×`}
			onVideo={onVideo}
			onClick={playback.cycleRate}
		>
			{playback.rate}×
		</IconButton>
	);
}

function isSameOrigin(src: string) {
	return URL.parse(src, window.location.href)?.origin === window.location.origin;
}

function FileActions({
	src,
	name,
	onOpenFile,
	onVideo
}: Pick<Props, 'src' | 'name' | 'onOpenFile'> & { onVideo?: boolean }) {
	return (
		<>
			{onOpenFile ? (
				<IconButton label="Open in file viewer" onVideo={onVideo} onClick={onOpenFile}>
					<ExternalLink />
				</IconButton>
			) : null}
			<a
				href={src}
				download={name}
				// Browsers ignore `download` for other sites and would leave the app to show the file.
				target={isSameOrigin(src) ? undefined : '_blank'}
				rel="noopener noreferrer"
				aria-label={`Download ${name}`}
				title="Download"
				className={actionClass(onVideo)}
			>
				<Download />
			</a>
		</>
	);
}

function Unplayable({ src, name, fill }: Pick<Props, 'src' | 'name' | 'fill'>) {
	const notice = (
		<div
			role="alert"
			className="border-hairline bg-surface text-muted-foreground my-3 flex w-full max-w-lg items-center gap-3 rounded-xl border px-3 py-2.5 text-sm"
		>
			<FileWarning className="size-5 shrink-0" aria-hidden="true" />
			<div className="min-w-0 flex-1">
				<p className="text-foreground truncate font-medium">Can’t play {name}</p>
				<p className="text-xs">The file is missing, or this browser doesn’t support its format.</p>
			</div>
			<FileActions src={src} name={name} />
		</div>
	);

	return fill ? (
		<div className="flex min-h-0 flex-1 items-center justify-center p-4">{notice}</div>
	) : (
		notice
	);
}
