import { Box, Cuboid, Eye, Grid3x3, Layers, Maximize, Scan, SquareDashed } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import ViewerStatusNotice, { type ViewerStatus } from '$lib/components/home/viewer-status';
import { leafName } from '$lib/chat/side-panel';
import { ModelViewerClient } from '$lib/model-viewer/client';
import type { ModelPart, ModelStats, ShadingMode } from '$lib/model-viewer/protocol';
import { usePageVisible } from '$lib/page-visibility';
import type { LocalApi, WorkspaceFileTarget } from '$lib/types/sprocket';
import {
	detectModelFormat,
	modelFormatLabel,
	workspaceModelUrl,
	type ModelFormat
} from '$lib/viewer-3d/formats';
import OrientationGizmo from '$lib/viewer-3d/orientation-gizmo';
import { VIEWER_PANEL, ViewerToolbar, ViewerToolButton } from '$lib/viewer-3d/toolbar';
import type { CameraQuaternion, Projection, ViewPreset } from '$lib/viewer-3d/viewport';

const RECONNECT_MS = 1_000;
const RELOAD_DELAY_MS = 350;

const modelErrorSchema = z.object({
	error: z.string().optional(),
	message: z.string().optional()
});

export const DEFAULT_QUATERNION: CameraQuaternion = [-0.26, 0.35, 0.1, 0.89];

export const SHADING_ORDER: ShadingMode[] = ['shaded-edges', 'shaded', 'wireframe', 'xray'];

export const SHADING_LABELS: Record<ShadingMode, string> = {
	'shaded-edges': 'Shaded with edges',
	shaded: 'Shaded',
	wireframe: 'Wireframe',
	xray: 'X-Ray'
};

export type ModelViewerApi = Pick<LocalApi, 'watchWorkspaceFile'>;

/** Full-pane 3D model viewer for Sprocket's file viewer, with live reload on disk changes. */
export default function ModelViewer({
	api,
	file,
	active
}: {
	api: ModelViewerApi | null;
	file: WorkspaceFileTarget;
	active: boolean;
}) {
	const version = useModelFileVersion(api, file, active);
	const format = detectModelFormat(file.path);
	const url = workspaceModelUrl(file, version ?? undefined);
	const name = leafName(file.path);

	if (!format || !url) {
		return (
			<div className="relative min-h-0 flex-1">
				<ViewerStatusNotice
					status={{ kind: 'error', message: `Unsupported 3D model format: ${name}` }}
					drawn={false}
					opening=""
				/>
			</div>
		);
	}

	return (
		<ModelViewport
			url={url}
			format={format}
			name={name}
			version={version}
			label={`3D model viewer for ${file.path}`}
		/>
	);
}

/** Interactive full-featured 3D model viewport, used by both the file viewer and fullscreen modal. */
export function ModelViewport({
	url,
	format,
	name,
	version = null,
	label,
	topLeftOverlay,
	extraToolbarActions
}: {
	url: string;
	format: ModelFormat;
	name: string;
	version?: string | null;
	label: string;
	topLeftOverlay?: React.ReactNode;
	extraToolbarActions?: React.ReactNode;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const clientRef = useRef<ModelViewerClient | null>(null);
	const [status, setStatus] = useState<ViewerStatus>({ kind: 'loading' });
	const [stats, setStats] = useState<ModelStats | null>(null);
	const [parts, setParts] = useState<ModelPart[]>([]);
	const [partsOpen, setPartsOpen] = useState(false);
	const [shading, setShading] = useState<ShadingMode>('shaded-edges');
	const [projection, setProjection] = useState<Projection>('perspective');
	const [gridVisible, setGridVisible] = useState(true);
	const [quaternion, setQuaternion] = useState<CameraQuaternion>(DEFAULT_QUATERNION);

	useEffect(() => {
		const container = containerRef.current;

		if (!container) return;

		const client = new ModelViewerClient(container, {
			onLoaded: (nextStats) => {
				setStats(nextStats);
				setParts(nextStats.parts);
				setStatus({ kind: 'ready' });
			},
			onCamera: setQuaternion,
			onError: (message) => setStatus({ kind: 'error', message })
		});

		client.setGrid(true);
		client.setShading('shaded-edges');
		clientRef.current = client;

		return () => {
			client.dispose();
			clientRef.current = null;
		};
	}, []);

	useEffect(() => {
		const client = clientRef.current;

		if (!client) return;

		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;

		const load = async () => {
			setStatus({
				kind: 'loading',
				message:
					format === 'step' || format === 'iges' || format === 'brep'
						? `Tessellating ${modelFormatLabel(format)}…`
						: undefined
			});

			try {
				const stream = await fetchModelStream(url, controller.signal);

				if (controller.signal.aborted) return;
				await client.load(stream, format, name, url);
			} catch (error) {
				if (controller.signal.aborted) return;
				setStatus({
					kind: 'error',
					message: error instanceof Error ? error.message : 'Could not open this 3D model.'
				});
			}
		};

		if (version === null) {
			void load();
		} else {
			timer = setTimeout(() => void load(), RELOAD_DELAY_MS);
		}

		return () => {
			client.cancelLoad();
			controller.abort();
			clearTimeout(timer);
		};
	}, [url, format, name, version]);

	function cycleShading() {
		const next = SHADING_ORDER[(SHADING_ORDER.indexOf(shading) + 1) % SHADING_ORDER.length]!;
		setShading(next);
		clientRef.current?.setShading(next);
	}

	function toggleProjection() {
		const next: Projection = projection === 'perspective' ? 'orthographic' : 'perspective';
		setProjection(next);
		clientRef.current?.setProjection(next);
	}

	function toggleGrid() {
		const next = !gridVisible;
		setGridVisible(next);
		clientRef.current?.setGrid(next);
	}

	function togglePart(id: number, visible: boolean) {
		clientRef.current?.setPartVisible(id, visible);
		setParts((current) => current.map((part) => (part.id === id ? { ...part, visible } : part)));
	}

	function selectView(preset: ViewPreset) {
		clientRef.current?.setView(preset);
	}

	function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		switch (event.key.toLowerCase()) {
			case 'r':
			case 'f':
				clientRef.current?.fit();
				break;
			case 'o':
				toggleProjection();
				break;
			case 'w':
				cycleShading();
				break;
			case 'g':
				toggleGrid();
				break;
			case '1':
				selectView('front');
				break;
			case '2':
				selectView('back');
				break;
			case '3':
				selectView('right');
				break;
			case '4':
				selectView('left');
				break;
			case '5':
				selectView('top');
				break;
			case '6':
				selectView('bottom');
				break;
			case '0':
				selectView('iso');
				break;
		}
	}

	return (
		<div
			ref={containerRef}
			tabIndex={0}
			onKeyDown={handleKeyDown}
			role="region"
			aria-label={label}
			className="bg-background relative min-h-0 flex-1 overflow-hidden focus:outline-none"
		>
			{topLeftOverlay}
			<div className="absolute top-3 right-3 z-10 flex max-h-[calc(100%-6rem)] w-48 flex-col items-end gap-2">
				<ViewerToolbar label="3D model tools">
					{parts.length > 1 && (
						<ViewerToolButton
							label="Parts"
							title="Toggle parts list"
							pressed={partsOpen}
							onClick={() => setPartsOpen((open) => !open)}
						>
							<Layers className="size-3.5" aria-hidden="true" />
						</ViewerToolButton>
					)}
					<ViewerToolButton
						label={`Shading: ${SHADING_LABELS[shading]}`}
						title={`Shading: ${SHADING_LABELS[shading]} (W)`}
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
						label={
							projection === 'orthographic' ? 'Orthographic projection' : 'Perspective projection'
						}
						title={
							projection === 'orthographic'
								? 'Switch to perspective (O)'
								: 'Switch to orthographic (O)'
						}
						pressed={projection === 'orthographic'}
						onClick={toggleProjection}
					>
						<Scan className="size-3.5" aria-hidden="true" />
					</ViewerToolButton>
					<ViewerToolButton
						label="Reference grid"
						title={gridVisible ? 'Hide grid (G)' : 'Show grid (G)'}
						pressed={gridVisible}
						onClick={toggleGrid}
					>
						<Grid3x3 className="size-3.5" aria-hidden="true" />
					</ViewerToolButton>
					<ViewerToolButton
						label="Fit model"
						title="Fit model (F)"
						onClick={() => clientRef.current?.fit()}
					>
						<Maximize className="size-3.5" aria-hidden="true" />
					</ViewerToolButton>
					{extraToolbarActions}
				</ViewerToolbar>
				{partsOpen && parts.length > 1 && (
					<ul
						aria-label="Model parts"
						className={`${VIEWER_PANEL} min-h-0 w-full overflow-y-auto p-1`}
					>
						{parts.map((part) => (
							<li key={part.id}>
								<label className="hover:bg-hover-fill flex cursor-pointer items-center gap-2 rounded px-1.5 py-0.5">
									<input
										type="checkbox"
										checked={part.visible}
										onChange={() => togglePart(part.id, !part.visible)}
										className="sr-only"
									/>
									<span
										aria-hidden="true"
										className={`size-2.5 shrink-0 rounded-sm border border-black/15 transition-opacity ${part.visible ? '' : 'opacity-25'}`}
										style={{ background: part.color }}
									/>
									<span
										className={`truncate ${part.visible ? 'text-foreground' : 'text-muted-foreground'}`}
										title={part.name}
									>
										{part.name}
									</span>
								</label>
							</li>
						))}
					</ul>
				)}
			</div>
			{stats && (
				<>
					<div className="bg-background/85 border-hairline text-muted-foreground pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-2 rounded-full border px-2.5 py-1 font-mono text-[11px] shadow-xs backdrop-blur">
						<span className="text-foreground inline-flex items-center gap-1 font-medium">
							<Box className="size-3" aria-hidden="true" />
							{modelFormatLabel(stats.format)}
						</span>
						<span aria-hidden="true" className="opacity-35">
							·
						</span>
						<span>{formatDimensions(stats.size, stats.format)}</span>
						<span aria-hidden="true" className="opacity-35">
							·
						</span>
						<span>{formatTriangles(stats.triangles)}</span>
					</div>
					<div className="absolute right-3 bottom-3 z-10">
						<OrientationGizmo
							quaternion={quaternion}
							onSelectView={selectView}
							zUpLabels={stats.zUp}
						/>
					</div>
				</>
			)}
			<ViewerStatusNotice status={status} drawn={stats !== null} opening={`Opening ${name}…`} />
		</div>
	);
}

export async function fetchModelStream(
	url: string,
	signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> {
	const response = await fetch(url, {
		signal,
		referrerPolicy: 'no-referrer',
		credentials:
			new URL(url, globalThis.window.location.href).pathname === '/api/workspace/model'
				? 'include'
				: 'same-origin'
	});

	if (!response.ok) {
		const text = await response.text().catch(() => '');
		let message = `Could not load 3D model (${response.status}).`;

		try {
			const parsed = modelErrorSchema.safeParse(JSON.parse(text));

			if (parsed.success) {
				const errorText = parsed.data.error ?? parsed.data.message;

				if (errorText) message = errorText;
			}
		} catch {
			if (text.trim()) message = text.trim();
		}

		throw new Error(message);
	}

	if (response.body) return response.body;

	const bytes = new Uint8Array(await response.arrayBuffer());

	return new ReadableStream({
		start(controller) {
			controller.enqueue(bytes);
			controller.close();
		}
	});
}

export function formatDimensions([x, y, z]: [number, number, number], format: ModelFormat) {
	const unit = format === 'step' || format === 'iges' || format === '3mf' ? ' mm' : '';

	return `${formatDim(x)} × ${formatDim(y)} × ${formatDim(z)}${unit}`;
}

function formatDim(value: number) {
	if (value >= 100) return value.toFixed(0);

	if (value >= 10) return value.toFixed(1);

	return value.toFixed(2);
}

function formatTriangles(count: number) {
	if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M tris`;

	if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k tris`;

	return `${count} tris`;
}

function useModelFileVersion(
	api: ModelViewerApi | null,
	file: WorkspaceFileTarget,
	active: boolean
) {
	const visible = usePageVisible();
	const [version, setVersion] = useState<string | null>(null);
	const baselineRef = useRef<string | null>(null);

	useEffect(() => {
		baselineRef.current = null;
		setVersion(null);
	}, [file.workspacePath, file.path]);

	useEffect(() => {
		if (!api || !active || !visible) return;

		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const watch = async () => {
			try {
				await api.watchWorkspaceFile(
					{ workspacePath: file.workspacePath, path: file.path },
					{
						signal,
						onEvent: (event) => {
							if (event.kind !== 'snapshot') return;

							if (baselineRef.current === null) {
								baselineRef.current = event.version;
							} else if (baselineRef.current !== event.version) {
								baselineRef.current = event.version;
								setVersion(event.version);
							}
						}
					}
				);
			} catch {}

			if (!signal.aborted) timer = setTimeout(watch, RECONNECT_MS);
		};

		void watch();

		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [api, file.workspacePath, file.path, active, visible]);

	return version;
}
