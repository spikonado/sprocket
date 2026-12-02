import {
	Box,
	Cuboid,
	Eye,
	ExternalLink,
	Fullscreen,
	Maximize,
	SquareDashed,
	X
} from 'lucide-react';
import { use, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MarkdownFileLinksContext, fileLinkTarget } from '$lib/chat/markdown-file-links';
import { decodeImagePath, type MarkdownImageScope } from '$lib/chat/markdown-images';
import { leafName } from '$lib/chat/side-panel';
import {
	DEFAULT_QUATERNION,
	fetchModelStream,
	formatDimensions,
	ModelViewport,
	SHADING_LABELS,
	SHADING_ORDER
} from '$lib/components/home/model-viewer';
import ViewerStatusNotice, { type ViewerStatus } from '$lib/components/home/viewer-status';
import { ModelViewerClient } from '$lib/model-viewer/client';
import type { ModelStats, ShadingMode } from '$lib/model-viewer/protocol';
import { useEscapeLayer } from '$lib/use-escape-layer';
import { detectModelFormat, markdownModelUrl, modelFormatLabel } from '$lib/viewer-3d/formats';
import OrientationGizmo from '$lib/viewer-3d/orientation-gizmo';
import { ViewerToolbar, ViewerToolButton } from '$lib/viewer-3d/toolbar';
import type { CameraQuaternion } from '$lib/viewer-3d/viewport';

const MAX_ACTIVE_INLINE_VIEWERS = 4;

type LeaseEntry = { id: number; evict: () => void };

const activeInlineLeases: LeaseEntry[] = [];
let leaseCounter = 0;

function acquireInlineLease(evict: () => void) {
	const id = ++leaseCounter;

	while (activeInlineLeases.length >= MAX_ACTIVE_INLINE_VIEWERS) {
		const oldest = activeInlineLeases.shift();
		oldest?.evict();
	}

	activeInlineLeases.push({ id, evict });

	return () => {
		const index = activeInlineLeases.findIndex((entry) => entry.id === id);

		if (index >= 0) activeInlineLeases.splice(index, 1);
	};
}

export default function TranscriptModelViewer({
	path,
	alt,
	imageScope
}: {
	path: string;
	alt: string;
	imageScope?: MarkdownImageScope;
}) {
	const fileLinks = use(MarkdownFileLinksContext);
	const decodedPath = decodeImagePath(path);

	const target =
		fileLinks && decodedPath ? fileLinkTarget(decodedPath, fileLinks.roots, imageScope) : null;

	const format = detectModelFormat(decodedPath, { stripQuery: true });
	const url = markdownModelUrl(path, imageScope);
	const name = leafName(decodedPath);
	const title = alt.trim() || name;

	const cardRef = useRef<HTMLDivElement>(null);
	const canvasHostRef = useRef<HTMLDivElement>(null);
	const clientRef = useRef<ModelViewerClient | null>(null);
	const interactiveRef = useRef(false);
	const mountedRef = useRef(true);

	const [inView, setInView] = useState(false);
	const [live, setLive] = useState(false);
	const [reactivationNonce, setReactivationNonce] = useState(0);
	const [interactive, setInteractive] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
	const [status, setStatus] = useState<ViewerStatus>({ kind: 'loading' });
	const [stats, setStats] = useState<ModelStats | null>(null);
	const [shading, setShading] = useState<ShadingMode>('shaded-edges');
	const [quaternion, setQuaternion] = useState<CameraQuaternion>(DEFAULT_QUATERNION);

	interactiveRef.current = interactive;

	useEffect(() => {
		clientRef.current?.setTouchInteractive(interactive);
	}, [interactive]);

	useEffect(() => {
		mountedRef.current = true;

		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		const element = cardRef.current;

		if (!element) return;

		if (typeof IntersectionObserver === 'undefined') {
			setInView(true);

			return;
		}

		const observer = new IntersectionObserver(
			(entries) => {
				const visible = entries.some((entry) => entry.isIntersecting);
				setInView(visible);
			},
			{ rootMargin: '150px' }
		);

		observer.observe(element);

		return () => observer.disconnect();
	}, []);

	// Acquire a live WebGL slot when visible (and not fullscreen); freeze to snapshot on eviction or exit.
	useEffect(() => {
		if (!inView || fullscreen || !format || !url) {
			setLive(false);

			return;
		}

		setLive(true);
		const release = acquireInlineLease(() => setLive(false));

		return release;
	}, [inView, fullscreen, format, url, reactivationNonce]);

	useEffect(() => {
		return () => {
			if (snapshotUrl) URL.revokeObjectURL(snapshotUrl);
		};
	}, [snapshotUrl]);

	useEffect(() => {
		const host = canvasHostRef.current;

		if (!live || !host || !format || !url) return;

		const controller = new AbortController();
		setStatus({ kind: 'loading' });

		const client = new ModelViewerClient(host, {
			onLoaded: (nextStats) => {
				setStats(nextStats);
				setStatus({ kind: 'ready' });
			},
			onCamera: setQuaternion,
			onError: (message) => setStatus({ kind: 'error', message }),
			shouldCaptureWheel: (event) => interactiveRef.current || event.ctrlKey || event.metaKey,
			initialTouchAction: interactiveRef.current ? 'none' : 'pan-y'
		});

		client.setShading(shading);
		clientRef.current = client;

		void (async () => {
			try {
				const stream = await fetchModelStream(url, controller.signal);

				if (controller.signal.aborted) return;
				await client.load(stream, format, name, url);
			} catch (error) {
				if (controller.signal.aborted) return;
				setStatus({
					kind: 'error',
					message: error instanceof Error ? error.message : 'Could not load 3D model.'
				});
			}
		})();

		return () => {
			client.cancelLoad();
			controller.abort();
			clientRef.current = null;

			void client.captureSnapshot().then((blob) => {
				client.dispose();

				if (!blob || !mountedRef.current) return;
				const nextUrl = URL.createObjectURL(blob);
				setSnapshotUrl((previous) => {
					if (previous) URL.revokeObjectURL(previous);

					return nextUrl;
				});
			});
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [live, url, format, name]);

	function cycleShading() {
		const next = SHADING_ORDER[(SHADING_ORDER.indexOf(shading) + 1) % SHADING_ORDER.length]!;
		setShading(next);
		clientRef.current?.setShading(next);
	}

	if (!format || !url) {
		return (
			<div className="border-hairline text-muted-foreground my-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs">
				<Box className="size-4 shrink-0" aria-hidden="true" />
				<span className="truncate">{title} (3D preview unavailable)</span>
			</div>
		);
	}

	const ready = stats !== null && status.kind === 'ready';

	return (
		<>
			<figure
				ref={cardRef}
				data-model-viewer={path}
				tabIndex={0}
				onPointerDown={() => {
					setInteractive(true);

					if (!live && inView) setReactivationNonce((count) => count + 1);
				}}
				onBlur={(event) => {
					const nextFocus = event.relatedTarget;

					if (!(nextFocus instanceof Node) || !event.currentTarget.contains(nextFocus)) {
						setInteractive(false);
					}
				}}
				className="border-hairline bg-muted/25 focus-visible:ring-ring relative my-3 h-72 overflow-hidden rounded-xl border focus-visible:ring-2 focus-visible:outline-none sm:h-80"
			>
				{snapshotUrl && (!live || !ready) && (
					<img
						src={snapshotUrl}
						alt={title}
						className="pointer-events-none absolute inset-0 size-full object-contain"
					/>
				)}
				<div ref={canvasHostRef} className="absolute inset-0" />

				<div className="bg-background/85 border-hairline pointer-events-none absolute top-2.5 left-2.5 z-10 flex max-w-[calc(100%-10rem)] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs shadow-xs backdrop-blur">
					<Box className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
					<span className="text-foreground truncate font-medium">{title}</span>
					<span className="text-muted-foreground shrink-0 font-mono text-[10px]">
						{modelFormatLabel(format)}
					</span>
				</div>

				<div className="absolute top-2.5 right-2.5 z-10">
					<ViewerToolbar label={`3D preview tools for ${title}`}>
						<ViewerToolButton
							label={`Shading: ${SHADING_LABELS[shading]}`}
							title={`Shading: ${SHADING_LABELS[shading]}`}
							pressed={shading !== 'shaded-edges'}
							onClick={cycleShading}
						>
							{shading === 'xray' ? (
								<Eye className="size-3.5" aria-hidden="true" />
							) : shading === 'wireframe' ? (
								<SquareDashed className="size-3.5" aria-hidden="true" />
							) : (
								<Cuboid className="size-3.5" aria-hidden="true" />
							)}
						</ViewerToolButton>
						<ViewerToolButton
							label="Fit model"
							title="Fit model"
							onClick={() => clientRef.current?.fit()}
						>
							<Maximize className="size-3.5" aria-hidden="true" />
						</ViewerToolButton>
						{fileLinks && target && !target.knownDirectory && (
							<ViewerToolButton
								label="Open in file viewer"
								title="Open in file viewer"
								onClick={() => fileLinks.open(target)}
							>
								<ExternalLink className="size-3.5" aria-hidden="true" />
							</ViewerToolButton>
						)}
						<ViewerToolButton
							label="Expand 3D viewer"
							title="Expand fullscreen"
							onClick={() => setFullscreen(true)}
						>
							<Fullscreen className="size-3.5" aria-hidden="true" />
						</ViewerToolButton>
					</ViewerToolbar>
				</div>

				{stats && (
					<div className="bg-background/85 border-hairline text-muted-foreground pointer-events-none absolute bottom-2.5 left-2.5 z-10 rounded-full border px-2.5 py-0.5 font-mono text-[11px] shadow-xs backdrop-blur">
						{formatDimensions(stats.size, stats.format)}
					</div>
				)}

				{live && ready && (
					<div className="absolute right-2.5 bottom-2.5 z-10">
						<OrientationGizmo
							compact
							quaternion={quaternion}
							onSelectView={(preset) => clientRef.current?.setView(preset)}
							zUpLabels={stats?.zUp ?? false}
						/>
					</div>
				)}

				{live && !snapshotUrl && (
					<ViewerStatusNotice status={status} drawn={stats !== null} opening={`Loading ${name}…`} />
				)}
				{live && snapshotUrl && status.kind === 'error' && (
					<ViewerStatusNotice status={status} drawn opening="" />
				)}
			</figure>

			{fullscreen
				? createPortal(
						<FullscreenModelModal
							url={url}
							format={format}
							name={name}
							title={title}
							onClose={() => setFullscreen(false)}
						/>,
						document.body
					)
				: null}
		</>
	);
}

function FullscreenModelModal({
	url,
	format,
	name,
	title,
	onClose
}: {
	url: string;
	format: NonNullable<ReturnType<typeof detectModelFormat>>;
	name: string;
	title: string;
	onClose: () => void;
}) {
	const dialogRef = useRef<HTMLDivElement>(null);

	useEscapeLayer(onClose, true);

	useEffect(() => {
		const previousFocus = document.activeElement;
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		dialogRef.current?.focus();

		return () => {
			document.body.style.overflow = previousOverflow;

			if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
				previousFocus.focus();
			}
		};
	}, []);

	function handleDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
		if (event.key !== 'Tab') return;

		const dialog = dialogRef.current;

		if (!dialog) return;

		const focusable = Array.from(
			dialog.querySelectorAll<HTMLElement>(
				'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
			)
		);

		if (focusable.length === 0) {
			event.preventDefault();

			return;
		}

		const first = focusable[0];
		const last = focusable[focusable.length - 1];

		if (event.shiftKey) {
			if (document.activeElement === first || document.activeElement === dialog) {
				event.preventDefault();
				last.focus();
			}
		} else if (document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}

	return (
		<div
			className="bg-background/92 fixed inset-0 z-300 flex items-center justify-center p-3 sm:p-6"
			role="presentation"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-label={`3D model preview: ${title}`}
				tabIndex={-1}
				onKeyDown={handleDialogKeyDown}
				className="border-hairline bg-background relative flex h-full w-full max-w-6xl overflow-hidden rounded-2xl border shadow-2xl focus:outline-none"
			>
				<ModelViewport
					url={url}
					format={format}
					name={name}
					label={`3D model preview: ${title}`}
					topLeftOverlay={
						<div className="bg-background/85 border-hairline pointer-events-none absolute top-3 left-3 z-10 flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs shadow-xs backdrop-blur">
							<Box className="text-muted-foreground size-3.5" aria-hidden="true" />
							<span className="text-foreground font-medium">{title}</span>
						</div>
					}
					extraToolbarActions={
						<ViewerToolButton label="Close 3D preview" title="Close (Esc)" onClick={onClose}>
							<X className="size-3.5" aria-hidden="true" />
						</ViewerToolButton>
					}
				/>
			</div>
		</div>
	);
}
