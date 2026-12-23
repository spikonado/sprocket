import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { findCatalogModel } from '$lib/chat/model-catalog';
import {
	AlarmClock,
	AlarmClockOff,
	Check,
	ChevronDown,
	ChevronRight,
	CircleQuestionMark,
	Copy,
	Folder,
	FolderInput,
	FolderPlus,
	Network,
	RotateCcw,
	Search,
	Settings,
	SquarePen,
	Trash2,
	X
} from 'lucide-react';
import type {
	KeyboardEvent as ReactKeyboardEvent,
	MouseEvent as ReactMouseEvent,
	ReactElement,
	RefObject
} from 'react';
import type { Doc, Id } from '@convex/_generated/dataModel';
import type { CatalogModel } from '@convex/lib/uiModelCatalog';
import { storedInbox, type InboxState, type Settlement } from '@convex/lib/inboxState';
import type { LocalThreadCopy, Project } from '$lib/types/sprocket';
import type { SprocketTheme } from '$lib/theme';
import {
	inboxSectionOpen,
	type CollapsibleInboxState,
	type InboxSectionData,
	type OpenInboxSections
} from '$lib/project/inbox';
import { isRootThread, subagentSummaryLabel } from '$lib/project/subagents';
import type { UseExpandedThreads, ThreadTreeSummaryRead } from '$lib/project/useThreadTree';
import { useThreadTreeSummary } from '$lib/project/useThreadTree';
import { cn } from '$lib/utils';
import { convexClientErrorMessage } from '$lib/convex-error';
import { readStorage, writeStorage } from '$lib/storage';
import { useLatest } from '$lib/use-latest';
import { useMinuteClock } from '$lib/use-minute-clock';
import { formatTimeLeft, formatWakeTime, snoozePresets } from '$lib/project/snooze';
import BrandMark from '$lib/components/brand-mark';
import ProviderLogo from '$lib/components/provider-logo';
import AppUpdate, { type IntegrationUpdatesApi } from './app-update';
import ConfirmDialog from './confirm-dialog';
import InboxLoadMore from './inbox-load-more';
import LinkedPullRequests from './linked-pull-requests';
import SidebarTopActions from './sidebar-top-actions';
import ProjectSelectorMenu from './project-selector-menu';

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Match rootThreadsPage's index order. Search results use relevance instead.
function precedes(row: Doc<'threadRecords'>, end: Doc<'threadRecords'>) {
	const a = storedInbox(row);
	const b = storedInbox(end);
	const activity = row.lastMessageAt - end.lastMessageAt || row._creationTime - end._creationTime;

	if (a.state === 'snoozed' && b.state === 'snoozed') return (a.wakeAt - b.wakeAt || activity) < 0;

	if (a.state === 'settled' && b.state === 'settled') {
		return (a.settledAt - b.settledAt || activity) > 0;
	}

	return activity > 0;
}

function useSectionMoves(sections: InboxSectionData[], scope: string | null, searching: boolean) {
	const previousScope = useRef<string | null>(null);
	const previous = useRef(new Map<Id<'threadRecords'>, InboxState>());
	const partial = useRef(new Map<InboxState, Doc<'threadRecords'>>());
	const list = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const sameScope = scope !== null && scope === previousScope.current;
		previousScope.current = scope;

		const next = new Map<Id<'threadRecords'>, InboxState>();
		const arrivals = new Set<HTMLElement>();

		for (const { state, rows, loading, canLoadMore } of sections) {
			const end = partial.current.get(state);
			const last = rows.at(-1);

			const retained =
				searching && end
					? rows.findLastIndex((row) => previous.current.get(row._id) === state)
					: -1;

			let receivedThread = false;

			if (last && (loading || canLoadMore)) partial.current.set(state, last);
			else partial.current.delete(state);

			for (const [index, row] of rows.entries()) {
				next.set(row._id, state);

				if (!sameScope) continue;

				const from = previous.current.get(row._id);

				if (from === state) continue;

				if (!from && end && (searching ? index > retained : !precedes(row, end))) continue;
				receivedThread = true;

				if (!from) continue;

				const target =
					list.current?.querySelector<HTMLElement>(`[data-inbox-thread="${row._id}"]`) ??
					list.current?.querySelector<HTMLElement>(`#inbox-${state} .inbox-section-heading`);

				if (target) arrivals.add(target);
			}

			if (receivedThread) {
				const threads = list.current?.querySelector<HTMLElement>(`#inbox-${state}-threads`);

				if (threads) threads.scrollTop = 0;
			}
		}

		previous.current = next;

		if (!arrivals.size || prefersReducedMotion()) return;

		for (const target of arrivals) {
			target.animate(
				[
					{
						opacity: 0.4,
						transform: 'translateY(-6px)',
						backgroundColor: 'var(--hover-fill-strong)'
					},
					{ opacity: 1, transform: 'translateY(0)' }
				],
				{ duration: 380, easing: 'ease-out' }
			);
		}
	}, [sections, scope, searching]);

	return list;
}

function resizeSection(section: HTMLElement, from: number, to: number) {
	return section.animate(
		[
			{ height: `${from}px`, minHeight: 0 },
			{ height: `${to}px`, minHeight: 0 }
		],
		{ duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
	);
}

/** Animates only the toggled section's height; the grid reflows the other sections every frame. */
function useSectionToggle(
	list: RefObject<HTMLDivElement | null>,
	openSections: OpenInboxSections,
	onOpenSectionsChange: (open: OpenInboxSections) => void
) {
	const latest = useLatest({ openSections, onOpenSectionsChange });
	const opening = useRef<{ section: HTMLElement; from: number } | null>(null);
	const closing = useRef(new Map<CollapsibleInboxState, Animation>());

	useLayoutEffect(() => {
		const pending = opening.current;

		if (!pending) return;
		opening.current = null;
		resizeSection(pending.section, pending.from, pending.section.offsetHeight);
	}, [openSections]);

	useEffect(() => {
		const animations = closing.current;

		// A collapse that outlives the sidebar would commit a stale snapshot of every section.
		return () => {
			for (const animation of animations.values()) animation.cancel();
		};
	}, []);

	return (state: InboxState) => {
		if (state === 'unsettled') return;

		const open = !latest.current.openSections[state];

		const commit = () => {
			latest.current.onOpenSectionsChange({ ...latest.current.openSections, [state]: open });
		};

		const section = list.current?.querySelector<HTMLElement>(`#inbox-${state}`);
		const threads = section?.querySelector<HTMLElement>('.inbox-section-threads');

		if (!section || !threads || prefersReducedMotion()) return commit();

		const reopening = closing.current.get(state);

		if (reopening) {
			closing.current.delete(state);
			reopening.reverse();

			return;
		}

		const from = section.offsetHeight;

		for (const animation of section.getAnimations()) animation.cancel();

		if (open) {
			opening.current = { section, from };

			return commit();
		}

		// Rows stay mounted until the section finishes collapsing.
		threads.hidden = true;
		const to = section.offsetHeight;
		threads.hidden = false;

		const animation = resizeSection(section, from, to);
		closing.current.set(state, animation);

		void animation.finished.then(
			() => {
				if (closing.current.get(state) !== animation) return;
				closing.current.delete(state);
				// Commits before the next paint so the open layout doesn't flash back for a frame.
				flushSync(commit);
			},
			() => {}
		);
	};
}

type Thread = Doc<'threadRecords'>;

type ThreadMenu = {
	thread: Thread;
	sectionState: InboxState;
	x: number;
	y: number;
	view?: 'project' | 'snooze';
};

const labels = {
	unsettled: 'Unsettled',
	working: 'Working',
	snoozed: 'Snoozed',
	settled: 'Settled'
} satisfies Record<InboxState, string>;

function SectionLabel({ section }: { section: InboxSectionData }) {
	return (
		<>
			{labels[section.state]}
			{section.rows.length > 0 && (
				<span className="text-muted-foreground text-xs font-normal">
					{section.rows.length}
					{section.canLoadMore ? '+' : ''}
				</span>
			)}
		</>
	);
}

export type SidebarChildrenResolver = (args: {
	threadId: Id<'threadRecords'>;
	renderRows: (rows: Thread[]) => ReactElement;
}) => ReactElement | null;

type RenderThreadRow = (thread: Thread, sectionState: InboxState, depth: number) => ReactElement;

type ThreadTreeRowProps = {
	thread: Thread;
	sectionState: InboxState;
	depth: number;
	selected: boolean;
	mutationsEnabled: boolean;
	busy: boolean;
	renaming: boolean;
	renameTitle: string;
	renameInputRef: RefObject<HTMLInputElement | null>;
	expansion: UseExpandedThreads;
	resolveChildren: SidebarChildrenResolver;
	readTreeSummary?: ThreadTreeSummaryRead;
	projectName: string;
	model: Pick<CatalogModel, 'id' | 'label' | 'provider'> | undefined;
	renderChildren: (rows: Thread[]) => ReactElement;
	onChoose: (thread: Thread) => void;
	onOpenMenu: (
		event: ReactMouseEvent,
		thread: Thread,
		sectionState: InboxState,
		view?: ThreadMenu['view']
	) => void;
	onBeginRename: (thread: Thread) => void;
	onCancelRename: () => void;
	onCommitRename: () => Promise<void>;
	onRenameTitleChange: (title: string) => void;
	onChange: (thread: Thread, state: Settlement, subtreeActive: boolean) => Promise<void>;
	onWake: (thread: Thread) => Promise<void>;
};

type InboxSidebarProps = {
	sections: InboxSectionData[];
	localCopies?: {
		threads: LocalThreadCopy[];
		currentThreadId: Id<'threadRecords'> | null;
		onSelect: (thread: LocalThreadCopy) => void;
	};
	resultScope?: string | null;
	readPausedRows?: () => readonly Thread[];
	signedInUserId: string | null;
	localApi: IntegrationUpdatesApi | null;
	projects: Project[];
	models: readonly Pick<CatalogModel, 'id' | 'aliases' | 'label' | 'provider'>[];
	selectedProjects: string[];
	currentThreadId: Id<'threadRecords'> | null;
	openSections: OpenInboxSections;
	onOpenSectionsChange: (open: OpenInboxSections) => void;
	search: string;
	onSearchChange: (search: string) => void;
	mutationsEnabled: boolean;
	theme: SprocketTheme;
	onThemeChange: (theme: SprocketTheme) => void;
	onFilter: (keys: string[]) => void;
	onSelect: (thread: Thread) => void;
	onNew: () => void;
	onAddProject: () => void;
	onRemoveProject?: (project: Project) => void;
	onSettings: () => void;
	onClose: () => void;
	onChange: (thread: Thread, state: Settlement) => Promise<void>;
	onSnooze: (thread: Thread, wakeAt: number) => Promise<void>;
	onWake: (thread: Thread) => Promise<void>;
	onRename: (thread: Thread, title: string) => Promise<void>;
	onRegenerateTitle: (thread: Thread) => Promise<void>;
	onMove: (thread: Thread, project: Project) => Promise<void>;
	onDelete: (thread: Thread) => Promise<void>;
	expansion: UseExpandedThreads;
	resolveChildren: SidebarChildrenResolver;
	readTreeSummary?: ThreadTreeSummaryRead;
};

export default function InboxSidebar({
	sections,
	localCopies,
	readPausedRows,
	signedInUserId,
	localApi,
	projects,
	models,
	selectedProjects,
	currentThreadId,
	openSections,
	onOpenSectionsChange,
	search,
	resultScope = search.trim(),
	onSearchChange,
	mutationsEnabled,
	theme,
	onThemeChange,
	onFilter,
	onSelect,
	onNew,
	onAddProject,
	onRemoveProject,
	onSettings,
	onClose,
	onChange,
	onSnooze,
	onWake,
	onRename,
	onRegenerateTitle,
	onMove,
	onDelete,
	expansion,
	resolveChildren,
	readTreeSummary = useThreadTreeSummary
}: InboxSidebarProps) {
	const [menu, setMenu] = useState<ThreadMenu | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busyThreadIds, setBusyThreadIds] = useState<ReadonlySet<string>>(new Set());
	const mutatingThreadIds = useRef(new Set<string>());
	const [renameThread, setRenameThread] = useState<Thread | null>(null);
	const [renameTitle, setRenameTitle] = useState('');
	const [deleteThread, setDeleteThread] = useState<Thread | null>(null);
	const menuTriggerRef = useRef<HTMLElement | null>(null);
	const renameInputRef = useRef<HTMLInputElement | null>(null);
	const projectMenuRef = useRef<HTMLDetailsElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const onOpenSectionsChangeRef = useLatest(onOpenSectionsChange);

	const closeMenu = useCallback(() => {
		const trigger = menuTriggerRef.current;
		menuTriggerRef.current = null;
		setMenu(null);
		trigger?.focus();
	}, []);

	const sectionOpen = (state: InboxState) => inboxSectionOpen(openSections, state);
	const rows = sections.filter((section) => sectionOpen(section.state)).flatMap((s) => s.rows);

	const list = useSectionMoves(sections, resultScope, !!search.trim());
	const toggleSection = useSectionToggle(list, openSections, onOpenSectionsChange);

	const visibleSections = sections.filter(
		(section) => section.rows.length || section.loading || section.error || section.canLoadMore
	);

	// Free space goes below the unsettled threads so collapsed sections sit at the bottom.
	const spacerIndex = visibleSections[0]?.state === 'unsettled' ? 1 : 0;

	const emptiedKey =
		resultScope !== null && !search.trim()
			? sections
					.filter(
						(section) =>
							section.state !== 'unsettled' &&
							openSections[section.state] &&
							!visibleSections.includes(section)
					)
					.map((section) => section.state)
					.join()
			: '';

	useEffect(() => {
		if (!emptiedKey) return;
		const closed = Object.fromEntries(emptiedKey.split(',').map((state) => [state, false]));
		onOpenSectionsChangeRef.current({ ...openSections, ...closed });
	}, [emptiedKey, openSections, onOpenSectionsChangeRef]);

	const projectFilterLabel =
		selectedProjects.length === 0
			? 'All projects'
			: selectedProjects.length === 1
				? (projects.find((project) => project.repositoryKey === selectedProjects[0])?.displayName ??
					'All projects')
				: `${selectedProjects.length} projects`;

	const menuThread = menu?.thread ?? null;
	const menuBusy = menuThread !== null && busyThreadIds.has(menuThread._id);

	const menuSummary = readTreeSummary({
		threadId: menuThread?._id ?? null,
		enabled: mutationsEnabled
	});

	useEffect(() => {
		if (!renameThread || !renameInputRef.current) return;
		renameInputRef.current.focus();
		renameInputRef.current.select();
	}, [renameThread]);

	useEffect(() => {
		if (!menu) return;
		document
			.querySelector<HTMLElement>(
				'.inbox-context-menu input, .inbox-context-menu button:not(:disabled)'
			)
			?.focus();
	}, [menu]);

	function projectName(repositoryKey: string) {
		return (
			projects.find((project) => project.repositoryKey === repositoryKey)?.displayName ??
			repositoryKey
		);
	}

	function threadModel(thread: Thread) {
		return findCatalogModel(models, thread.selectedModel);
	}

	function closeProjectMenu() {
		if (projectMenuRef.current) {
			projectMenuRef.current.open = false;
		}
	}

	function filterProjects(keys: string[]) {
		onFilter(keys);
		closeProjectMenu();
	}

	function addProject() {
		closeProjectMenu();
		onAddProject();
	}

	async function mutate(
		thread: Thread,
		failureMessage: string,
		action: () => Promise<void> | void
	) {
		const mutating = mutatingThreadIds.current;

		if (!mutationsEnabled || mutating.has(thread._id)) return;
		mutating.add(thread._id);
		setBusyThreadIds(new Set(mutating));
		setNotice(null);

		try {
			await action();
		} catch (error) {
			setNotice((error instanceof Error && convexClientErrorMessage(error)) || failureMessage);
		} finally {
			mutating.delete(thread._id);
			setBusyThreadIds(new Set(mutating));
		}
	}

	function beginRename(thread: Thread) {
		setMenu(null);
		setRenameThread(thread);
		setRenameTitle(thread.title ?? '');
	}

	function cancelRename() {
		setRenameThread(null);
		setRenameTitle('');
	}

	async function commitRename() {
		if (!renameThread) return;
		const thread = renameThread;
		const title = renameTitle.trim();
		cancelRename();

		if (!title || title === (thread.title ?? '')) return;

		await mutate(thread, 'Could not rename thread.', () => onRename(thread, title));
	}

	function regenerateTitle(thread: Thread) {
		return mutate(thread, 'Could not regenerate thread title.', () => {
			closeMenu();

			return onRegenerateTitle(thread);
		});
	}

	function move(thread: Thread, project: Project) {
		return mutate(thread, 'Could not move thread.', () => {
			closeMenu();

			if (project.repositoryKey !== thread.repositoryKey) return onMove(thread, project);
		});
	}

	function confirmDelete(thread: Thread) {
		setDeleteThread(null);

		return mutate(thread, 'Could not delete thread.', () => onDelete(thread));
	}

	function canChange(thread: Thread, state: Settlement, subtreeActive: boolean) {
		if (!isRootThread(thread)) return false;

		const settled = storedInbox(thread).state === 'settled';

		return state === 'settled' ? !settled && canSettleThread(thread, subtreeActive) : settled;
	}

	function change(thread: Thread, state: Settlement, subtreeActive: boolean) {
		return mutate(thread, 'Could not update thread.', () => {
			closeMenu();

			if (canChange(thread, state, subtreeActive)) return onChange(thread, state);
		});
	}

	function snooze(thread: Thread, wakeAt: number) {
		return mutate(thread, 'Could not snooze thread.', () => {
			closeMenu();

			return onSnooze(thread, wakeAt);
		});
	}

	function wake(thread: Thread) {
		return mutate(thread, 'Could not wake thread.', () => {
			closeMenu();

			return onWake(thread);
		});
	}

	function openMenu(
		event: ReactMouseEvent,
		thread: Thread,
		sectionState: InboxState,
		view?: ThreadMenu['view']
	) {
		event.preventDefault();
		const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		menuTriggerRef.current = trigger;
		const rect = trigger?.getBoundingClientRect();
		const pointerX = event.clientX;
		const pointerY = event.clientY;
		setMenu({
			thread,
			sectionState,
			x: Math.min(pointerX || rect?.left || 8, window.innerWidth - 230),
			y: Math.min(pointerY || rect?.bottom || 8, window.innerHeight - 260),
			view
		});
	}

	const renderThreadRow: RenderThreadRow = (thread, sectionState, depth) => (
		<ThreadTreeRow
			key={thread._id}
			thread={thread}
			sectionState={sectionState}
			depth={depth}
			selected={thread._id === currentThreadId}
			mutationsEnabled={mutationsEnabled}
			busy={busyThreadIds.has(thread._id)}
			renaming={renameThread?._id === thread._id}
			renameTitle={renameTitle}
			renameInputRef={renameInputRef}
			expansion={expansion}
			resolveChildren={resolveChildren}
			readTreeSummary={readTreeSummary}
			projectName={projectName(thread.repositoryKey)}
			model={threadModel(thread)}
			renderChildren={(children) => (
				<>{children.map((child) => renderThreadRow(child, sectionState, depth + 1))}</>
			)}
			onChoose={onSelect}
			onOpenMenu={openMenu}
			onBeginRename={beginRename}
			onCancelRename={cancelRename}
			onCommitRename={commitRename}
			onRenameTitleChange={setRenameTitle}
			onChange={change}
			onWake={wake}
		/>
	);

	function navigateMenu(event: ReactKeyboardEvent<HTMLDivElement>) {
		const inSearch = event.target instanceof HTMLInputElement;

		if (event.key === 'Escape' || (event.key === 'Tab' && !inSearch)) {
			event.preventDefault();
			closeMenu();

			return;
		}

		const keys = inSearch ? ['ArrowUp', 'ArrowDown'] : ['ArrowUp', 'ArrowDown', 'Home', 'End'];

		if (!keys.includes(event.key)) return;
		event.preventDefault();

		const buttons = [
			...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
		];

		const index = buttons.findIndex((button) => button === document.activeElement);

		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? buttons.length - 1
					: (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;

		buttons[next]?.focus();
	}

	const handleWindowKeydown = useCallback(
		(event: KeyboardEvent) => {
			if (event.defaultPrevented) return;

			if (event.key === 'Escape') {
				if (menu) closeMenu();

				return;
			}

			// macOS turns Option+N into a dead key, so also match the physical key.
			if (event.altKey && (event.key.toLowerCase() === 'n' || event.code === 'KeyN')) {
				event.preventDefault();
				onNew();
			}

			if (
				event.target instanceof Element &&
				event.target.closest('input, textarea, [contenteditable="true"], dialog')
			)
				return;

			if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
				const navigationRows = readPausedRows?.() ?? rows;
				const index = navigationRows.findIndex((thread) => thread._id === currentThreadId);
				const row = navigationRows[index + (event.key === 'ArrowDown' ? 1 : -1)];

				if (row) {
					event.preventDefault();
					onSelect(row);
				}
			}
		},
		[menu, closeMenu, onNew, rows, readPausedRows, currentThreadId, onSelect]
	);

	useEffect(() => {
		window.addEventListener('keydown', handleWindowKeydown);

		return () => window.removeEventListener('keydown', handleWindowKeydown);
	}, [handleWindowKeydown]);

	return (
		<aside className="inbox-sidebar" aria-label="Thread inbox">
			<header className="flex items-center gap-2 px-4 pt-4 pb-3">
				<BrandMark size="sm" class="mr-auto" label="Close sidebar" onclick={() => onClose()} />
				<SidebarTopActions theme={theme} onThemeChange={onThemeChange} onClose={onClose} />
			</header>

			<div className="px-3 pb-2">
				<div className="inbox-project-controls">
					<label className="inbox-thread-search">
						<Search size={15} aria-hidden="true" />
						<input
							ref={searchInputRef}
							type="search"
							value={search}
							onChange={(event) => onSearchChange(event.currentTarget.value)}
							onKeyDown={(event) => {
								if (event.key !== 'Escape' || !search) return;
								event.preventDefault();
								onSearchChange('');
							}}
							aria-label="Search threads"
							placeholder="Search"
							autoComplete="off"
							spellCheck={false}
						/>
						{search && (
							<button
								className="inbox-icon inbox-thread-search-clear"
								type="button"
								aria-label="Clear search"
								onClick={() => {
									onSearchChange('');
									searchInputRef.current?.focus();
								}}
							>
								<X size={14} />
							</button>
						)}
					</label>
					<details ref={projectMenuRef}>
						<summary
							className="inbox-icon inbox-filter"
							title={`Filter by project: ${projectFilterLabel}`}
						>
							<Folder size={16} />
							<span className="sr-only">{projectFilterLabel}</span>
							<ChevronDown size={11} />
						</summary>
						<ProjectSelectorMenu
							projects={projects}
							isSelected={(project) =>
								selectedProjects.length === 1 && selectedProjects[0] === project.repositoryKey
							}
							allProjectsSelected={selectedProjects.length === 0}
							onSelect={(project) => filterProjects([project.repositoryKey])}
							onSelectAll={() => filterProjects([])}
							onAddProject={addProject}
							onRemoveProject={
								onRemoveProject
									? (project) => {
											closeProjectMenu();
											onRemoveProject(project);
										}
									: undefined
							}
						/>
					</details>
					<button
						className="inbox-icon"
						type="button"
						aria-label="Create or add project"
						title="Create or add project"
						data-ph-capture-attribute-action="add_project"
						onClick={addProject}
					>
						<FolderPlus size={17} />
					</button>
					<button
						className="inbox-icon"
						type="button"
						aria-label="New thread"
						title="New thread (Alt+N)"
						data-ph-capture-attribute-action="new_thread"
						onClick={onNew}
					>
						<SquarePen size={16} />
					</button>
				</div>
				{selectedProjects.length > 0 && (
					<button
						type="button"
						className="inbox-active-filter"
						onClick={() => filterProjects([])}
						aria-label={`Clear filter: ${projectFilterLabel}`}
						title={`Clear filter: ${projectFilterLabel}`}
					>
						<span className="truncate">{projectFilterLabel}</span>
						<X size={13} className="shrink-0" />
					</button>
				)}
			</div>

			<div className="inbox-scroll" ref={list}>
				{visibleSections.map((section, index) => (
					<Fragment key={section.state}>
						{index === spacerIndex && <div className="inbox-sections-spacer" />}
						<section
							id={`inbox-${section.state}`}
							className="inbox-section"
							aria-label={labels[section.state]}
						>
							{section.state === 'unsettled' ? (
								<h2 className="inbox-section-heading">
									<SectionLabel section={section} />
								</h2>
							) : (
								<button
									className="inbox-section-heading inbox-primary-navigation"
									type="button"
									aria-expanded={sectionOpen(section.state)}
									aria-controls={`inbox-${section.state}-threads`}
									onClick={() => toggleSection(section.state)}
								>
									<ChevronDown size={14} />
									<SectionLabel section={section} />
								</button>
							)}
							<div
								id={`inbox-${section.state}-threads`}
								className="inbox-section-threads"
								hidden={!sectionOpen(section.state)}
							>
								{sectionOpen(section.state) && (
									<>
										{section.rows.map((thread) => renderThreadRow(thread, section.state, 0))}
										<InboxLoadMore section={section} />
									</>
								)}
							</div>
						</section>
					</Fragment>
				))}
				{search.trim() && !visibleSections.length && !localCopies?.threads.length && (
					<p className="inbox-search-empty" role="status">
						No threads match your search.
					</p>
				)}
				{localCopies && localCopies.threads.length > 0 && (
					<>
						{!visibleSections.length && <div className="inbox-sections-spacer" />}
						<LocalCopiesSection {...localCopies} projectName={projectName} />
					</>
				)}
			</div>

			{notice && (
				<div className="inbox-notice" role="status">
					<span>{notice}</span>
					<button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}>
						<X size={13} />
					</button>
				</div>
			)}

			<footer className="inbox-footer">
				<button
					className="inbox-menu-item inbox-primary-navigation"
					type="button"
					data-ph-capture-attribute-action="open_settings"
					onClick={onSettings}
				>
					<Settings size={15} />
					Settings
				</button>
				<AppUpdate userId={signedInUserId} localApi={localApi} />
			</footer>

			{menu && menuThread && (
				<>
					<button
						className="fixed inset-0 z-[200] cursor-default"
						type="button"
						aria-label="Close thread actions"
						onClick={closeMenu}
					></button>
					<div
						className="inbox-context-menu"
						style={{
							left: `${Math.max(8, menu.x)}px`,
							top: `${Math.max(8, menu.y)}px`,
							maxHeight: `calc(100dvh - ${Math.max(8, menu.y) + 8}px)`
						}}
						role="menu"
						tabIndex={-1}
						onKeyDown={navigateMenu}
					>
						{menu.view === 'project' ? (
							<ProjectSelectorMenu
								projects={projects}
								isSelected={(project) => project.repositoryKey === menuThread.repositoryKey}
								onSelect={(project) => void move(menuThread, project)}
							/>
						) : menu.view === 'snooze' ? (
							<SnoozePresetMenu
								disabled={!mutationsEnabled || menuBusy}
								onSelect={(wakeAt) => void snooze(menuThread, wakeAt)}
							/>
						) : (
							<>
								{isRootThread(menuThread) &&
									(storedInbox(menuThread).state !== 'settled' ? (
										<button
											type="button"
											role="menuitem"
											data-ph-capture-attribute-action="settle_thread"
											disabled={
												!mutationsEnabled ||
												menuBusy ||
												!canChange(menuThread, 'settled', menuSummary?.anyActive === true)
											}
											onClick={() =>
												void change(menuThread, 'settled', menuSummary?.anyActive === true)
											}
										>
											<Check size={14} />
											Settle
										</button>
									) : (
										<button
											type="button"
											role="menuitem"
											data-ph-capture-attribute-action="unsettle_thread"
											disabled={!mutationsEnabled || menuBusy}
											onClick={() => void change(menuThread, 'unsettled', false)}
										>
											<RotateCcw size={14} />
											Unsettle
										</button>
									))}
								{canSnooze(menuThread, menu.sectionState) && (
									<button
										type="button"
										role="menuitem"
										aria-haspopup="menu"
										disabled={!mutationsEnabled || menuBusy}
										onClick={() => setMenu({ ...menu, view: 'snooze' })}
									>
										<AlarmClock size={14} />
										Snooze
										<ChevronRight className="ml-auto" size={14} />
									</button>
								)}
								{isRootThread(menuThread) && storedInbox(menuThread).state === 'snoozed' && (
									<button
										type="button"
										role="menuitem"
										data-ph-capture-attribute-action="wake_thread"
										disabled={!mutationsEnabled || menuBusy}
										onClick={() => void wake(menuThread)}
									>
										<AlarmClockOff size={14} />
										Wake now
									</button>
								)}
								<button
									type="button"
									role="menuitem"
									data-ph-capture-attribute-action="rename_thread"
									disabled={!mutationsEnabled || menuBusy}
									onClick={() => beginRename(menuThread)}
								>
									<SquarePen size={14} />
									Rename
								</button>
								<button
									type="button"
									role="menuitem"
									data-ph-capture-attribute-action="regenerate_thread_title"
									disabled={!mutationsEnabled || menuBusy}
									onClick={() => void regenerateTitle(menuThread)}
								>
									<RotateCcw size={14} />
									Regenerate thread title
								</button>
								{isRootThread(menuThread) && (
									<button
										type="button"
										role="menuitem"
										data-ph-capture-attribute-action="move_thread_to_project"
										disabled={
											!mutationsEnabled ||
											menuBusy ||
											!canSettleThread(menuThread, menuSummary?.anyActive === true)
										}
										onClick={() =>
											setMenu({
												...menu,
												y: Math.min(menu.y, window.innerHeight - 360),
												view: 'project'
											})
										}
									>
										<FolderInput size={14} />
										Move to project
									</button>
								)}
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										void navigator.clipboard.writeText(menuThread._id).catch(() => {
											setNotice('Could not copy thread ID.');
										});
										setMenu(null);
									}}
								>
									<Copy size={14} />
									Copy thread ID
								</button>
								{isRootThread(menuThread) && (
									<button
										type="button"
										role="menuitem"
										data-ph-capture-attribute-action="delete_thread"
										disabled={
											!mutationsEnabled ||
											menuBusy ||
											!canSettleThread(menuThread, menuSummary?.anyActive === true)
										}
										onClick={() => {
											closeMenu();
											setDeleteThread(menuThread);
										}}
									>
										<Trash2 size={14} />
										Delete
									</button>
								)}
							</>
						)}
					</div>
				</>
			)}

			{deleteThread && (
				<ConfirmDialog
					title={`Delete ${deleteThread.title ?? 'thread'}?`}
					description="This deletes the thread, its subagents, and their attachments. You can’t undo this."
					confirmLabel="Delete"
					destructive
					onCancel={() => setDeleteThread(null)}
					onConfirm={() => void confirmDelete(deleteThread)}
				/>
			)}
		</aside>
	);
}

function ThreadTreeRow({
	thread,
	sectionState,
	depth,
	selected,
	mutationsEnabled,
	busy,
	renaming,
	renameTitle,
	renameInputRef,
	expansion,
	resolveChildren,
	readTreeSummary = useThreadTreeSummary,
	projectName,
	model,
	renderChildren,
	onChoose,
	onOpenMenu,
	onBeginRename,
	onCancelRename,
	onCommitRename,
	onRenameTitleChange,
	onChange,
	onWake
}: ThreadTreeRowProps) {
	const summary = readTreeSummary({ threadId: thread._id, enabled: mutationsEnabled });

	const needsInput = summary?.waitingForInput === true;
	const status = inboxRunStatus(thread, needsInput);
	const inbox = storedInbox(thread);
	const descendantCount = summary?.descendantCount ?? 0;
	const workingCount = summary?.workingDescendantCount ?? 0;

	const subagentSummary = subagentSummaryLabel(
		descendantCount,
		workingCount,
		summary?.descendantsActive ?? false
	);

	const expanded = expansion.isExpanded(thread._id);
	const isRoot = isRootThread(thread);
	const indentStyle = depth > 0 ? { marginLeft: `${depth * 14}px` } : undefined;

	return (
		<div className="inbox-tree-node">
			<div
				className={cn('inbox-row', { 'inbox-row-selected': selected })}
				data-inbox-thread={thread._id}
				style={indentStyle}
				onContextMenu={(event) => onOpenMenu(event, thread, sectionState)}
				role="group"
				aria-label={thread.title ?? 'New thread'}
			>
				<div className="inbox-row-main">
					<span className="inbox-row-meta">
						<span className="truncate">{projectName}</span>
						{status && (
							<span className={cn('inbox-status shrink-0', status.className)}>
								{needsInput && <CircleQuestionMark size={12} aria-hidden="true" />}
								{status.label}
							</span>
						)}
						{!status && isRoot && inbox.state === 'snoozed' && (
							<SnoozeTimeLeft wakeAt={inbox.wakeAt} />
						)}
					</span>
					{renaming ? (
						<form
							className="contents"
							onSubmit={(event) => {
								event.preventDefault();
								void onCommitRename();
							}}
						>
							<input
								ref={renameInputRef}
								value={renameTitle}
								onChange={(event) => onRenameTitleChange(event.currentTarget.value)}
								className="inbox-row-rename-input"
								aria-label="Rename thread"
								maxLength={300}
								onKeyDown={(event) => {
									if (event.key !== 'Escape') return;
									event.preventDefault();
									onCancelRename();
								}}
								onBlur={() => void onCommitRename()}
							/>
						</form>
					) : (
						<button
							className="inbox-row-open inbox-row-title truncate"
							type="button"
							title={`${thread.title ?? 'New thread'}\n${projectName}`}
							data-ph-capture-attribute-action="open_thread"
							onClick={() => onChoose(thread)}
							onDoubleClick={() => {
								if (!mutationsEnabled || busy) return;
								onBeginRename(thread);
							}}
							aria-current={selected ? 'page' : undefined}
						>
							{thread.title ?? 'New thread'}
						</button>
					)}
					<div className="inbox-row-footer">
						{model && (
							<span className="inbox-row-model" title={model.label}>
								<ProviderLogo provider={model.provider} className="size-3.5 shrink-0" />
								<span className="truncate">{model.label}</span>
							</span>
						)}
						{descendantCount > 0 && !renaming && (
							<button
								className="inbox-subagents"
								type="button"
								aria-expanded={expanded}
								title={subagentSummary ?? undefined}
								aria-label={`${expanded ? 'Collapse' : 'Expand'} subagents of ${thread.title ?? 'thread'}${subagentSummary ? `: ${subagentSummary}` : ''}`}
								data-ph-capture-attribute-action="toggle_subagents"
								onClick={() => {
									if (expanded) expansion.collapse(thread._id);
									else expansion.expand(thread._id);
								}}
							>
								<Network size={15} />
								<span
									className={cn('inbox-row-subagents truncate', {
										'inbox-working': workingCount > 0
									})}
								>
									{workingCount || descendantCount}
								</span>
							</button>
						)}
						<LinkedPullRequests pullRequests={thread.pullRequests ?? []} />
					</div>
				</div>
				{!renaming && isRoot && (
					<div className="inbox-row-actions">
						{sectionState === 'unsettled' && (
							<button
								className="inbox-icon inbox-row-state-action"
								type="button"
								disabled={!mutationsEnabled || busy}
								aria-label={`Snooze ${thread.title ?? 'thread'}`}
								aria-haspopup="menu"
								data-tooltip="Snooze"
								onClick={(event) => onOpenMenu(event, thread, sectionState, 'snooze')}
							>
								<AlarmClock size={14} />
							</button>
						)}
						{sectionState === 'snoozed' && (
							<button
								className="inbox-icon inbox-row-state-action"
								type="button"
								disabled={!mutationsEnabled || busy}
								aria-label={`Wake ${thread.title ?? 'thread'} now`}
								data-tooltip="Wake now"
								data-ph-capture-attribute-action="wake_thread"
								onClick={() => void onWake(thread)}
							>
								<AlarmClockOff size={14} />
							</button>
						)}
						{sectionState !== 'settled' ? (
							<button
								className="inbox-icon inbox-row-state-action"
								type="button"
								disabled={
									!mutationsEnabled || busy || !canSettleThread(thread, summary?.anyActive === true)
								}
								aria-label={`Settle ${thread.title ?? 'thread'}`}
								data-tooltip="Settle"
								data-ph-capture-attribute-action="settle_thread"
								onClick={() => void onChange(thread, 'settled', summary?.anyActive === true)}
							>
								<Check size={14} />
							</button>
						) : (
							<button
								className="inbox-icon inbox-row-state-action"
								type="button"
								disabled={!mutationsEnabled || busy}
								aria-label={`Unsettle ${thread.title ?? 'thread'}`}
								data-tooltip="Unsettle"
								data-ph-capture-attribute-action="unsettle_thread"
								onClick={() => void onChange(thread, 'unsettled', false)}
							>
								<RotateCcw size={14} />
							</button>
						)}
					</div>
				)}
			</div>
			{expanded && (
				<div className="inbox-children">
					{resolveChildren({
						threadId: thread._id,
						renderRows: renderChildren
					})}
				</div>
			)}
		</div>
	);
}

const localCopiesOpenKey = 'sprocket.inbox.localCopies-open';

function LocalCopiesSection({
	threads,
	currentThreadId,
	onSelect,
	projectName
}: NonNullable<InboxSidebarProps['localCopies']> & {
	projectName: (repositoryKey: string) => string;
}) {
	const [open, setOpen] = useState(() => readStorage(localCopiesOpenKey) === 'true');

	return (
		<section id="inbox-localCopies" className="inbox-section" aria-label="Only on this machine">
			<button
				className="inbox-section-heading inbox-primary-navigation"
				type="button"
				aria-expanded={open}
				aria-controls="inbox-localCopies-threads"
				onClick={() => {
					setOpen(!open);
					writeStorage(localCopiesOpenKey, String(!open));
				}}
			>
				<ChevronDown size={14} />
				Only on this machine
				<span className="text-muted-foreground text-xs font-normal">{threads.length}</span>
			</button>
			<div id="inbox-localCopies-threads" className="inbox-section-threads" hidden={!open}>
				{open &&
					threads.map((thread) => {
						const title = thread.title ?? 'New thread';
						const selected = thread.threadId === currentThreadId;
						const lastMessage = new Date(thread.lastMessageAt);

						return (
							<div key={thread.threadId} className="inbox-tree-node">
								<div
									className={cn('inbox-row', { 'inbox-row-selected': selected })}
									role="group"
									aria-label={title}
								>
									<div className="inbox-row-main">
										<span className="inbox-row-meta">
											<span className="truncate">{projectName(thread.repositoryKey)}</span>
											<time className="shrink-0" dateTime={lastMessage.toISOString()}>
												{lastMessage.toLocaleDateString(undefined, { dateStyle: 'medium' })}
											</time>
										</span>
										<button
											className="inbox-row-open inbox-row-title truncate"
											type="button"
											title={title}
											data-ph-capture-attribute-action="open_local_thread_copy"
											aria-current={selected ? 'page' : undefined}
											onClick={() => onSelect(thread)}
										>
											{title}
										</button>
									</div>
								</div>
							</div>
						);
					})}
			</div>
		</section>
	);
}

function inboxRunStatus(
	thread: Thread,
	waitingForInput: boolean
): { label: string; className: string } | null {
	if (waitingForInput) return { label: 'Needs input', className: 'inbox-needs-input' };

	if (thread.status === 'queued') return { label: 'Starting', className: 'inbox-working' };

	if (thread.status === 'running') return { label: 'Working', className: 'inbox-working' };

	return thread.status === 'failed' ? { label: 'Failed', className: 'inbox-attention' } : null;
}

function canSettleThread(thread: Thread, subtreeActive: boolean): boolean {
	return !subtreeActive && thread.status !== 'running' && thread.status !== 'queued';
}

/** Uses the shown section because the demo store doesn't persist the working state. */
function canSnooze(thread: Thread, sectionState: InboxState): boolean {
	return isRootThread(thread) && (sectionState === 'unsettled' || sectionState === 'snoozed');
}

function SnoozeTimeLeft({ wakeAt }: { wakeAt: number }) {
	const now = useMinuteClock();

	return (
		<span className="inbox-status inbox-snoozed shrink-0" title={`Wakes ${formatWakeTime(wakeAt)}`}>
			<AlarmClock size={12} aria-hidden="true" />
			{formatTimeLeft(wakeAt, now)}
		</span>
	);
}

function SnoozePresetMenu({
	disabled,
	onSelect
}: {
	disabled: boolean;
	onSelect: (wakeAt: number) => void;
}) {
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		const timeout = setTimeout(() => setNow(Date.now()), 60_000 - (Date.now() % 60_000));

		return () => clearTimeout(timeout);
	}, [now]);

	return snoozePresets(new Date(now)).map((preset) => (
		<button
			key={preset.label}
			type="button"
			role="menuitem"
			data-ph-capture-attribute-action="snooze_thread"
			disabled={disabled}
			onClick={() => {
				const selected = snoozePresets().find((item) => item.label === preset.label);

				if (selected) {
					onSelect(selected.wakeAt);

					return;
				}

				setNow(Date.now());
			}}
		>
			<span>{preset.label}</span>
			<span className="inbox-menu-hint">{formatWakeTime(preset.wakeAt)}</span>
		</button>
	));
}
