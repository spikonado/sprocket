import { useEffect, useState } from 'react';
import type { Text } from '@codemirror/state';
import { artifactWatchScopeKey } from '$lib/chat/artifacts';
import {
	DEFAULT_SIDE_PANEL_SNAPSHOT,
	isSameOrInside,
	mapPanes,
	mapSplit,
	panesOf,
	renamedPath,
	type DropSide,
	type FileDraft,
	type OpenFile,
	type SidePanelContentView,
	type SidePanelLayout,
	type SidePanelPane,
	type SidePanelSnapshot,
	type SidePanelTab,
	type SplitDirection
} from '$lib/chat/side-panel';
import { useStore, type Store } from '$lib/store';
import type { ArtifactsWatchRequest, WorkspaceFileTarget } from '$lib/types/sprocket';

export type SidePanelTabPatch = Partial<Omit<SidePanelTab, 'id' | 'view'>> & {
	view?: SidePanelContentView | null;
};

function layoutKeyOf(scope: ArtifactsWatchRequest | null, threadId: string | null) {
	if (threadId) return `thread:${threadId}`;

	return scope ? `draft:${artifactWatchScopeKey(scope)}` : null;
}

function mapTabs(snapshot: SidePanelSnapshot, map: (tab: SidePanelTab) => SidePanelTab) {
	return {
		...snapshot,
		layout: mapPanes(snapshot.layout, (pane) => ({ ...pane, tabs: pane.tabs.map(map) }))
	};
}

function pruneLayout(
	node: SidePanelLayout,
	updatePane: (pane: SidePanelPane) => SidePanelPane | null
): SidePanelLayout | null {
	if (node.type === 'split') {
		const first = pruneLayout(node.first, updatePane);
		const second = pruneLayout(node.second, updatePane);

		return first && second ? { ...node, first, second } : (first ?? second);
	}

	return updatePane(node);
}

function removeTabs(
	pane: SidePanelPane,
	remove: (tab: SidePanelTab) => boolean
): SidePanelPane | null {
	const tabs = pane.tabs.filter((tab) => !remove(tab));

	if (!tabs.length) return null;
	const index = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);

	const activeTabId = tabs.some((tab) => tab.id === pane.activeTabId)
		? pane.activeTabId
		: tabs[Math.min(index, tabs.length - 1)]!.id;

	return { ...pane, tabs, activeTabId };
}

function withoutTabs(snapshot: SidePanelSnapshot, matches: (tab: SidePanelTab) => boolean) {
	const layout = pruneLayout(snapshot.layout, (pane) =>
		removeTabs(pane, (tab) => tab.view !== 'transcript' && matches(tab))
	)!;

	const panes = panesOf(layout);

	const activePaneId = panes.some((pane) => pane.id === snapshot.activePaneId)
		? snapshot.activePaneId
		: panes[0]!.id;

	return { ...snapshot, layout, activePaneId };
}

export class ArtifactPanel implements Store<number> {
	panel: SidePanelSnapshot = DEFAULT_SIDE_PANEL_SNAPSHOT;
	fullscreenKey: string | null = null;

	#snapshots = new Map<string, SidePanelSnapshot>();
	#layoutKey: string | null = null;
	#nextId = 1;
	#version = 0;
	readonly #listeners = new Set<() => void>();

	getSnapshot = () => this.#version;

	subscribe = (listener: () => void) => {
		this.#listeners.add(listener);

		return () => {
			this.#listeners.delete(listener);
		};
	};

	get layoutKey() {
		return this.#layoutKey;
	}

	/** Artifacts whose content a visible tab or the fullscreen view shows. */
	get shownArtifactKeys() {
		const keys = new Set<string>();

		for (const pane of this.panes) {
			const tab = pane.tabs.find((candidate) => candidate.id === pane.activeTabId);

			if (tab?.view === 'artifacts' && tab.selectedKey) keys.add(tab.selectedKey);
		}

		if (this.fullscreenKey) keys.add(this.fullscreenKey);

		return [...keys].sort();
	}

	get panes() {
		return panesOf(this.panel.layout);
	}

	get tabs() {
		return this.panes.flatMap((pane) => pane.tabs);
	}

	get activePane() {
		const panes = this.panes;

		return panes.find((pane) => pane.id === this.panel.activePaneId) ?? panes[0]!;
	}

	get activeTab() {
		const pane = this.activePane;

		return pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0]!;
	}

	get isBrowserVisible() {
		return this.panes.some((pane) => {
			const tab = pane.tabs.find((candidate) => candidate.id === pane.activeTabId);

			return tab?.view === 'browser';
		});
	}

	get hasFileDrafts() {
		const hasDraft = (panel: SidePanelSnapshot) =>
			panesOf(panel.layout).some((pane) => pane.tabs.some((tab) => tab.draft));

		return (
			hasDraft(this.panel) ||
			[...this.#snapshots].some(([key, snapshot]) => key !== this.#layoutKey && hasDraft(snapshot))
		);
	}

	selectScope(scope: ArtifactsWatchRequest | null, threadId: string | null) {
		const key = layoutKeyOf(scope, threadId);

		if (key === this.#layoutKey) return;

		if (this.#layoutKey) this.#snapshots.set(this.#layoutKey, this.panel);
		this.#layoutKey = key;
		this.fullscreenKey = null;
		this.panel = (key && this.#snapshots.get(key)) || DEFAULT_SIDE_PANEL_SNAPSHOT;
		this.#emit();
	}

	adoptDraft(threadId: string) {
		if (!this.#layoutKey?.startsWith('draft:')) return;

		this.#snapshots.delete(this.#layoutKey);
		this.#layoutKey = `thread:${threadId}`;
		this.#emit();
	}

	reset() {
		this.#snapshots.clear();
		this.#layoutKey = null;
		this.panel = DEFAULT_SIDE_PANEL_SNAPSHOT;
		this.fullscreenKey = null;
		this.#emit();
	}

	newTab(paneId = this.panel.activePaneId) {
		const pane = this.panes.find((candidate) => candidate.id === paneId) ?? this.activePane;
		const empty = pane.tabs.find((tab) => tab.view === null);

		if (empty) {
			this.activateTab(empty.id);

			return;
		}

		const tab = this.#createTab();
		this.#focus(pane, { tabs: [...pane.tabs, tab], activeTabId: tab.id });
		this.#emit();
	}

	activateTab(id: string) {
		const pane = this.#paneOf(id);

		if (!pane || (this.activePane === pane && pane.activeTabId === id)) return;
		this.#focus(pane, { activeTabId: id });
		this.#emit();
	}

	focusPane(id: string) {
		if (this.panel.activePaneId === id) return;
		this.panel = { ...this.panel, activePaneId: id };
		this.#emit();
	}

	splitPane(id: string, direction: SplitDirection, content?: SidePanelTabPatch) {
		this.panel = this.#split(
			this.panel.layout,
			id,
			{ ...this.#createTab(), ...content },
			direction === 'row' ? 'right' : 'bottom'
		);
		this.#emit();
	}

	moveTab(tabId: string, targetPaneId: string, index?: number) {
		const sourcePane = this.#paneOf(tabId);
		const targetPane = this.panes.find((pane) => pane.id === targetPaneId);
		const tab = sourcePane?.tabs.find((candidate) => candidate.id === tabId);

		if (!sourcePane || !targetPane || !tab) return;

		if (sourcePane.id === targetPane.id) {
			const fromIndex = sourcePane.tabs.indexOf(tab);
			const tabs = sourcePane.tabs.filter((candidate) => candidate.id !== tabId);
			const toIndex = Math.max(0, Math.min(index ?? tabs.length, tabs.length));

			if (fromIndex === toIndex) {
				this.activateTab(tabId);

				return;
			}

			tabs.splice(toIndex, 0, tab);
			this.#focus(sourcePane, { tabs, activeTabId: tabId });
			this.#emit();

			return;
		}

		const toIndex = Math.max(0, Math.min(index ?? targetPane.tabs.length, targetPane.tabs.length));

		const layout = pruneLayout(this.panel.layout, (pane) => {
			if (pane.id === sourcePane.id) return removeTabs(pane, (candidate) => candidate.id === tabId);

			if (pane.id === targetPane.id) {
				const tabs = [...pane.tabs];
				tabs.splice(toIndex, 0, tab);

				return { ...pane, tabs, activeTabId: tabId };
			}

			return pane;
		})!;

		this.panel = { layout, activePaneId: targetPane.id };
		this.#emit();
	}

	splitWithTab(tabId: string, targetPaneId: string, side: DropSide) {
		const sourcePane = this.#paneOf(tabId);
		const targetPane = this.panes.find((pane) => pane.id === targetPaneId);
		const tab = sourcePane?.tabs.find((candidate) => candidate.id === tabId);

		if (!sourcePane || !targetPane || !tab) return;

		if (sourcePane.id === targetPane.id && sourcePane.tabs.length === 1) return;

		const withoutSource = pruneLayout(this.panel.layout, (pane) =>
			pane.id === sourcePane.id ? removeTabs(pane, (candidate) => candidate.id === tabId) : pane
		)!;

		this.panel = this.#split(withoutSource, targetPane.id, tab, side);
		this.#emit();
	}

	resizeSplit(id: string, ratio: number) {
		this.panel = {
			...this.panel,
			layout: mapSplit(this.panel.layout, id, (split) => ({ ...split, ratio }))
		};
		this.#emit();
	}

	updateTab(id: string, patch: SidePanelTabPatch) {
		this.#setTabs((tab) => (tab.id === id ? { ...tab, ...patch } : tab));
		this.#emit();
	}

	setFileDraft(id: string, draft: FileDraft | undefined) {
		let changed = false;
		this.#mapLayouts((snapshot) =>
			mapTabs(snapshot, (tab) => {
				if (tab.id !== id) return tab;
				changed ||= !tab.draft !== !draft;

				return { ...tab, draft };
			})
		);

		if (changed) this.#emit();
	}

	fileSaved(id: string, doc: Text, version: string) {
		this.#mapLayouts((snapshot) =>
			mapTabs(snapshot, (tab) => {
				if (tab.id !== id) return tab;

				const draft =
					!tab.draft || tab.draft.doc.eq(doc) ? undefined : { ...tab.draft, base: doc, version };

				return { ...tab, draft, saved: { doc, version } };
			})
		);
		this.#emit();
	}

	closeTab(id: string) {
		const pane = this.#paneOf(id);
		const tab = pane?.tabs.find((candidate) => candidate.id === id);

		if (!pane || !tab || tab.view === 'transcript') return;

		this.panel = withoutTabs(this.panel, (candidate) => candidate.id === id);
		this.#emit();
	}

	openArtifact(key: string) {
		this.#show(
			this.tabs.find((tab) => tab.view === 'artifacts' && tab.selectedKey === key),
			{ view: 'artifacts', selectedKey: key }
		);
	}

	setFullscreenKey(key: string | null) {
		if (this.fullscreenKey === key) return;
		this.fullscreenKey = key;
		this.#emit();
	}

	openFile(file: OpenFile) {
		const existing = this.tabs.find(
			(tab) =>
				tab.view === 'file' &&
				tab.file?.workspacePath === file.workspacePath &&
				tab.file.path === file.path
		);

		if (existing && this.activeTab === existing) return;
		this.#show(existing, { view: 'file', file });
	}

	openDirectory(directory: WorkspaceFileTarget) {
		this.#show(
			[this.activeTab, ...this.tabs].find((tab) => tab.view === 'files'),
			{ view: 'files', directory }
		);
	}

	openBrowser() {
		const existing = this.tabs.find((tab) => tab.view === 'browser');

		if (existing) {
			this.activateTab(existing.id);

			return;
		}

		if (this.panes.length === 1) {
			this.splitPane(this.activePane.id, 'row', { view: 'browser', selectedKey: null });

			return;
		}

		const targetPane =
			this.panes.find((pane) => !pane.tabs.some((tab) => tab.view === 'transcript')) ??
			this.panes.find((pane) => pane.id !== this.panel.activePaneId) ??
			this.activePane;

		this.#show(undefined, { view: 'browser', selectedKey: null }, targetPane);
	}

	renameFile(workspacePath: string, from: string, to: string) {
		let changed = false;

		this.#mapLayouts((snapshot) =>
			mapTabs(snapshot, (tab) => {
				if (tab.file?.workspacePath !== workspacePath) return tab;
				const path = renamedPath(tab.file.path, from, to);

				if (path === null) return tab;
				changed = true;

				return { ...tab, file: { workspacePath, path } };
			})
		);

		if (changed) this.#emit();
	}

	closeFile(workspacePath: string, path: string) {
		this.#mapLayouts((snapshot) =>
			withoutTabs(
				snapshot,
				(tab) => tab.file?.workspacePath === workspacePath && isSameOrInside(tab.file.path, path)
			)
		);
		this.#emit();
	}

	#createTab(): SidePanelTab {
		return { id: `tab-${this.#nextId++}`, view: null, selectedKey: null };
	}

	#split(
		layout: SidePanelLayout,
		targetPaneId: string,
		tab: SidePanelTab,
		side: DropSide
	): SidePanelSnapshot {
		const newPane: SidePanelPane = {
			type: 'pane',
			id: `pane-${this.#nextId++}`,
			tabs: [tab],
			activeTabId: tab.id
		};

		const splitId = `split-${this.#nextId++}`;
		const direction: SplitDirection = side === 'left' || side === 'right' ? 'row' : 'column';
		const before = side === 'left' || side === 'top';

		return {
			layout: mapPanes(layout, (pane) =>
				pane.id === targetPaneId
					? {
							type: 'split',
							id: splitId,
							direction,
							ratio: 0.5,
							first: before ? newPane : pane,
							second: before ? pane : newPane
						}
					: pane
			),
			activePaneId: newPane.id
		};
	}

	#paneOf(tabId: string) {
		return this.panes.find((pane) => pane.tabs.some((tab) => tab.id === tabId));
	}

	#setPanes(map: (pane: SidePanelPane) => SidePanelLayout) {
		this.panel = { ...this.panel, layout: mapPanes(this.panel.layout, map) };
	}

	#setTabs(map: (tab: SidePanelTab) => SidePanelTab) {
		this.panel = mapTabs(this.panel, map);
	}

	#mapLayouts(map: (snapshot: SidePanelSnapshot) => SidePanelSnapshot) {
		this.panel = map(this.panel);

		for (const [key, snapshot] of this.#snapshots) {
			if (key !== this.#layoutKey) this.#snapshots.set(key, map(snapshot));
		}
	}

	#focus(pane: SidePanelPane, patch: Partial<Pick<SidePanelPane, 'tabs' | 'activeTabId'>>) {
		this.#setPanes((candidate) => (candidate === pane ? { ...pane, ...patch } : candidate));
		this.panel = { ...this.panel, activePaneId: pane.id };
	}

	#show(existing: SidePanelTab | undefined, content: SidePanelTabPatch, pane = this.activePane) {
		const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0]!;
		const target = existing ?? (active.view === null ? active : this.#createTab());
		const tab = { ...target, ...content };
		const targetPane = this.#paneOf(target.id) ?? pane;

		this.#focus(targetPane, {
			tabs: targetPane.tabs.includes(target)
				? targetPane.tabs.map((item) => (item === target ? tab : item))
				: [...targetPane.tabs, tab],
			activeTabId: tab.id
		});
		this.#emit();
	}

	#emit() {
		this.#version += 1;

		for (const listener of this.#listeners) listener();
	}
}

export function useArtifactPanel() {
	const [panel] = useState(() => new ArtifactPanel());
	useStore(panel);

	useEffect(() => {
		const bridge = window.sprocketDesktopBridge;

		// Electron cancels unloads without prompting, so the desktop app asks before quitting instead.
		if (bridge) {
			let reported: boolean | null = null;

			const report = () => {
				if (panel.hasFileDrafts === reported) return;
				reported = panel.hasFileDrafts;
				void bridge.setUnsavedChanges(reported);
			};

			report();

			return panel.subscribe(report);
		}

		const warn = (event: BeforeUnloadEvent) => {
			if (panel.hasFileDrafts) event.preventDefault();
		};

		window.addEventListener('beforeunload', warn);

		return () => window.removeEventListener('beforeunload', warn);
	}, [panel]);

	return panel;
}
