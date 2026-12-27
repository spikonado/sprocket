import ArtifactMenu from '$lib/components/artifact-menu';
import { ARTIFACT_TYPE_ICONS } from '$lib/components/artifact-reference';
import {
	Box,
	Columns2,
	FileCode,
	Files,
	FileText,
	FolderTree,
	Fullscreen,
	Globe,
	MessageSquare,
	Plus,
	Rows2,
	SquarePlus,
	X,
	type LucideIcon
} from 'lucide-react';
import {
	Activity,
	memo,
	useCallback,
	useEffect,
	useRef,
	useState,
	type PointerEvent as ReactPointerEvent,
	type ReactNode
} from 'react';
import ArtifactDisplay from '$lib/components/home/artifact-display';
import BrowserView, { type BrowserApi } from '$lib/components/home/browser-view';
import ConfirmDialog from '$lib/components/home/confirm-dialog';
import FileEditor, { type FileEditorApi } from '$lib/components/home/file-editor';
import FilesView, { type FilesApi } from '$lib/components/home/files-view';
import SidePanelSplitDivider from '$lib/components/home/side-panel-split-divider';
import type { ArtifactContent, ArtifactEntry } from '$lib/chat/artifacts';
import type { ArtifactPanel } from '$lib/home/artifact-panel';
import {
	layoutRects,
	leafName,
	MIN_PANE_SIZE,
	removePane,
	type DropSide,
	type FractionalRect,
	type SidePanelContentView,
	type SidePanelLayout,
	type SidePanelPane,
	type SidePanelTab,
	type SplitDirection
} from '$lib/chat/side-panel';
import { MODEL_FILE } from '$lib/viewer-3d/formats';
import { detectMediaKind, PDF_FILE } from '$lib/media/formats';
import { MEDIA_ICONS } from '$lib/media/icons';
import { cn } from '$lib/utils';

type Props = {
	panel: ArtifactPanel;
	transcript: ReactNode;
	artifacts: ArtifactEntry[];
	artifactContents: ReadonlyMap<string, ArtifactContent>;
	workspacePath?: string;
	threadCwd?: string;
	onDeleteArtifact?: (artifactId: string) => Promise<void>;
	browserApi: BrowserApi | null;
	browserSession?: string | null;
	filesApi: (FilesApi & FileEditorApi) | null;
	loading?: boolean;
	error?: string | null;
	onOpenFullscreen: (key: string) => void;
};

const VIEWS: { id: Exclude<SidePanelContentView, 'file'>; label: string; icon: LucideIcon }[] = [
	{ id: 'artifacts', label: 'Artifacts', icon: Files },
	{ id: 'files', label: 'Files', icon: FolderTree },
	{ id: 'browser', label: 'Browser', icon: Globe }
];

const ICON_BUTTON =
	'touch-target text-muted-foreground hover:text-foreground hover:bg-hover-fill focus-visible:ring-ring rounded-md p-1 transition focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40';

const DRAG_THRESHOLD_PX = 6;
const SPLIT_EDGE_RATIO = 0.25;
const TABBAR_EDGE_SCROLL_PX = 28;
const TABBAR_SCROLL_STEP_PX = 8;

const DROP_PREVIEW_POSITION: Record<DropSide, string> = {
	left: 'inset-y-2 left-2 w-[calc(50%-0.75rem)]',
	right: 'inset-y-2 right-2 w-[calc(50%-0.75rem)]',
	top: 'inset-x-2 top-2 h-[calc(50%-0.75rem)]',
	bottom: 'inset-x-2 bottom-2 h-[calc(50%-0.75rem)]'
};

type TabDropTarget =
	| { type: 'tabbar'; paneId: string; gap: number }
	| { type: 'pane'; paneId: string }
	| { type: 'split'; paneId: string; side: DropSide };

type ActiveTabDrag = {
	tabId: string;
	x: number;
	y: number;
	offsetX: number;
	offsetY: number;
	target: TabDropTarget | null;
};

function canSplitPane(
	rect: FractionalRect,
	size: { width: number; height: number } | null,
	direction: SplitDirection
) {
	if (!size) return true;

	return (
		(direction === 'row' ? rect.width * size.width : rect.height * size.height) >=
		2 * MIN_PANE_SIZE[direction]
	);
}

function hitTestTabDrop(
	containerEl: HTMLElement,
	layout: SidePanelLayout,
	panes: { pane: SidePanelPane; rect: FractionalRect }[],
	size: { width: number; height: number } | null,
	tabId: string,
	sourcePaneId: string,
	clientX: number,
	clientY: number
): TabDropTarget | null {
	for (const { pane, rect } of panes) {
		const paneEl = containerEl.querySelector<HTMLElement>(`[data-side-panel-pane="${pane.id}"]`);

		if (!paneEl) continue;
		const paneRect = paneEl.getBoundingClientRect();

		if (
			clientX < paneRect.left ||
			clientX > paneRect.right ||
			clientY < paneRect.top ||
			clientY > paneRect.bottom
		) {
			continue;
		}

		const headerEl = paneEl.querySelector<HTMLElement>(`[data-side-panel-header="${pane.id}"]`);
		const headerRect = headerEl?.getBoundingClientRect();

		if (headerEl && headerRect && clientY <= headerRect.bottom) {
			const tabElements = headerEl.querySelectorAll<HTMLElement>('[data-side-panel-tab]');
			let gap = pane.tabs.length;

			for (let i = 0; i < tabElements.length; i++) {
				const tabRect = tabElements[i]!.getBoundingClientRect();

				if (clientX < tabRect.left + tabRect.width / 2) {
					gap = i;
					break;
				}
			}

			if (pane.id === sourcePaneId) {
				const sourceIndex = pane.tabs.findIndex((tab) => tab.id === tabId);

				if (gap === sourceIndex || gap === sourceIndex + 1) return null;
			}

			return { type: 'tabbar', paneId: pane.id, gap };
		}

		const bodyTop = headerRect ? headerRect.bottom : paneRect.top;
		const bodyHeight = paneRect.bottom - bodyTop;

		if (
			paneRect.width <= 0 ||
			bodyHeight <= 0 ||
			(pane.id === sourcePaneId && pane.tabs.length === 1)
		) {
			return null;
		}

		const rx = (clientX - paneRect.left) / paneRect.width;
		const ry = (clientY - bodyTop) / bodyHeight;
		const sourcePane = panes.find((entry) => entry.pane.id === sourcePaneId)?.pane;
		let splitRect = rect;

		if (sourcePane?.tabs.length === 1 && pane.id !== sourcePaneId) {
			const projected = removePane(layout, sourcePaneId);

			splitRect =
				(projected &&
					layoutRects(projected).panes.find((entry) => entry.pane.id === pane.id)?.rect) ??
				rect;
		}

		const canSplitRight = canSplitPane(splitRect, size, 'row');
		const canSplitDown = canSplitPane(splitRect, size, 'column');

		const candidates: { side: DropSide; distance: number }[] = [];

		if (canSplitRight) {
			if (rx <= SPLIT_EDGE_RATIO) candidates.push({ side: 'left', distance: rx });

			if (rx >= 1 - SPLIT_EDGE_RATIO) candidates.push({ side: 'right', distance: 1 - rx });
		}

		if (canSplitDown) {
			if (ry <= SPLIT_EDGE_RATIO) candidates.push({ side: 'top', distance: ry });

			if (ry >= 1 - SPLIT_EDGE_RATIO) candidates.push({ side: 'bottom', distance: 1 - ry });
		}

		if (candidates.length > 0) {
			candidates.sort((a, b) => a.distance - b.distance);

			return { type: 'split', paneId: pane.id, side: candidates[0]!.side };
		}

		return pane.id !== sourcePaneId ? { type: 'pane', paneId: pane.id } : null;
	}

	return null;
}

// scrollIntoView would also scroll every ancestor, including a page that embeds the app in an iframe.
function revealInTabList(tab: HTMLElement) {
	const list = tab.closest<HTMLElement>('[role="tablist"]');

	if (!list) return;

	const tabRect = tab.getBoundingClientRect();
	const listRect = list.getBoundingClientRect();

	if (tabRect.left < listRect.left) list.scrollLeft -= listRect.left - tabRect.left;
	else if (tabRect.right > listRect.right) list.scrollLeft += tabRect.right - listRect.right;
}

function tabIndexForKey(key: string, index: number, count: number) {
	switch (key) {
		case 'ArrowLeft':
			return (index - 1 + count) % count;
		case 'ArrowRight':
			return (index + 1) % count;
		case 'Home':
			return 0;
		case 'End':
			return count - 1;
		default:
			return null;
	}
}

function fileIcon(path: string) {
	const mediaKind = detectMediaKind(path);

	if (mediaKind) return MEDIA_ICONS[mediaKind];

	if (PDF_FILE.test(path)) return FileText;

	return MODEL_FILE.test(path) ? Box : FileCode;
}

function tabHeading(tab: SidePanelTab, artifacts: ArtifactEntry[]) {
	if (tab.view === 'transcript') return { label: 'Thread', icon: MessageSquare };

	const artifact =
		tab.view === 'artifacts' ? artifacts.find((item) => item.key === tab.selectedKey) : undefined;

	if (artifact) return { label: artifact.title, icon: ARTIFACT_TYPE_ICONS[artifact.artifactType] };

	if (tab.view === 'file' && tab.file) {
		return {
			label: leafName(tab.file.path),
			title: tab.file.path,
			icon: fileIcon(tab.file.path)
		};
	}

	return VIEWS.find((item) => item.id === tab.view) ?? { label: 'New tab', icon: SquarePlus };
}

export default function SidePanel(props: Props) {
	const { panel } = props;
	const activePaneId = panel.activePane.id;

	const container = useRef<HTMLDivElement>(null);
	const focusNewPane = useRef(false);
	const focusDroppedTabId = useRef<string | null>(null);
	const suppressClick = useRef(false);
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);
	const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);
	const [drag, setDrag] = useState<ActiveTabDrag | null>(null);
	const { panes, splits } = layoutRects(panel.panel.layout);
	const activeTabId = panes.find(({ pane }) => pane.id === activePaneId)?.pane.activeTabId;
	const previousPaneCount = useRef(panes.length);
	const latest = useRef({ panes, size, panel });
	latest.current = { panes, size, panel };
	const dragCleanup = useRef<(() => void) | null>(null);

	const takeNewPaneFocus = useCallback(() => {
		const take = focusNewPane.current;
		focusNewPane.current = false;

		return take;
	}, []);

	useEffect(() => {
		const element = container.current;

		if (!element || !globalThis.ResizeObserver) return;

		const observer = new ResizeObserver(() =>
			setSize({ width: element.clientWidth, height: element.clientHeight })
		);

		observer.observe(element);

		return () => observer.disconnect();
	}, []);

	// Iframe clicks never reach the panes' capture handlers; the window blurs instead.
	useEffect(() => {
		const onBlur = () =>
			setTimeout(() => {
				const frame = document.activeElement;

				if (!(frame instanceof HTMLIFrameElement)) return;

				const paneId = frame.closest<HTMLElement>('[data-side-panel-pane]')?.dataset.sidePanelPane;

				if (paneId) panel.focusPane(paneId);
			});

		window.addEventListener('blur', onBlur);

		return () => window.removeEventListener('blur', onBlur);
	}, [panel]);

	useEffect(() => {
		const paneClosed = panes.length < previousPaneCount.current;
		previousPaneCount.current = panes.length;

		if (paneClosed && document.activeElement === document.body) {
			document.getElementById(`side-panel-tab-${activeTabId}`)?.focus();
		}
	}, [panes.length, activeTabId]);

	useEffect(() => {
		const id = focusDroppedTabId.current;

		if (!id) return;
		focusDroppedTabId.current = null;
		document.getElementById(`side-panel-tab-${id}`)?.focus();
	}, [panel.panel]);

	useEffect(() => () => dragCleanup.current?.(), []);

	const startTabDrag = useCallback(
		(tabId: string, sourcePaneId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
			// Touch pointers scroll the overflowing tab strip instead of dragging tabs.
			if (event.button !== 0 || event.pointerType === 'touch') return;

			dragCleanup.current?.();

			const pointerId = event.pointerId;
			const startX = event.clientX;
			const startY = event.clientY;
			const tabRect = event.currentTarget.getBoundingClientRect();
			const offsetX = Math.max(0, Math.min(startX - tabRect.left, tabRect.width));
			const offsetY = Math.max(0, Math.min(startY - tabRect.top, tabRect.height));
			let current: ActiveTabDrag | null = null;
			let scrollFrame: number | null = null;

			const stopScroll = () => {
				if (scrollFrame !== null) {
					cancelAnimationFrame(scrollFrame);
					scrollFrame = null;
				}
			};

			const cleanup = () => {
				stopScroll();
				window.removeEventListener('pointermove', onPointerMove);
				window.removeEventListener('pointerup', onPointerUp);
				window.removeEventListener('pointercancel', finishDrag);
				window.removeEventListener('keydown', onKeyDown);
				window.removeEventListener('blur', finishDrag);
				dragCleanup.current = null;
			};

			const finishDrag = () => {
				const finished = current;
				cleanup();
				current = null;
				setDrag(null);

				if (finished) {
					setTimeout(() => {
						suppressClick.current = false;
					}, 0);
				}

				return finished;
			};

			const onKeyDown = (keyEvent: KeyboardEvent) => {
				if (keyEvent.key === 'Escape') {
					keyEvent.preventDefault();
					finishDrag();
				}
			};

			const updateDrag = (clientX: number, clientY: number) => {
				const containerEl = container.current;
				const { panes: currentPanes, size: currentSize, panel: currentPanel } = latest.current;

				const target = containerEl
					? hitTestTabDrop(
							containerEl,
							currentPanel.panel.layout,
							currentPanes,
							currentSize,
							tabId,
							sourcePaneId,
							clientX,
							clientY
						)
					: null;

				current = {
					tabId,
					x: clientX,
					y: clientY,
					offsetX,
					offsetY,
					target
				};
				setDrag(current);

				const tablist = containerEl
					? [...containerEl.querySelectorAll<HTMLElement>('[data-side-panel-header]')]
							.find((header) => {
								const headerRect = header.getBoundingClientRect();

								return (
									clientX >= headerRect.left &&
									clientX <= headerRect.right &&
									clientY >= headerRect.top &&
									clientY <= headerRect.bottom
								);
							})
							?.querySelector<HTMLElement>('[role="tablist"]')
					: null;

				if (tablist && tablist.scrollWidth > tablist.clientWidth) {
					const stripRect = tablist.getBoundingClientRect();
					let delta = 0;

					if (clientX < stripRect.left + TABBAR_EDGE_SCROLL_PX && tablist.scrollLeft > 0) {
						delta = -TABBAR_SCROLL_STEP_PX;
					} else if (
						clientX > stripRect.right - TABBAR_EDGE_SCROLL_PX &&
						tablist.scrollLeft + tablist.clientWidth < tablist.scrollWidth
					) {
						delta = TABBAR_SCROLL_STEP_PX;
					}

					if (delta !== 0) {
						if (scrollFrame === null) {
							scrollFrame = requestAnimationFrame(() => {
								scrollFrame = null;

								if (!current) return;
								tablist.scrollLeft += delta;
								updateDrag(current.x, current.y);
							});
						}

						return;
					}
				}

				stopScroll();
			};

			const onPointerMove = (moveEvent: PointerEvent) => {
				if (moveEvent.pointerId !== pointerId) return;

				if (!current) {
					const dx = moveEvent.clientX - startX;
					const dy = moveEvent.clientY - startY;

					if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
					suppressClick.current = true;
				}

				updateDrag(moveEvent.clientX, moveEvent.clientY);
			};

			const onPointerUp = (upEvent: PointerEvent) => {
				if (upEvent.pointerId !== pointerId) return;
				const target = finishDrag()?.target;
				const { panes: currentPanes, panel: currentPanel } = latest.current;

				if (!target) return;

				if (target.type === 'split' || target.paneId !== sourcePaneId) {
					focusDroppedTabId.current = tabId;
				}

				if (target.type === 'tabbar') {
					const sourcePane = currentPanes.find(({ pane }) => pane.id === sourcePaneId)?.pane;
					const sourceIndex = sourcePane?.tabs.findIndex((tab) => tab.id === tabId) ?? -1;

					const index =
						target.paneId === sourcePaneId && sourceIndex !== -1 && sourceIndex < target.gap
							? target.gap - 1
							: target.gap;

					currentPanel.moveTab(tabId, target.paneId, index);
				} else if (target.type === 'pane') {
					currentPanel.moveTab(tabId, target.paneId);
				} else {
					currentPanel.splitWithTab(tabId, target.paneId, target.side);
				}
			};

			dragCleanup.current = cleanup;
			window.addEventListener('pointermove', onPointerMove);
			window.addEventListener('pointerup', onPointerUp);
			window.addEventListener('pointercancel', finishDrag);
			window.addEventListener('keydown', onKeyDown);
			window.addEventListener('blur', finishDrag);
		},
		[]
	);

	function requestCloseTab(id: string) {
		const tab = panes.flatMap(({ pane }) => pane.tabs).find((candidate) => candidate.id === id);

		if (tab?.draft) setConfirmCloseId(id);
		else panel.closeTab(id);
	}

	const draggedTab = drag ? panel.tabs.find((tab) => tab.id === drag.tabId) : undefined;

	const draggedHeading = draggedTab ? tabHeading(draggedTab, props.artifacts) : null;

	return (
		<div ref={container} className="bg-background relative h-full min-h-0 w-full overflow-clip">
			{/* Panes render flat, keyed by id, so splitting never remounts a pane's browser or editor. */}
			{panes.map(({ pane, rect }) => (
				<Pane
					key={pane.id}
					{...props}
					pane={pane}
					rect={rect}
					focused={panes.length === 1 || pane.id === activePaneId}
					canSplitRight={canSplitPane(rect, size, 'row')}
					canSplitDown={canSplitPane(rect, size, 'column')}
					draggingTabId={drag?.tabId ?? null}
					dropTarget={drag?.target?.paneId === pane.id ? drag.target : null}
					onStartTabDrag={startTabDrag}
					shouldSuppressClick={() => suppressClick.current}
					onSplit={(direction) => {
						focusNewPane.current = true;
						panel.splitPane(pane.id, direction);
					}}
					takeNewPaneFocus={takeNewPaneFocus}
					onRequestCloseTab={requestCloseTab}
				/>
			))}
			{splits.map(({ split, rect }) => (
				<SidePanelSplitDivider
					key={split.id}
					split={split}
					rect={rect}
					container={container}
					onResize={(ratio) => panel.resizeSplit(split.id, ratio)}
				/>
			))}
			{drag && draggedHeading ? (
				<>
					<div className="fixed inset-0 z-40 cursor-grabbing select-none" />
					<div
						aria-hidden="true"
						style={{ left: drag.x - drag.offsetX, top: drag.y - drag.offsetY }}
						className="bg-popover text-popover-foreground border-border pointer-events-none fixed z-50 flex max-w-44 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs shadow-md"
					>
						<draggedHeading.icon className="size-3.5 shrink-0" aria-hidden="true" />
						<span className="truncate">{draggedHeading.label}</span>
					</div>
				</>
			) : null}
			{confirmCloseId ? (
				<ConfirmDialog
					title="Discard unsaved changes?"
					description="This file has edits that haven’t been saved. Closing the tab discards them."
					confirmLabel="Discard and close"
					destructive
					onCancel={() => setConfirmCloseId(null)}
					onConfirm={() => {
						setConfirmCloseId(null);
						panel.closeTab(confirmCloseId);
					}}
				/>
			) : null}
		</div>
	);
}

function Pane({
	pane,
	rect,
	focused,
	canSplitRight,
	canSplitDown,
	draggingTabId,
	dropTarget,
	onStartTabDrag,
	shouldSuppressClick,
	onSplit,
	takeNewPaneFocus,
	onRequestCloseTab,
	...content
}: Props & {
	pane: SidePanelPane;
	rect: FractionalRect;
	focused: boolean;
	canSplitRight: boolean;
	canSplitDown: boolean;
	draggingTabId: string | null;
	dropTarget: TabDropTarget | null;
	onStartTabDrag: (
		tabId: string,
		paneId: string,
		event: ReactPointerEvent<HTMLButtonElement>
	) => void;
	shouldSuppressClick: () => boolean;
	onSplit: (direction: SplitDirection) => void;
	takeNewPaneFocus: () => boolean;
	onRequestCloseTab: (id: string) => void;
}) {
	const focusActiveTab = useRef(false);
	const { panel, artifacts } = content;
	const { tabs, activeTabId } = pane;
	const floating = tabs.find((tab) => tab.id === activeTabId)?.view === 'transcript';
	const dropGap = dropTarget?.type === 'tabbar' ? dropTarget.gap : null;

	useEffect(() => {
		const tab = document.getElementById(`side-panel-tab-${activeTabId}`);

		if (tab) revealInTabList(tab);

		if (focusActiveTab.current || takeNewPaneFocus()) {
			focusActiveTab.current = false;
			tab?.focus();
		}
	}, [activeTabId, tabs.length, takeNewPaneFocus]);

	return (
		<div
			style={{
				left: `${rect.left * 100}%`,
				top: `${rect.top * 100}%`,
				width: `${rect.width * 100}%`,
				height: `${rect.height * 100}%`
			}}
			className="absolute flex min-h-0 min-w-0 flex-col overflow-clip"
			data-side-panel-pane={pane.id}
			onPointerDownCapture={() => panel.focusPane(pane.id)}
			onFocusCapture={() => panel.focusPane(pane.id)}
		>
			{floating && (
				<div className="transcript-fade pointer-events-none absolute inset-x-0 top-0 z-10 h-16 rotate-180" />
			)}
			<div
				data-side-panel-header={pane.id}
				className={cn(
					'flex h-10 shrink-0 items-center gap-1 px-2',
					floating
						? 'pointer-events-none absolute inset-x-0 top-0 z-10 *:pointer-events-auto'
						: 'border-hairline border-b',
					rect.left === 0 && rect.top === 0 && 'in-[.sidebar-hidden]:pl-14'
				)}
			>
				<div
					role="tablist"
					aria-label="Workspace tabs"
					className="flex min-w-0 items-center gap-1 overflow-x-auto"
					onKeyDown={(event) => {
						const index = tabIndexForKey(
							event.key,
							tabs.findIndex((tab) => tab.id === activeTabId),
							tabs.length
						);

						if (index === null) return;
						event.preventDefault();

						const next = tabs[index]!;

						if (next.id === activeTabId) return;
						focusActiveTab.current = true;
						panel.activateTab(next.id);
					}}
				>
					{tabs.map((tab, index) => {
						const heading = tabHeading(tab, artifacts);
						const active = tab.id === activeTabId;
						const closable = tab.view !== 'transcript';
						const dragging = draggingTabId === tab.id;

						return (
							<div
								key={tab.id}
								data-side-panel-tab={tab.id}
								className={cn(
									'group relative flex max-w-40 min-w-20 shrink items-center rounded-md text-xs transition',
									active
										? `text-foreground ${focused ? 'bg-muted' : 'bg-muted/50'}`
										: 'text-muted-foreground hover:bg-hover-fill hover:text-foreground',
									dragging && 'opacity-40'
								)}
							>
								{dropGap === index ? (
									<div
										aria-hidden="true"
										className={cn(
											'bg-ring pointer-events-none absolute inset-y-1 z-20 w-0.5 rounded-full',
											index === 0 ? 'left-0' : '-left-[3px]'
										)}
									/>
								) : null}
								<button
									type="button"
									role="tab"
									id={`side-panel-tab-${tab.id}`}
									aria-selected={active}
									aria-controls={`side-panel-tabpanel-${tab.id}`}
									tabIndex={active ? 0 : -1}
									title={'title' in heading ? heading.title : heading.label}
									onPointerDown={(event) => onStartTabDrag(tab.id, pane.id, event)}
									onClick={() => {
										if (!shouldSuppressClick()) panel.activateTab(tab.id);
									}}
									onAuxClick={(event) => {
										if (event.button === 1) onRequestCloseTab(tab.id);
									}}
									className={`focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 pl-2.5 select-none focus-visible:ring-2 focus-visible:outline-none ${closable ? '' : 'pr-2.5'}`}
								>
									<heading.icon className="size-3.5 shrink-0" aria-hidden="true" />
									<span className="truncate">{heading.label}</span>
									{tab.draft ? (
										<span
											className="bg-foreground/70 size-1.5 shrink-0 rounded-full"
											aria-label="Unsaved changes"
										/>
									) : null}
								</button>
								{closable ? (
									<button
										type="button"
										tabIndex={active ? 0 : -1}
										onClick={() => {
											focusActiveTab.current = true;
											onRequestCloseTab(tab.id);
										}}
										aria-label={`Close ${heading.label} tab`}
										title="Close tab"
										className={`hover:bg-hover-fill focus-visible:ring-ring touch:opacity-100 mx-0.5 shrink-0 rounded p-0.5 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:outline-none ${active ? '' : 'opacity-0'}`}
									>
										<X className="size-3" aria-hidden="true" />
									</button>
								) : null}
								{index === tabs.length - 1 && dropGap === tabs.length ? (
									<div
										aria-hidden="true"
										className="bg-ring pointer-events-none absolute inset-y-1 right-0 z-20 w-0.5 rounded-full"
									/>
								) : null}
							</div>
						);
					})}
				</div>
				<button
					type="button"
					className={ICON_BUTTON}
					data-ph-capture-attribute-action="new_side_panel_tab"
					onClick={() => panel.newTab(pane.id)}
					aria-label="New tab"
					title="New tab"
				>
					<Plus className="size-4" aria-hidden="true" />
				</button>
				<button
					type="button"
					className={`${ICON_BUTTON} ml-auto`}
					data-ph-capture-attribute-action="split_side_panel"
					data-ph-capture-attribute-split_direction="row"
					onClick={() => onSplit('row')}
					disabled={!canSplitRight}
					aria-label="Split right"
					title={canSplitRight ? 'Split right' : 'Widen the panel to split right'}
				>
					<Columns2 className="size-4" aria-hidden="true" />
				</button>
				<button
					type="button"
					className={ICON_BUTTON}
					data-ph-capture-attribute-action="split_side_panel"
					data-ph-capture-attribute-split_direction="column"
					onClick={() => onSplit('column')}
					disabled={!canSplitDown}
					aria-label="Split down"
					title={canSplitDown ? 'Split down' : 'Make the panel taller to split down'}
				>
					<Rows2 className="size-4" aria-hidden="true" />
				</button>
			</div>
			{tabs.map((tab) => (
				<TabPanel key={tab.id} {...content} tab={tab} visible={tab.id === activeTabId} />
			))}
			{dropTarget && dropTarget.type !== 'tabbar' ? (
				<div
					aria-hidden="true"
					data-side-panel-drop-preview={dropTarget.type === 'split' ? dropTarget.side : 'pane'}
					className="pointer-events-none absolute inset-x-0 top-10 bottom-0 z-30"
				>
					<div
						className={cn(
							'border-ring/70 bg-ring/15 absolute rounded-lg border-2 transition-all duration-100',
							dropTarget.type === 'split' ? DROP_PREVIEW_POSITION[dropTarget.side] : 'inset-2'
						)}
					/>
				</div>
			) : null}
		</div>
	);
}

// A hidden tab keeps its state but skips renders until it shows again.
const TabPanel = memo(
	function TabPanel({
		tab,
		visible,
		panel,
		transcript,
		artifacts,
		artifactContents,
		workspacePath,
		threadCwd,
		onDeleteArtifact,
		browserApi,
		browserSession,
		filesApi,
		loading = false,
		error = null,
		onOpenFullscreen
	}: Props & { tab: SidePanelTab; visible: boolean }) {
		return (
			<section
				id={`side-panel-tabpanel-${tab.id}`}
				role="tabpanel"
				aria-labelledby={`side-panel-tab-${tab.id}`}
				hidden={!visible}
				tabIndex={-1}
				className="flex min-h-0 flex-1 flex-col overflow-clip focus:outline-none"
			>
				{tab.view === null ? (
					<div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
						<ul aria-label="Open a view" className="grid w-full max-w-84 grid-cols-2 gap-4">
							{VIEWS.map((item) => (
								<li key={item.id}>
									<button
										type="button"
										data-ph-capture-attribute-action="choose_side_panel_view"
										data-ph-capture-attribute-side_panel_view={item.id}
										onClick={(event) => {
											panel.updateTab(tab.id, { view: item.id });
											event.currentTarget.closest<HTMLElement>('[role="tabpanel"]')?.focus();
										}}
										className="border-hairline text-muted-foreground hover:bg-hover-fill hover:text-foreground focus-visible:ring-ring flex h-32 w-full flex-col items-center justify-center gap-3 rounded-xl border transition focus-visible:ring-2 focus-visible:outline-none"
									>
										<item.icon className="size-5" strokeWidth={1.5} aria-hidden="true" />
										<span className="text-sm">{item.label}</span>
									</button>
								</li>
							))}
						</ul>
					</div>
				) : tab.view === 'transcript' ? (
					// Transcript rows subscribe to their store directly, which the memo above can't pause.
					<Activity mode={visible ? 'visible' : 'hidden'}>{transcript}</Activity>
				) : tab.view === 'browser' ? (
					// The dashboard iframe streams the browser on the page's main thread, even when hidden.
					visible && <BrowserView browserApi={browserApi} session={browserSession} />
				) : tab.view === 'files' ? (
					<FilesView
						api={filesApi}
						projectPath={workspacePath}
						threadCwd={threadCwd}
						location={tab.directory}
						onLocationChange={(directory) => panel.updateTab(tab.id, { directory })}
						active={visible}
						onOpenFile={(file) => panel.openFile(file)}
						onRenamed={(root, from, to) => panel.renameFile(root, from, to)}
						onDeleted={(root, path) => panel.closeFile(root, path)}
					/>
				) : tab.view === 'file' && tab.file ? (
					<FileEditor
						api={filesApi}
						file={tab.file}
						initialDraft={tab.draft}
						saved={tab.saved}
						active={visible}
						onDraftChange={(draft) => panel.setFileDraft(tab.id, draft)}
						onSaved={(doc, version) => panel.fileSaved(tab.id, doc, version)}
					/>
				) : (
					<ArtifactsView
						artifacts={artifacts}
						artifactContents={artifactContents}
						selectedKey={tab.selectedKey}
						workspacePath={workspacePath}
						loading={loading}
						error={error}
						onSelect={(key) => panel.updateTab(tab.id, { selectedKey: key })}
						onBack={() => panel.updateTab(tab.id, { selectedKey: null })}
						onOpenFullscreen={onOpenFullscreen}
						onDeleteArtifact={onDeleteArtifact}
					/>
				)}
			</section>
		);
	},
	(previous, next) => !previous.visible && !next.visible
);

function ArtifactsView({
	artifacts,
	artifactContents,
	selectedKey,
	workspacePath,
	loading,
	error,
	onSelect,
	onBack,
	onOpenFullscreen,
	onDeleteArtifact
}: {
	artifacts: ArtifactEntry[];
	artifactContents: ReadonlyMap<string, ArtifactContent>;
	selectedKey: string | null;
	workspacePath?: string;
	loading: boolean;
	error: string | null;
	onSelect: (key: string) => void;
	onBack: () => void;
	onOpenFullscreen: (key: string) => void;
	onDeleteArtifact?: (artifactId: string) => Promise<void>;
}) {
	const selected = artifacts.find((artifact) => artifact.key === selectedKey) ?? null;

	return (
		<>
			{error ? (
				<p role="alert" className="border-b px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
					{error}
				</p>
			) : null}
			{selected ? (
				<div className="flex min-h-0 flex-1 flex-col p-3">
					<ArtifactDisplay
						title={selected.title}
						artifactType={selected.artifactType}
						content={artifactContents.get(selected.key) ?? { status: 'loading' }}
						workspacePath={workspacePath}
						variant="full"
						onOpenFullscreen={() => onOpenFullscreen(selected.key)}
						onBack={onBack}
						onDelete={onDeleteArtifact ? () => onDeleteArtifact(selected.key) : undefined}
					/>
				</div>
			) : (
				<div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
					{artifacts.length === 0 ? (
						<p role={loading ? 'status' : undefined} className="text-muted-foreground p-3 text-sm">
							{loading ? 'Loading artifacts…' : 'No artifacts yet.'}
						</p>
					) : (
						artifacts.map((artifact) => {
							const TypeIcon = ARTIFACT_TYPE_ICONS[artifact.artifactType];

							return (
								<div
									key={artifact.key}
									className="group hover:bg-muted focus-within:bg-muted flex items-center gap-2 rounded-md px-2 py-1.5"
								>
									<ArtifactMenu
										trigger="context"
										title={artifact.title}
										onDelete={onDeleteArtifact ? () => onDeleteArtifact(artifact.key) : undefined}
									>
										<button
											type="button"
											className="flex min-w-0 flex-1 items-center gap-2 text-left"
											onClick={() => onSelect(artifact.key)}
										>
											<TypeIcon
												className="text-muted-foreground size-3.5 shrink-0"
												aria-hidden="true"
											/>
											<span className="flex min-w-0 flex-1 flex-col">
												<span className="flex min-w-0 items-center gap-2">
													<span className="text-foreground min-w-0 truncate text-sm">
														{artifact.title}
													</span>
													<span className="text-muted-foreground shrink-0 text-[11px]">
														{artifact.artifactType}
													</span>
												</span>
											</span>
										</button>
									</ArtifactMenu>
									<button
										type="button"
										className="touch-target text-muted-foreground hover:text-foreground touch:opacity-100 shrink-0 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 focus:opacity-100"
										onClick={() => onOpenFullscreen(artifact.key)}
										aria-label={`Open ${artifact.title} fullscreen`}
										title="Open fullscreen"
									>
										<Fullscreen className="size-3.5" aria-hidden="true" />
									</button>
								</div>
							);
						})
					)}
				</div>
			)}
		</>
	);
}
