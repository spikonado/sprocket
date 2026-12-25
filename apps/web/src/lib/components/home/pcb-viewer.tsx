import { Box, FlipHorizontal2, Layers, Maximize, Ruler, Scan } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PropertiesPanel, PropertyRow } from '$lib/components/home/viewer-properties';
import ViewerStatusNotice, { type ViewerStatus } from '$lib/components/home/viewer-status';
import {
	MeasureOverlay,
	NetPanel,
	PanelAction,
	ViewerSearch
} from '$lib/components/home/viewer-tools';
import { SceneViewerClient } from '$lib/kicad-viewer/client';
import { probeFor } from '$lib/kicad-viewer/find';
import type {
	Measurement,
	PickResult,
	Probe,
	Selection,
	View,
	ViewerLayer
} from '$lib/kicad-viewer/protocol';
import { SceneLoader } from '$lib/kicad-viewer/scene-loader';
import type { ItemKind } from '$lib/kicad-viewer/scene';
import type { LocalApi } from '$lib/types/sprocket';
import { useEscapeLayer } from '$lib/use-escape-layer';
import OrientationGizmo from '$lib/viewer-3d/orientation-gizmo';
import { VIEWER_PANEL, ViewerToolbar, ViewerToolButton } from '$lib/viewer-3d/toolbar';
import type { CameraQuaternion, Projection } from '$lib/viewer-3d/viewport';

type BoardPick = Extract<PickResult, { kind: 'pcb' }>;

const DEFAULT_QUATERNION: CameraQuaternion = [-0.39, 0, 0, 0.92];

/** Component exports are slow, so load them only after 3D opens and their key changes. */
export default function PcbViewer({
	api,
	workspacePath,
	path,
	snapshot,
	view,
	probe,
	onProbe,
	onShowInSchematic
}: {
	api: Pick<LocalApi, 'kicadScene' | 'kicadModels'>;
	workspacePath: string;
	path: string;
	snapshot: { version: string } | null;
	view: View | null;
	/** What the project's schematic selected. */
	probe: Probe | null;
	onProbe?: (probe: Probe) => void;
	onShowInSchematic?: (probe: Probe) => void;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const viewer = useRef<SceneViewerClient | null>(null);
	const loader = useRef<SceneLoader | null>(null);
	const [status, setStatus] = useState<ViewerStatus>({ kind: 'loading' });
	const [status3d, setStatus3d] = useState<ViewerStatus>({ kind: 'ready' });
	const [error3d, setError3d] = useState<string | null>(null);
	const [layers, setLayers] = useState<ViewerLayer[] | null>(null);
	const [modelsKey, setModelsKey] = useState<string | null | undefined>(undefined);
	const [selection, setSelection] = useState<Selection | null>(null);
	const [flipped, setFlipped] = useState<Record<View, boolean>>({ '2d': false, '3d': false });
	const [layersOpen, setLayersOpen] = useState(false);
	const [componentsVisible, setComponentsVisible] = useState(true);
	const [projection, setProjection] = useState<Projection>('perspective');
	const [quaternion, setQuaternion] = useState<CameraQuaternion>(DEFAULT_QUATERNION);
	const [opened3d, setOpened3d] = useState(false);
	const [modelsAttempt, setModelsAttempt] = useState(0);
	const [measuring, setMeasuring] = useState(false);
	const [measurement, setMeasurement] = useState<Measurement | null>(null);

	const retryModels = useEffectEvent(() => {
		if (view === '3d' && status3d.kind === 'error') setModelsAttempt((attempt) => attempt + 1);
	});

	const selected = useEffectEvent((next: Selection) => {
		setSelection(next);

		if (!next.probe) onProbe?.(probeFor(next, false));
	});

	useEffect(() => {
		const container = containerRef.current;

		if (!container) return;

		const client = new SceneViewerClient(container, {
			onLoaded: (scene) => {
				if (scene.kind !== 'pcb') return;
				setLayers(scene.layers);
				setModelsKey(scene.models);
				setStatus({ kind: 'ready' });
			},
			onSelection: selected,
			onMeasurement: setMeasurement,
			onCamera: setQuaternion,
			onError: (failed, message) =>
				failed === '3d' ? setError3d(message) : setStatus({ kind: 'error', message }),
			onModels: (error) =>
				setStatus3d(error ? { kind: 'error', message: error } : { kind: 'ready' })
		});

		viewer.current = client;
		loader.current = new SceneLoader(
			client,
			(signal) => api.kicadScene({ workspacePath, path }, signal),
			setStatus,
			'Could not open the board.'
		);

		return () => {
			loader.current?.dispose();
			loader.current = null;
			client.dispose();
			viewer.current = null;
			setModelsKey(undefined);
			setError3d(null);
		};
	}, [api, workspacePath, path]);

	useEffect(() => loader.current?.update(snapshot?.version ?? null), [snapshot]);
	useEffect(() => retryModels(), [view, snapshot]);

	useEffect(() => {
		viewer.current?.show(view);

		if (view === '3d') setOpened3d(true);
	}, [api, workspacePath, path, view]);

	useEffect(() => {
		const client = viewer.current;

		if (!client || !opened3d || modelsKey === undefined) return;

		if (modelsKey === null) {
			void client.load('models', null);

			return;
		}

		const controller = new AbortController();
		setStatus3d({ kind: 'loading', message: 'Loading components…' });

		void (async () => {
			try {
				const models = await api.kicadModels({ workspacePath, path }, controller.signal);

				if (controller.signal.aborted) return;
				await client.load('models', models);
			} catch (error) {
				if (controller.signal.aborted) return;
				setStatus3d({
					kind: 'error',
					message: error instanceof Error ? error.message : 'Could not load the components.'
				});
			}
		})();

		return () => controller.abort();
	}, [api, workspacePath, path, opened3d, modelsKey, modelsAttempt]);

	useEffect(() => {
		if (probe) viewer.current?.probe(probe);
	}, [api, workspacePath, path, probe]);

	const pick = selection?.pick?.kind === 'pcb' ? selection.pick : null;
	const net = selection?.net ?? null;

	const showInSchematic =
		onShowInSchematic && selection && (() => onShowInSchematic(probeFor(selection, true)));

	useEscapeLayer(
		() => (measuring ? toggleMeasuring() : viewer.current?.clearSelection()),
		view === '2d' && (measuring || pick !== null || net !== null)
	);

	function toggleMeasuring() {
		viewer.current?.setMeasuring(!measuring);
		setMeasuring(!measuring);
	}

	function toggleLayer(name: string, visible: boolean) {
		viewer.current?.setLayerVisible(name, visible);
		setLayers(
			(current) =>
				current && current.map((layer) => (layer.name === name ? { ...layer, visible } : layer))
		);
	}

	function flip(current: View) {
		viewer.current?.flip(current, !flipped[current]);
		setFlipped({ ...flipped, [current]: !flipped[current] });
	}

	function toggleComponents() {
		viewer.current?.setComponentsVisible(!componentsVisible);
		setComponentsVisible(!componentsVisible);
	}

	function toggleProjection() {
		const next: Projection = projection === 'perspective' ? 'orthographic' : 'perspective';
		setProjection(next);
		viewer.current?.setProjection(next);
	}

	const shownStatus: ViewerStatus =
		view !== '3d' || status.kind !== 'ready'
			? status
			: error3d
				? { kind: 'error', message: error3d }
				: status3d;

	return (
		<div
			ref={containerRef}
			className={`bg-background absolute inset-0 z-10 overflow-hidden ${measuring && view === '2d' ? 'cursor-crosshair' : ''}`}
			hidden={!view}
			role="region"
			aria-label={`Board viewer for ${path}`}
		>
			{layers && view && (
				<>
					<div className="absolute top-3 right-3 z-10 flex max-h-[calc(100%-1.5rem)] w-56 flex-col items-end gap-2">
						<ViewerToolbar label="Board tools">
							{view === '2d' ? (
								<ViewerToolButton
									label="Layers"
									pressed={layersOpen}
									onClick={() => setLayersOpen(!layersOpen)}
								>
									<Layers className="size-3.5" aria-hidden="true" />
								</ViewerToolButton>
							) : (
								<>
									<ViewerToolButton
										label="Components"
										pressed={componentsVisible}
										onClick={toggleComponents}
									>
										<Box className="size-3.5" aria-hidden="true" />
									</ViewerToolButton>
									<ViewerToolButton
										label={
											projection === 'orthographic'
												? 'Orthographic projection'
												: 'Perspective projection'
										}
										title={
											projection === 'orthographic'
												? 'Switch to perspective'
												: 'Switch to orthographic'
										}
										pressed={projection === 'orthographic'}
										onClick={toggleProjection}
									>
										<Scan className="size-3.5" aria-hidden="true" />
									</ViewerToolButton>
								</>
							)}
							<ViewerToolButton label="Fit board" onClick={() => viewer.current?.fit(view)}>
								<Maximize className="size-3.5" aria-hidden="true" />
							</ViewerToolButton>
							<ViewerToolButton
								label="Flip board"
								title={flipped[view] ? 'Show front' : 'Show back'}
								pressed={flipped[view]}
								onClick={() => flip(view)}
							>
								<FlipHorizontal2 className="size-3.5" aria-hidden="true" />
							</ViewerToolButton>
							{view === '2d' && (
								<ViewerToolButton label="Measure" pressed={measuring} onClick={toggleMeasuring}>
									<Ruler className="size-3.5" aria-hidden="true" />
								</ViewerToolButton>
							)}
						</ViewerToolbar>
						{view === '2d' && (
							<ViewerSearch
								viewer={viewer}
								contents={layers}
								placeholder="Find footprints and nets"
							/>
						)}
						{view === '2d' && layersOpen && (
							<ul
								aria-label="Layers"
								className={`${VIEWER_PANEL} min-h-0 w-full overflow-y-auto p-1`}
							>
								{layers.map((layer) => (
									<li key={layer.name}>
										<label className="hover:bg-hover-fill flex cursor-pointer items-center gap-2 rounded px-1.5 py-0.5">
											<input
												type="checkbox"
												checked={layer.visible}
												onChange={() => toggleLayer(layer.name, !layer.visible)}
												className="sr-only"
											/>
											<span
												aria-hidden="true"
												className={`size-2.5 shrink-0 rounded-sm transition-opacity ${layer.visible ? '' : 'opacity-25'}`}
												style={{ background: layer.color }}
											/>
											<span
												className={`truncate ${layer.visible ? 'text-foreground' : 'text-muted-foreground'}`}
											>
												{layer.label}
											</span>
										</label>
									</li>
								))}
							</ul>
						)}
					</div>
					{view === '2d' && pick && (
						<Properties
							pick={pick}
							onShowInSchematic={showInSchematic}
							onClose={() => viewer.current?.clearSelection()}
						/>
					)}
					{view === '2d' && !pick && net && (
						<NetPanel
							net={net}
							className="absolute top-12 left-3"
							crossProbe={
								showInSchematic && { label: 'Show in schematic', onClick: showInSchematic }
							}
							onClose={() => viewer.current?.clearSelection()}
						/>
					)}
					{view === '2d' && <MeasureOverlay measurement={measurement} />}
					{view === '3d' && (
						<div className="absolute right-3 bottom-3 z-10">
							<OrientationGizmo
								quaternion={quaternion}
								onSelectView={(preset) => viewer.current?.setView(preset)}
							/>
						</div>
					)}
				</>
			)}
			<ViewerStatusNotice
				status={shownStatus}
				drawn={layers !== null && !(view === '3d' && error3d)}
				opening="Opening the board…"
			/>
		</div>
	);
}

function Properties({
	pick,
	onShowInSchematic,
	onClose
}: {
	pick: BoardPick;
	onShowInSchematic: (() => void) | null | undefined;
	onClose: () => void;
}) {
	const { item, parent } = pick;
	const title = item.reference ?? (item.number ? `${kindLabel(item.kind)} ${item.number}` : null);

	const position =
		item.position &&
		`${rounded(item.position[0])}, ${rounded(item.position[1])} mm` +
			(item.position[2] ? ` · ${rounded(item.position[2])}°` : '');

	return (
		<PropertiesPanel
			kind={kindLabel(item.kind)}
			title={title}
			onClose={onClose}
			className="absolute top-12 left-3"
		>
			{parent && (
				<PropertyRow
					label={kindLabel(parent.kind)}
					value={[parent.reference, parent.value].filter(Boolean).join(' · ')}
				/>
			)}
			<PropertyRow label="Value" value={item.value} />
			<PropertyRow label="Text" value={item.text} />
			<PropertyRow label="Library" value={item.footprint} />
			<PropertyRow label="Net" value={item.net} />
			<PropertyRow label="Layer" value={item.layer} />
			<PropertyRow label="Position" value={position} />
			{onShowInSchematic && (item.kind === 'footprint' || item.net) && (
				<PanelAction label="Show in schematic" onClick={onShowInSchematic} />
			)}
		</PropertiesPanel>
	);
}

function rounded(value: number) {
	return String(Number(value.toFixed(3)));
}

function kindLabel(kind: ItemKind) {
	return kind === 'arc' ? 'Arc track' : kind[0].toUpperCase() + kind.slice(1);
}
