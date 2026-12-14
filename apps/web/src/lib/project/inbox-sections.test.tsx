import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Doc } from '@convex/_generated/dataModel';
import {
	CLOSED_INBOX_SECTIONS,
	useRevealInboxThread,
	useThreadInbox,
	type InboxOverviewHook,
	type InboxQueryHook,
	type InboxQueryResult,
	type InboxSectionData
} from '$lib/project/inbox';
import { fixtureId } from '$lib/convex-test-client';

function threadRecord(): Doc<'threadRecords'> & { serviceTier: string; fastMode: boolean } {
	return {
		_id: fixtureId<'threadRecords'>('thread-1'),
		_creationTime: 1,
		completionProvider: 'spikonado',
		userId: 'user-a',
		repositoryKey: 'alpha',
		selectedModel: 'model',
		reasoningEffort: 'high' as const,
		serviceTier: 'standard',
		fastMode: false,
		title: 'Thread',
		lastMessageAt: 1,
		status: 'completed'
	};
}

function inboxQuery(
	overrides: {
		data?: ReturnType<typeof threadRecord>[];
		canLoadMore?: boolean;
		error?: Error;
		loadMore?: (numItems: number) => void;
	} = {}
): InboxQueryResult {
	const loadMore = overrides.loadMore ?? (() => {});

	if (overrides.error) {
		return {
			data: overrides.data ?? [],
			status: 'error',
			canLoadMore: false,
			isLoading: false,
			error: overrides.error,
			loadMore
		};
	}

	return {
		data: overrides.data ?? [],
		status: 'success',
		canLoadMore: overrides.canLoadMore ?? false,
		isLoading: false,
		error: undefined,
		loadMore
	};
}

const openInbox: Parameters<typeof useThreadInbox>[0] = {
	userId: 'user-a',
	visible: true,
	repositoryKeys: ['alpha'],
	openSections: { working: true, snoozed: true, settled: true }
};

afterEach(() => {
	vi.useRealTimers();
});

it('reveals the selected root only in its included project and lifecycle section', () => {
	const loadUnsettled = vi.fn();
	const loadWorking = vi.fn();
	const loadSettled = vi.fn();
	const root = threadRecord();

	const sections: InboxSectionData[] = [
		{ state: 'unsettled', rows: [], loading: false, canLoadMore: true, loadMore: loadUnsettled },
		{ state: 'working', rows: [], loading: false, canLoadMore: true, loadMore: loadWorking },
		{ state: 'settled', rows: [], loading: false, canLoadMore: true, loadMore: loadSettled }
	];

	const { rerender } = renderHook(
		({ root, repositoryKeys }) => useRevealInboxThread(root, repositoryKeys, sections),
		{ initialProps: { root, repositoryKeys: ['other-project'] } }
	);

	expect(loadUnsettled).toHaveBeenCalledTimes(0);
	expect(loadSettled).toHaveBeenCalledTimes(0);
	rerender({ root, repositoryKeys: ['alpha'] });
	expect(loadUnsettled).toHaveBeenCalledTimes(1);
	expect(loadSettled).toHaveBeenCalledTimes(0);
	rerender({ root: { ...root, inbox: { state: 'working' } }, repositoryKeys: ['alpha'] });
	expect(loadWorking).toHaveBeenCalledTimes(1);
	rerender({
		root: { ...root, inbox: { state: 'settled', settledAt: 1 } },
		repositoryKeys: ['alpha']
	});
	expect(loadSettled).toHaveBeenCalledTimes(1);
	rerender({ root: { ...root, inbox: { state: 'settled', settledAt: 1 } }, repositoryKeys: [] });
	expect(loadUnsettled).toHaveBeenCalledTimes(1);
	expect(loadWorking).toHaveBeenCalledTimes(1);
	expect(loadSettled).toHaveBeenCalledTimes(1);
});

const overview: InboxOverviewHook = ({ args }) =>
	args === 'skip'
		? { status: 'pending' }
		: {
				status: 'success',
				data: [{ state: 'unsettled', rows: [threadRecord()], canLoadMore: true }]
			};

it('subscribes only to the requested continuation and keeps both pages for navigation', () => {
	const loadMore = vi.fn();
	const next = { ...threadRecord(), _id: fixtureId<'threadRecords'>('thread-2') };

	const query = vi.fn<InboxQueryHook>(({ args }) =>
		args === 'skip'
			? inboxQuery()
			: inboxQuery({ data: [threadRecord(), next], canLoadMore: true, loadMore })
	);

	const input = { ...openInbox, repositoryKeys: ['zeta', 'alpha', 'zeta'], search: ' rover ' };
	let previewHasMore = true;

	const shrinkingOverview: InboxOverviewHook = (options) => {
		const result = overview(options);

		return result.status === 'success'
			? {
					...result,
					data: result.data.map((page) => ({ ...page, canLoadMore: previewHasMore }))
				}
			: result;
	};

	const { result, rerender } = renderHook(
		(props) => useThreadInbox(props, shrinkingOverview, query),
		{ initialProps: { ...input, openSections: CLOSED_INBOX_SECTIONS } }
	);

	const requests = () =>
		query.mock.calls.map(([call]) => call.args).filter((args) => args !== 'skip');

	rerender(input);
	expect(requests()).toEqual([]);
	expect(result.current.sections[0]).toMatchObject({ rows: [threadRecord()], canLoadMore: true });
	act(() => result.current.sections[0].loadMore());
	expect(requests()).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha', 'zeta'], query: 'rover' }
	]);
	expect(result.current.sections[0].rows).toEqual([threadRecord(), next]);
	previewHasMore = false;
	rerender(input);
	expect(result.current.sections[0].rows).toEqual([threadRecord(), next]);
	act(() => result.current.sections[0].loadMore());
	expect(loadMore).toHaveBeenCalledOnce();
	query.mockClear();
	rerender({ ...input, visible: false });
	expect(result.current.readPausedRows()).toEqual([threadRecord(), next]);
	rerender(input);
	expect(requests()).toEqual([]);
});

it.each([{ visible: false }, { userId: null }, { repositoryKeys: [] }])(
	'skips every section with %j',
	(input) => {
		const first = vi.fn(overview);
		const query = vi.fn<InboxQueryHook>(() => inboxQuery());
		renderHook(() => useThreadInbox({ ...openInbox, ...input }, first, query));
		expect(first.mock.lastCall?.[0].args).toBe('skip');
		expect(query.mock.calls.every(([call]) => call.args === 'skip')).toBe(true);
	}
);

it('keeps overview rows visible when loading more fails', () => {
	const query: InboxQueryHook = () => inboxQuery({ error: new Error('Inbox query failed.') });
	const { result } = renderHook(() => useThreadInbox(openInbox, overview, query));
	act(() => result.current.sections[0].loadMore());
	expect(result.current.sections[0]).toMatchObject({
		rows: [threadRecord()],
		error: 'Inbox query failed.'
	});
});

it('debounces trimmed searches on the normalized overview and clears immediately', () => {
	vi.useFakeTimers();
	const first = vi.fn(overview);
	const input = { ...openInbox, repositoryKeys: ['zeta', 'alpha', 'zeta'] };

	const { rerender } = renderHook(
		(search) => useThreadInbox({ ...input, search }, first, () => inboxQuery()),
		{ initialProps: '' }
	);

	const repositoryKeys = ['alpha', 'zeta'];
	rerender('  rover ');
	expect(first.mock.lastCall?.[0].args).toEqual({ repositoryKeys });
	act(() => {
		vi.advanceTimersByTime(250);
	});
	expect(first.mock.lastCall?.[0].args).toEqual({ repositoryKeys, query: 'rover' });
	rerender('');
	expect(first.mock.lastCall?.[0].args).toEqual({ repositoryKeys });
});

it.each([
	{ userId: null },
	{ userId: 'user-b' },
	{ repositoryKeys: ['other-project'] },
	{ search: 'new search' }
])('clears paused navigation rows when the inbox scope changes: %j', (change) => {
	const { result, rerender } = renderHook(
		(input) => useThreadInbox(input, overview, () => inboxQuery()),
		{ initialProps: openInbox }
	);

	const pausedInbox = { ...openInbox, visible: false };
	rerender(pausedInbox);
	expect(result.current.readPausedRows()).toEqual([threadRecord()]);
	rerender({ ...pausedInbox, ...change });
	expect(result.current.readPausedRows()).toEqual([]);
	rerender(pausedInbox);
	expect(result.current.readPausedRows()).toEqual([]);
});

it('does not retain the previous search results when collapsed before debounce', () => {
	vi.useFakeTimers();

	const { result, rerender } = renderHook(
		(input) => useThreadInbox(input, overview, () => inboxQuery()),
		{ initialProps: openInbox }
	);

	const nextSearch = { ...openInbox, search: 'new search' };
	rerender(nextSearch);
	rerender({ ...nextSearch, visible: false });
	expect(result.current.readPausedRows()).toEqual([]);
});
