import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Doc } from '@convex/_generated/dataModel';
import {
	useRevealInboxThread,
	useThreadInbox,
	type InboxQueryHook,
	type InboxQueryResult,
	type InboxSectionData
} from '$lib/project/inbox';
import { fixtureId } from '$lib/convex-test-client';

function threadRecord(): Doc<'threadRecords'> & { serviceTier: string; fastMode: boolean } {
	return {
		_id: fixtureId<'threadRecords'>('thread-1'),
		_creationTime: 1,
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
	settledOpen: true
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

it('requests every section with normalized repositories when enabled', () => {
	const query = vi.fn<InboxQueryHook>(() => inboxQuery());
	renderHook(() =>
		useThreadInbox(
			{
				...openInbox,
				repositoryKeys: ['zeta', 'alpha', 'zeta']
			},
			query
		)
	);

	expect(query.mock.calls.map(([call]) => call.args)).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha', 'zeta'] },
		{ section: 'working', repositoryKeys: ['alpha', 'zeta'] },
		{ section: 'snoozed', repositoryKeys: ['alpha', 'zeta'] },
		{ section: 'settled', repositoryKeys: ['alpha', 'zeta'] }
	]);
});

it('requests the settled section when it is opened', () => {
	const query = vi.fn<InboxQueryHook>(() => inboxQuery());

	const { rerender } = renderHook(
		(settledOpen) => useThreadInbox({ ...openInbox, settledOpen }, query),
		{ initialProps: false }
	);

	expect(query.mock.calls.map(([call]) => call.args)).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha'] },
		{ section: 'working', repositoryKeys: ['alpha'] },
		{ section: 'snoozed', repositoryKeys: ['alpha'] },
		'skip'
	]);
	query.mockClear();
	rerender(true);
	expect(query.mock.calls.map(([call]) => call.args)).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha'] },
		{ section: 'working', repositoryKeys: ['alpha'] },
		{ section: 'snoozed', repositoryKeys: ['alpha'] },
		{ section: 'settled', repositoryKeys: ['alpha'] }
	]);
});

it.each([{ visible: false }, { userId: null }, { repositoryKeys: [] }])(
	'skips every section with %j',
	(input) => {
		const query = vi.fn<InboxQueryHook>(() => inboxQuery());
		renderHook(() => useThreadInbox({ ...openInbox, ...input }, query));
		expect(query.mock.calls.map(([call]) => call.args)).toEqual(['skip', 'skip', 'skip', 'skip']);
	}
);

it('maps query state into sections, preserving errors and pagination', () => {
	const loadMore = vi.fn<(numItems: number) => void>();
	const rows = [threadRecord()];

	const query = vi.fn<InboxQueryHook>((options) =>
		options.args !== 'skip' && options.args.section === 'unsettled'
			? inboxQuery({
					data: rows,
					canLoadMore: true,
					loadMore
				})
			: inboxQuery({ error: new Error('Inbox query failed.') })
	);

	const { result } = renderHook(() => useThreadInbox(openInbox, query));

	const [unsettled, , , settled] = result.current.sections;
	expect(unsettled).toMatchObject({
		state: 'unsettled',
		rows,
		loading: false,
		canLoadMore: true,
		error: undefined
	});
	unsettled.loadMore();
	expect(loadMore).toHaveBeenCalledExactlyOnceWith(10);
	expect(settled.error).toBe('Inbox query failed.');
});

it('passes the trimmed search to every section after a debounce and drops it when cleared', () => {
	vi.useFakeTimers();
	const query = vi.fn<InboxQueryHook>(() => inboxQuery());

	const { rerender } = renderHook((search) => useThreadInbox({ ...openInbox, search }, query), {
		initialProps: ''
	});

	query.mockClear();
	rerender('  rover ');
	expect(query.mock.calls.map(([call]) => call.args)).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha'] },
		{ section: 'working', repositoryKeys: ['alpha'] },
		{ section: 'snoozed', repositoryKeys: ['alpha'] },
		{ section: 'settled', repositoryKeys: ['alpha'] }
	]);
	query.mockClear();
	act(() => {
		vi.advanceTimersByTime(250);
	});
	expect(query.mock.calls.map(([call]) => call.args)).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha'], query: 'rover' },
		{ section: 'working', repositoryKeys: ['alpha'], query: 'rover' },
		{ section: 'snoozed', repositoryKeys: ['alpha'], query: 'rover' },
		{ section: 'settled', repositoryKeys: ['alpha'], query: 'rover' }
	]);
	query.mockClear();
	rerender('');
	expect(query.mock.calls.map(([call]) => call.args)).toEqual([
		{ section: 'unsettled', repositoryKeys: ['alpha'] },
		{ section: 'working', repositoryKeys: ['alpha'] },
		{ section: 'snoozed', repositoryKeys: ['alpha'] },
		{ section: 'settled', repositoryKeys: ['alpha'] }
	]);
});

it.each([
	{ userId: null },
	{ userId: 'user-b' },
	{ repositoryKeys: ['other-project'] },
	{ search: 'new search' }
])('clears paused navigation rows when the inbox scope changes: %j', (change) => {
	const thread = threadRecord();

	const query: InboxQueryHook = ({ args }) =>
		inboxQuery({ data: args !== 'skip' && args.section === 'unsettled' ? [thread] : [] });

	const { result, rerender } = renderHook((input) => useThreadInbox(input, query), {
		initialProps: openInbox
	});

	const pausedInbox = { ...openInbox, visible: false };
	rerender(pausedInbox);
	expect(result.current.readPausedRows().map((row) => row._id)).toEqual([thread._id]);
	rerender({ ...pausedInbox, ...change });
	expect(result.current.readPausedRows()).toEqual([]);
	rerender(pausedInbox);
	expect(result.current.readPausedRows()).toEqual([]);
});

it('does not retain the previous search results when collapsed before debounce', () => {
	vi.useFakeTimers();
	const thread = threadRecord();

	const query: InboxQueryHook = ({ args }) =>
		inboxQuery({ data: args !== 'skip' && args.section === 'unsettled' ? [thread] : [] });

	const { result, rerender } = renderHook((input) => useThreadInbox(input, query), {
		initialProps: openInbox
	});

	const nextSearch = { ...openInbox, search: 'new search' };
	rerender(nextSearch);
	rerender({ ...nextSearch, visible: false });
	expect(result.current.readPausedRows()).toEqual([]);
});
