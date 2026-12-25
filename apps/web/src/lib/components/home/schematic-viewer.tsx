import { ChevronRight, ListTree, Maximize, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PropertiesPanel, PropertyRow } from '$lib/components/home/viewer-properties';
import ViewerStatusNotice, { type ViewerStatus } from '$lib/components/home/viewer-status';
import { SceneViewerClient } from '$lib/kicad-viewer/client';
import type { PickResult } from '$lib/kicad-viewer/protocol';
import type { SchematicItem, SchematicPage } from '$lib/kicad-viewer/scene';
import { SceneLoader } from '$lib/kicad-viewer/scene-loader';
import { childPages, pageTrail } from '$lib/kicad-viewer/schematic';
import type { LocalApi } from '$lib/types/sprocket';
import { useEscapeLayer } from '$lib/use-escape-layer';
import { VIEWER_PANEL, ViewerToolbar, ViewerToolButton } from '$lib/viewer-3d/toolbar';

type SchematicPick = Extract<PickResult, { kind: 'schematic' }>;

/** One page at a time. The worker keeps each page's camera and the shown page across reloads. */
export default function SchematicViewer({
	api,
	workspacePath,
	path,
	snapshot,
	missing,
	shown,
	belowToggle
}: {
	api: Pick<LocalApi, 'kicadSchematic'>;
	workspacePath: string;
	path: string;
	snapshot: { version: string } | null;
	/** Why the watch can't see the schematic, shown over the last drawing. */
	missing: string | null;
	shown: boolean;
	/** Leaves room for the view toggle in the top left corner. */
	belowToggle: boolean;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const viewer = useRef<SceneViewerClient | null>(null);
	const loader = useRef<SceneLoader | null>(null);
	const [status, setStatus] = useState<ViewerStatus>({ kind: 'loading' });
	const [pages, setPages] = useState<SchematicPage[] | null>(null);
	const [page, setPage] = useState(0);
	const [pick, setPick] = useState<SchematicPick | null>(null);
	const [sheetsOpen, setSheetsOpen] = useState(false);

	useEffect(() => {
		const container = containerRef.current;

		if (!container) return;

		const client = new SceneViewerClient(container, {
			onLoaded: (scene) => {
				if (scene.kind !== 'schematic') return;
				setPages(scene.pages);
				setPage(scene.page);
				setStatus({ kind: 'ready' });
			},
			onPick: (next) => setPick(next?.kind === 'schematic' ? next : null),
			onEnter: setPage,
			onError: (_, message) => setStatus({ kind: 'error', message })
		});

		viewer.current = client;
		loader.current = new SceneLoader(
			client,
			(signal) => api.kicadSchematic({ workspacePath, path }, signal),
			setStatus,
			'Could not open the schematic.'
		);

		return () => {
			loader.current?.dispose();
			loader.current = null;
			client.dispose();
			viewer.current = null;
		};
	}, [api, workspacePath, path]);

	useEffect(() => loader.current?.update(snapshot?.version ?? null), [snapshot]);

	useEffect(() => {
		viewer.current?.show(shown ? '2d' : null);
	}, [api, workspacePath, path, shown]);

	useEscapeLayer(() => viewer.current?.clearSelection(), shown && pick !== null);

	function open(next: number) {
		if (!pages?.[next]) return;
		setPage(next);
		viewer.current?.showPage(pages[next].path);
	}

	const current = pages?.[page];

	return (
		<div
			ref={containerRef}
			className="bg-background absolute inset-0 z-10 overflow-hidden"
			hidden={!shown}
			role="region"
			aria-label={`Schematic viewer for ${path}`}
		>
			{pages && current && shown && (
				<>
					<div className="absolute top-3 right-3 z-10 flex max-h-[calc(100%-1.5rem)] w-56 flex-col items-end gap-2">
						<ViewerToolbar label="Schematic tools">
							{pages.length > 1 && (
								<ViewerToolButton
									label="Sheets"
									pressed={sheetsOpen}
									onClick={() => setSheetsOpen(!sheetsOpen)}
								>
									<ListTree className="size-3.5" aria-hidden="true" />
								</ViewerToolButton>
							)}
							<ViewerToolButton label="Fit page" onClick={() => viewer.current?.fit('2d')}>
								<Maximize className="size-3.5" aria-hidden="true" />
							</ViewerToolButton>
						</ViewerToolbar>
						{sheetsOpen && pages.length > 1 && (
							<SheetTree pages={pages} page={page} onOpen={open} />
						)}
					</div>
					<div
						className={`absolute left-3 z-10 flex max-w-[calc(100%-17rem)] flex-col items-start gap-2 ${belowToggle ? 'top-12' : 'top-3'}`}
					>
						{pages.length > 1 && <Breadcrumbs pages={pages} page={page} onOpen={open} />}
						{pick && (
							<Properties
								pick={pick}
								pages={pages}
								onOpen={open}
								onClose={() => viewer.current?.clearSelection()}
							/>
						)}
					</div>
				</>
			)}
			<ViewerStatusNotice
				status={
					missing
						? { kind: 'error', message: missing }
						: status.kind === 'ready' && current?.error
							? { kind: 'error', message: `Couldn’t read ${current.file}: ${current.error}` }
							: status
				}
				drawn={pages !== null}
				opening="Opening the schematic…"
			/>
		</div>
	);
}

function Breadcrumbs({
	pages,
	page,
	onOpen
}: {
	pages: SchematicPage[];
	page: number;
	onOpen: (page: number) => void;
}) {
	const trail = pageTrail(pages, page);

	return (
		<nav aria-label="Sheet path" className={`${VIEWER_PANEL} max-w-full px-1 py-0.5`}>
			<ol className="flex min-w-0 items-center">
				{trail.map((crumb, position) => (
					<li key={crumb} className="flex min-w-0 items-center">
						{position > 0 && (
							<ChevronRight className="text-muted-foreground size-3 shrink-0" aria-hidden="true" />
						)}
						<button
							type="button"
							aria-current={crumb === page ? 'page' : undefined}
							onClick={() => onOpen(crumb)}
							className={`hover:bg-hover-fill focus-visible:ring-ring truncate rounded px-1.5 py-0.5 focus-visible:ring-2 focus-visible:outline-none ${crumb === page ? 'text-foreground' : 'text-muted-foreground'}`}
						>
							{pages[crumb].name}
						</button>
					</li>
				))}
			</ol>
		</nav>
	);
}

function SheetTree({
	pages,
	page,
	onOpen
}: {
	pages: SchematicPage[];
	page: number;
	onOpen: (page: number) => void;
}) {
	const children = childPages(pages);

	const branch = (sheet: number, depth: number) => (
		<li key={sheet}>
			<button
				type="button"
				aria-current={sheet === page ? 'page' : undefined}
				onClick={() => onOpen(sheet)}
				style={{ paddingLeft: `${0.375 + depth * 0.75}rem` }}
				className={`hover:bg-hover-fill focus-visible:ring-ring flex w-full items-center gap-2 rounded py-0.5 pr-1.5 text-left focus-visible:ring-2 focus-visible:outline-none ${sheet === page ? 'bg-hover-fill text-foreground' : 'text-muted-foreground'}`}
			>
				<span className="truncate">{pages[sheet].name}</span>
				{pages[sheet].error && (
					<TriangleAlert className="text-destructive size-3 shrink-0" aria-label="Unreadable" />
				)}
				<span className="ml-auto shrink-0 font-mono">{pages[sheet].number}</span>
			</button>
			{children[sheet].length > 0 && (
				<ul>{children[sheet].map((child) => branch(child, depth + 1))}</ul>
			)}
		</li>
	);

	return (
		<ul aria-label="Sheets" className={`${VIEWER_PANEL} min-h-0 w-full overflow-y-auto p-1`}>
			{branch(0, 0)}
		</ul>
	);
}

const LABEL_KINDS = {
	local: 'Label',
	global: 'Global label',
	hierarchical: 'Hierarchical label',
	directive: 'Directive label'
};

/** Fields that already have their own row. */
const SHOWN_FIELDS = new Set(['Reference', 'Value', 'Footprint']);

function Properties({
	pick,
	pages,
	onOpen,
	onClose
}: {
	pick: SchematicPick;
	pages: SchematicPage[];
	onOpen: (page: number) => void;
	onClose: () => void;
}) {
	const { item, parent } = pick;
	const [kind, title] = heading(item);
	const target = item.kind === 'sheet' ? item.target : null;

	return (
		<PropertiesPanel kind={kind} title={title} onClose={onClose} className="relative">
			{parent && <PropertyRow label={heading(parent)[0]} value={heading(parent)[1]} />}
			{item.kind === 'symbol' && (
				<>
					<PropertyRow label="Value" value={item.value} />
					<PropertyRow label="Footprint" value={item.footprint} />
					<PropertyRow label="Library" value={item.libId} />
					<PropertyRow label="DNP" value={item.dnp ? 'Yes' : null} />
					{item.fields
						.filter(([name]) => !SHOWN_FIELDS.has(name))
						.map(([name, value]) => (
							<PropertyRow key={name} label={name} value={value} />
						))}
				</>
			)}
			{item.kind === 'pin' && (
				<>
					<PropertyRow label="Name" value={item.name === '~' ? null : item.name} />
					<PropertyRow label="Type" value={item.electrical} />
				</>
			)}
			{item.kind === 'sheet' && (
				<>
					<PropertyRow label="File" value={item.file} />
					<PropertyRow label="Page" value={target === null ? null : pages[target].number} />
				</>
			)}
			{title === null && 'text' in item && <PropertyRow label="Text" value={item.text} />}
			{target !== null && (
				<button
					type="button"
					onClick={() => onOpen(target)}
					className="hover:bg-hover-fill focus-visible:ring-ring col-span-2 mt-1 rounded border border-current/15 px-2 py-0.5 focus-visible:ring-2 focus-visible:outline-none"
				>
					Open sheet
				</button>
			)}
		</PropertiesPanel>
	);
}

function heading(item: SchematicItem): [kind: string, title: string | null] {
	switch (item.kind) {
		case 'symbol':
			return ['Symbol', item.reference + (item.unit ?? '')];
		case 'pin':
			return ['Pin', item.number];
		case 'label':
			return [LABEL_KINDS[item.labelKind], item.text];
		case 'sheet':
			return ['Sheet', item.name];
		case 'sheetPin':
			return ['Sheet pin', item.text];
		case 'busEntry':
			return ['Bus entry', null];
		case 'noConnect':
			return ['No connect', null];
		default:
			return [item.kind[0].toUpperCase() + item.kind.slice(1), null];
	}
}
