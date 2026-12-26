import { useEffect, useState } from 'react';
import PcbViewer from '$lib/components/home/pcb-viewer';
import SchematicViewer from '$lib/components/home/schematic-viewer';
import ViewerStatusNotice from '$lib/components/home/viewer-status';
import { kicadBoardPath } from '$lib/kicad';
import type { Probe } from '$lib/kicad-viewer/protocol';
import { usePageVisible } from '$lib/page-visibility';
import type { DiskEvent, LocalApi, WatchHandlers, WorkspaceFileTarget } from '$lib/types/sprocket';

export type KicadViewerApi = Pick<
	LocalApi,
	| 'kicadModels'
	| 'kicadScene'
	| 'kicadSchematic'
	| 'kicadSchematicNets'
	| 'watchKicadSchematic'
	| 'watchWorkspaceFile'
>;

type View = 'Schematic' | 'PCB' | '2D' | '3D';

type Source =
	{ kind: 'unknown' } | { kind: 'found'; version: string } | { kind: 'missing'; message: string };

type Watch = (
	target: WorkspaceFileTarget,
	handlers: WatchHandlers<DiskEvent<{ version: string }>>
) => Promise<void>;

const RECONNECT_MS = 1_000;

/**
 * Keep opened viewers mounted so switching views preserves their cameras. A project's schematic
 * and board select each other's parts and nets.
 */
export default function KicadViewer({
	api,
	file,
	active
}: {
	api: KicadViewerApi | null;
	file: WorkspaceFileTarget;
	active: boolean;
}) {
	const boardPath = kicadBoardPath(file.path);
	const isBoard = boardPath === file.path;

	const board = useSource(api?.watchWorkspaceFile, file.workspacePath, boardPath, active);

	const schematic = useSource(
		api?.watchKicadSchematic,
		file.workspacePath,
		isBoard ? null : file.path,
		active
	);

	const boardVersion = board.kind === 'found' ? board.version : null;
	const first: View = isBoard ? '2D' : 'Schematic';
	const pcbView: View = isBoard ? '2D' : 'PCB';

	const views: View[] = !boardVersion
		? [first]
		: isBoard
			? ['2D', '3D']
			: ['Schematic', 'PCB', '3D'];

	const [chosen, setChosen] = useState<View>(first);
	const view = views.includes(chosen) ? chosen : first;
	const [boardOpened, setBoardOpened] = useState(isBoard);

	const [probes, setProbes] = useState<{ schematic: Probe | null; pcb: Probe | null }>({
		schematic: null,
		pcb: null
	});

	function choose(next: View) {
		setChosen(next);

		if (next !== 'Schematic') setBoardOpened(true);
	}

	const project = !isBoard && boardVersion !== null;

	function show(target: 'schematic' | 'pcb', probe: Probe) {
		setProbes((current) => ({ ...current, [target]: probe }));
		choose(target === 'pcb' ? 'PCB' : 'Schematic');
	}

	return (
		<div className="relative min-h-0 flex-1">
			{api && !isBoard && (
				<SchematicViewer
					api={api}
					workspacePath={file.workspacePath}
					path={file.path}
					snapshot={schematic.kind === 'found' ? schematic : null}
					missing={schematic.kind === 'missing' ? schematic.message : null}
					shown={active && view === 'Schematic'}
					belowToggle={views.length > 1}
					probe={probes.schematic}
					onProbe={
						project ? (probe) => setProbes((current) => ({ ...current, pcb: probe })) : undefined
					}
					onShowInPcb={project ? (probe) => show('pcb', probe) : undefined}
				/>
			)}
			{api && boardPath && boardOpened && board.kind !== 'missing' && (
				<PcbViewer
					api={api}
					workspacePath={file.workspacePath}
					path={boardPath}
					snapshot={board.kind === 'found' ? board : null}
					view={view === pcbView ? '2d' : view === '3D' ? '3d' : null}
					probe={probes.pcb}
					onProbe={
						project
							? (probe) => setProbes((current) => ({ ...current, schematic: probe }))
							: undefined
					}
					onShowInSchematic={project ? (probe) => show('schematic', probe) : undefined}
				/>
			)}
			{isBoard && board.kind === 'missing' && (
				<ViewerStatusNotice
					status={{ kind: 'error', message: board.message }}
					drawn={false}
					opening=""
				/>
			)}
			{views.length > 1 && (
				<div
					role="group"
					aria-label="Board view"
					className="bg-muted absolute top-3 left-3 z-30 flex rounded-full p-0.5 text-xs shadow-sm"
				>
					{views.map((item) => (
						<button
							key={item}
							type="button"
							aria-pressed={view === item}
							onClick={() => choose(item)}
							className={`focus-visible:ring-ring rounded-full px-2.5 py-0.5 transition focus-visible:ring-2 focus-visible:outline-none ${
								view === item
									? 'bg-background text-foreground shadow-sm'
									: 'text-muted-foreground hover:text-foreground'
							}`}
						>
							{item}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

/** A source's version from its watch, which carries only versions here. */
function useSource(
	watchSource: Watch | undefined,
	workspacePath: string,
	path: string | null,
	active: boolean
) {
	const visible = usePageVisible();
	const [source, setSource] = useState<Source>({ kind: 'unknown' });

	useEffect(() => {
		if (!watchSource || !path || !active || !visible) return;

		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const watch = async () => {
			try {
				await watchSource(
					{ workspacePath, path },
					{
						signal,
						onEvent: (event) => {
							setSource(
								event.kind === 'snapshot'
									? { kind: 'found', version: event.version }
									: { kind: 'missing', message: event.message }
							);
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
	}, [watchSource, workspacePath, path, active, visible]);

	return source;
}
