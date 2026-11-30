import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { usePolledStatus } from './use-connectors';

it.each(['resolve', 'reject'])(
	'discards an old account load that later %ss and clears status when disconnected',
	async (outcome) => {
		const oldLoad = Promise.withResolvers<string>();
		const newLoad = Promise.withResolvers<string>();

		const oldFetch = vi
			.fn()
			.mockResolvedValueOnce('Account A')
			.mockReturnValueOnce(oldLoad.promise);

		const newFetch = () => newLoad.promise;

		const { result, rerender } = renderHook<
			ReturnType<typeof usePolledStatus<string>>,
			{ fetchStatus: (() => Promise<string>) | null }
		>(({ fetchStatus }) => usePolledStatus(fetchStatus, () => null, 'Could not load account.'), {
			initialProps: { fetchStatus: oldFetch }
		});

		await waitFor(() => expect(result.current.status).toBe('Account A'));
		act(() => {
			void result.current.reload();
		});
		rerender({ fetchStatus: newFetch });
		expect(result.current.status).toBeNull();
		expect(result.current.checking).toBe(true);

		await act(async () => {
			if (outcome === 'resolve') oldLoad.resolve('Stale account A');
			else oldLoad.reject(new Error('Old account disconnected.'));
		});
		expect(result.current.status).toBeNull();
		expect(result.current.loadError).toBeNull();
		expect(result.current.checking).toBe(true);
		await act(async () => newLoad.resolve('Account B'));
		expect(result.current.status).toBe('Account B');
		expect(result.current.checking).toBe(false);
		rerender({ fetchStatus: null });
		expect(result.current.status).toBeNull();
		expect(result.current.loadError).toBeNull();
		expect(result.current.checking).toBe(false);
	}
);
