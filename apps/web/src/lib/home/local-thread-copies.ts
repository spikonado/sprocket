import { useCallback, useEffect, useRef, useState } from 'react';
import type { Id } from '@convex/_generated/dataModel';
import type { LocalApi, LocalThreadCopy } from '$lib/types/sprocket';
import { useLatest } from '$lib/use-latest';

type Listing = { userId: string; threads: LocalThreadCopy[] };

/** Threads that expired from the cloud but this machine still has, refreshed on focus instead of polled. */
export function useLocalThreadCopies(
	api: Pick<LocalApi, 'listLocalThreadCopies' | 'deleteLocalThreadCopy'> | null,
	userId: string | null,
	visible: boolean
) {
	const [listing, setListing] = useState<Listing | null>(null);
	const newest = useRef<Listing | null>(null);
	const started = useRef(0);
	// Listings started before the shown one, or before a delete, may be stale.
	const shownThrough = useRef(0);
	const signedInUserId = useLatest(userId);

	const show = useCallback((next: Listing) => {
		newest.current = next;
		setListing(next);
	}, []);

	/** Resolves to the newest list this machine reported for the user, even when this listing failed. */
	const refresh = useCallback(async (): Promise<LocalThreadCopy[] | null> => {
		if (!api || !userId) return null;

		const request = ++started.current;
		const threads = await api.listLocalThreadCopies({ userId }).catch(() => null);

		if (threads && request > shownThrough.current) {
			shownThrough.current = request;
			show({ userId, threads });
		}

		return newest.current?.userId === userId ? newest.current.threads : null;
	}, [api, userId, show]);

	useEffect(() => {
		if (!visible) return;
		void refresh();
		const onFocus = () => void refresh();
		window.addEventListener('focus', onFocus);

		return () => window.removeEventListener('focus', onFocus);
	}, [refresh, visible]);

	const remove = useCallback(
		async (threadId: Id<'threadRecords'>) => {
			if (!api || !userId) throw new Error('This machine is not connected.');
			await api.deleteLocalThreadCopy({ userId, threadId });

			if (signedInUserId.current !== userId) return;

			shownThrough.current = started.current;
			const current = newest.current;

			if (current) {
				show({ ...current, threads: current.threads.filter((t) => t.threadId !== threadId) });
			}

			void refresh();
		},
		[api, userId, refresh, show, signedInUserId]
	);

	const threads = listing?.userId === userId ? listing.threads : [];

	return { threads, refresh, remove };
}
