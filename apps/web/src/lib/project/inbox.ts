import {
	usePaginatedQuery_experimental as usePaginatedQueryResult,
	useQuery_experimental as useQueryResult,
	type UsePaginatedQueryObjectReturnType,
	type UsePaginatedQueryOptions
} from 'convex/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { storedInbox, type InboxState } from '@convex/lib/inboxState';
import { useRevealPaginatedThread } from '$lib/project/useThreadTree';

const INBOX_PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 250;

export type InboxQueryOptions = UsePaginatedQueryOptions<typeof api.inbox.list>;

export type InboxQueryResult = UsePaginatedQueryObjectReturnType<typeof api.inbox.list>;

export type InboxQueryHook = (options: InboxQueryOptions) => InboxQueryResult;

export type InboxOverviewHook = typeof useQueryResult<typeof api.inbox.overview>;

export type CollapsibleInboxState = Exclude<InboxState, 'unsettled'>;

export type OpenInboxSections = Record<CollapsibleInboxState, boolean>;

export const CLOSED_INBOX_SECTIONS: OpenInboxSections = {
	working: false,
	snoozed: false,
	settled: false
};

export function inboxSectionOpen(open: OpenInboxSections, state: InboxState) {
	return state === 'unsettled' || open[state];
}

function normalizeRepositoryKeys(repositoryKeys: string[]): string[] {
	return [...new Set(repositoryKeys)].sort();
}

type InboxSectionInput = {
	state: InboxState;
	overview: ReturnType<InboxOverviewHook>;
	userId: string | null;
	visible: boolean;
	scope: string | null;
	repositoryKeys: string[];
	search: string;
	requestedSearch: string;
};

function useInboxSection(input: InboxSectionInput, queryHook: InboxQueryHook) {
	const { state, overview, userId, visible, scope, repositoryKeys, search, requestedSearch } =
		input;

	const first =
		overview.status === 'success' ? overview.data.find((page) => page.state === state) : undefined;

	const [moreScope, setMoreScope] = useState<string | null>(null);
	const paginating = visible && !!scope && scope === moreScope;

	useEffect(() => {
		if (moreScope !== scope || !visible) setMoreScope(null);
	}, [moreScope, scope, visible]);

	// Let one paginated query own the whole section. A moving preview boundary must not
	// reset loaded pages or splice two different live rankings together.
	const query = queryHook({
		query: api.inbox.list,
		args: paginating ? { section: state, repositoryKeys, query: search || undefined } : 'skip',
		initialNumItems: (first?.rows.length ?? 0) + INBOX_PAGE_SIZE
	});

	const lastLoaded = useRef<{ scope: string | null; rows: Doc<'threadRecords'>[] }>({
		scope: null,
		rows: []
	});

	const rows = paginating && query.data?.length ? query.data : (first?.rows ?? []);
	// The live list can still show the previous search during debounce.
	const loadedRows = visible && first && search === requestedSearch ? rows : undefined;

	useLayoutEffect(() => {
		if (lastLoaded.current.scope !== scope) lastLoaded.current = { scope, rows: [] };

		if (scope && loadedRows?.every((row) => row.userId === userId)) {
			lastLoaded.current = { scope, rows: loadedRows };
		}
	}, [scope, loadedRows, userId]);

	const section: InboxSectionData = {
		state,
		rows,
		loading: paginating
			? query.isLoading
			: state === 'unsettled' && visible && !!scope && overview.status === 'pending',
		canLoadMore: paginating ? query.canLoadMore : !!first?.canLoadMore,
		error: paginating
			? query.error?.message
			: state === 'unsettled' && overview.status === 'error'
				? overview.error.message
				: undefined,
		loadMore: () => {
			if (paginating) query.loadMore(INBOX_PAGE_SIZE);
			else setMoreScope(scope);
		}
	};

	return {
		section,
		readPausedRows: () => (lastLoaded.current.scope === scope ? lastLoaded.current.rows : [])
	};
}

type InboxInput = {
	userId: string | null;
	visible: boolean;
	repositoryKeys: string[];
	openSections: OpenInboxSections;
	search?: string;
};

function useDebouncedSearch(search: string): string {
	const [debounced, setDebounced] = useState(search);

	useEffect(() => {
		const timer = setTimeout(() => setDebounced(search), SEARCH_DEBOUNCE_MS);

		return () => clearTimeout(timer);
	}, [search]);

	return search === '' ? '' : debounced;
}

export function useThreadInbox(
	input: InboxInput,
	overviewHook: InboxOverviewHook = useQueryResult,
	queryHook: InboxQueryHook = usePaginatedQueryResult
) {
	const requestedSearch = input.search?.trim() ?? '';
	const search = useDebouncedSearch(requestedSearch);
	const repositoryKeys = normalizeRepositoryKeys(input.repositoryKeys);

	const scope =
		input.userId && repositoryKeys.length > 0
			? JSON.stringify([input.userId, repositoryKeys, requestedSearch])
			: null;

	const overview = overviewHook({
		query: api.inbox.overview,
		args: input.visible && scope ? { repositoryKeys, query: search || undefined } : 'skip'
	});

	const sectionInput = (state: InboxState): InboxSectionInput => ({
		state,
		overview,
		scope: inboxSectionOpen(input.openSections, state) ? scope : null,
		userId: input.userId,
		visible: input.visible,
		repositoryKeys,
		search,
		requestedSearch
	});

	const unsettled = useInboxSection(sectionInput('unsettled'), queryHook);
	const working = useInboxSection(sectionInput('working'), queryHook);
	const snoozed = useInboxSection(sectionInput('snoozed'), queryHook);
	const settled = useInboxSection(sectionInput('settled'), queryHook);

	return {
		resultScope:
			input.visible && overview.status === 'success' && search === requestedSearch ? scope : null,
		sections: [unsettled.section, working.section, snoozed.section, settled.section],
		readPausedRows: () => [
			...unsettled.readPausedRows(),
			...working.readPausedRows(),
			...snoozed.readPausedRows(),
			...settled.readPausedRows()
		]
	};
}

export type InboxSectionData = {
	state: InboxState;
	rows: Doc<'threadRecords'>[];
	loading: boolean;
	canLoadMore: boolean;
	error?: string;
	loadMore: () => void;
};

export function useRevealInboxThread(
	root: Doc<'threadRecords'> | null,
	repositoryKeys: readonly string[],
	sections: readonly InboxSectionData[]
) {
	const visibleRoot = root && repositoryKeys.includes(root.repositoryKey) ? root : null;
	const emptyPage = { rows: [], loading: false, canLoadMore: false, loadMore: () => {} };

	const state = visibleRoot ? storedInbox(visibleRoot).state : 'unsettled';

	useRevealPaginatedThread(
		visibleRoot?._id ?? null,
		sections.find((section) => section.state === state) ?? emptyPage
	);
}
