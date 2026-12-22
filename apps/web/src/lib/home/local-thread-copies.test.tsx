import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { fixtureId } from '$lib/convex-test-client';
import type { LocalThreadCopy } from '$lib/types/sprocket';
import { useLocalThreadCopies } from './local-thread-copies';

const kept: LocalThreadCopy = {
	threadId: fixtureId<'threadRecords'>('kept'),
	title: null,
	repositoryKey: 'repo',
	lastMessageAt: 0
};

function controlledApi() {
	const requests: PromiseWithResolvers<LocalThreadCopy[]>[] = [];

	const api = {
		listLocalThreadCopies: () => {
			const request = Promise.withResolvers<LocalThreadCopy[]>();
			requests.push(request);

			return request.promise;
		},
		deleteLocalThreadCopy: async () => {}
	};

	return { api, requests };
}

it('answers overlapping refreshes with the newest successful list', async () => {
	const { api, requests } = controlledApi();
	const { result } = renderHook(() => useLocalThreadCopies(api, 'user', false));

	const first = result.current.refresh();
	const second = result.current.refresh();
	const third = result.current.refresh();

	await act(async () => {
		requests[1].resolve([kept]);
		requests[0].resolve([]);
		requests[2].reject(new Error('offline'));
	});

	expect(await first).toEqual([kept]);
	expect(await second).toEqual([kept]);
	expect(await third).toBeNull();
	expect(result.current.threads).toEqual([kept]);
});

it('answers a successful refresh without waiting for a stalled older one', async () => {
	const { api, requests } = controlledApi();
	const { result } = renderHook(() => useLocalThreadCopies(api, 'user', false));
	void result.current.refresh();
	const second = result.current.refresh();

	await act(async () => requests[1].resolve([]));

	expect(await second).toEqual([]);
});

it('keeps a deleted copy out when a listing from before the delete lands later', async () => {
	const { api, requests } = controlledApi();
	const { result } = renderHook(() => useLocalThreadCopies(api, 'user', false));
	const first = result.current.refresh();

	await act(() => result.current.remove(kept.threadId));

	await act(async () => {
		requests[1].reject(new Error('offline'));
		requests[0].resolve([kept]);
	});

	expect(await first).toBeNull();
	expect(result.current.threads).toEqual([]);
});

it('keeps listings of the next account when a delete finishes after switching to it', async () => {
	const { api, requests } = controlledApi();
	const deleted = Promise.withResolvers<void>();
	api.deleteLocalThreadCopy = () => deleted.promise;

	const { result, rerender } = renderHook(
		({ userId }) => useLocalThreadCopies(api, userId, false),
		{ initialProps: { userId: 'a' } }
	);

	const removed = result.current.remove(kept.threadId);
	rerender({ userId: 'b' });
	const listed = result.current.refresh();

	await act(async () => {
		deleted.resolve();
		await removed;
		requests[0].resolve([kept]);
	});

	expect(await listed).toEqual([kept]);
});

it('keeps a deleted copy out after switching away and back during the delete', async () => {
	const { api, requests } = controlledApi();
	const deleted = Promise.withResolvers<void>();
	api.deleteLocalThreadCopy = () => deleted.promise;

	const { result, rerender } = renderHook(
		({ userId }) => useLocalThreadCopies(api, userId, false),
		{ initialProps: { userId: 'a' } }
	);

	void result.current.refresh();
	const removed = result.current.remove(kept.threadId);
	rerender({ userId: 'b' });
	void result.current.refresh();

	await act(async () => {
		deleted.resolve();
		await removed;
		requests[1].reject(new Error('offline'));
		requests[0].resolve([kept]);
	});

	rerender({ userId: 'a' });

	expect(result.current.threads).toEqual([]);
});
