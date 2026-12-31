import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Doc } from '@convex/_generated/dataModel';
import {
	CLOSED_INBOX_SECTIONS,
	useThreadInbox,
	type InboxOverviewHook,
	type InboxQueryHook,
	type InboxQueryResult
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
