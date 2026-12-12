import {
	usePaginatedQuery_experimental as usePaginatedQueryResult,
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

function normalizeRepositoryKeys(repositoryKeys: string[]): string[] {
	return [...new Set(repositoryKeys)].sort();
}

type InboxSectionInput = {
	state: InboxState;
	userId: string | null;
	visible: boolean;
	scope: string | null;
	repositoryKeys: string[];
	search: string;
	requestedSearch: string;
};

function useInboxSection(input: InboxSectionInput, queryHook: InboxQueryHook) {
	const { userId, visible, scope, repositoryKeys, search, requestedSearch } = input;

	const query = queryHook({
		query: api.inbox.list,
		args:
			visible && scope
				? {
						section: input.state,
						repositoryKeys,
						query: search || undefined
					}
				: 'skip',
		initialNumItems: INBOX_PAGE_SIZE
	});

	const lastLoaded = useRef<{ scope: string | null; rows: Doc<'threadRecords'>[] }>({
		scope: null,
		rows: []
	});

	// The live list can still show the previous search during debounce.
	const loadedRows =
		visible && search === requestedSearch && query.status !== 'error' ? query.data : undefined;

	useLayoutEffect(() => {
		if (lastLoaded.current.scope !== scope) lastLoaded.current = { scope, rows: [] };

		if (scope && loadedRows?.every((row) => row.userId === userId)) {
			lastLoaded.current = { scope, rows: loadedRows };
		}
	}, [scope, loadedRows, userId]);

	const section: InboxSectionData = {
		state: input.state,
		rows: query.data ?? [],
		loading: query.isLoading,
		canLoadMore: query.canLoadMore,
		error: query.error?.message,
		loadMore: () => query.loadMore(INBOX_PAGE_SIZE)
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
	settledOpen: boolean;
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
	queryHook: InboxQueryHook = usePaginatedQueryResult
) {
	const requestedSearch = input.search?.trim() ?? '';
	const search = useDebouncedSearch(requestedSearch);
	const repositoryKeys = normalizeRepositoryKeys(input.repositoryKeys);

	const scope =
		input.userId && repositoryKeys.length > 0
			? JSON.stringify([input.userId, repositoryKeys, requestedSearch])
			: null;

	const sectionInput = {
		userId: input.userId,
		visible: input.visible,
		repositoryKeys,
		search,
		requestedSearch
	};

	const unsettled = useInboxSection({ state: 'unsettled', scope, ...sectionInput }, queryHook);
	const working = useInboxSection({ state: 'working', scope, ...sectionInput }, queryHook);
	const snoozed = useInboxSection({ state: 'snoozed', scope, ...sectionInput }, queryHook);

	const settled = useInboxSection(
		{ state: 'settled', scope: input.settledOpen ? scope : null, ...sectionInput },
		queryHook
	);

	return {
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
