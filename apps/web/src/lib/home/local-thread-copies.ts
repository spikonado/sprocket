import { useCallback, useEffect, useRef, useState } from 'react';
import type { Id } from '@convex/_generated/dataModel';
import type { LocalApi, LocalThreadCopy } from '$lib/types/sprocket';

/** Threads that expired from the cloud but this machine still has, refreshed on focus instead of polled. */
export function useLocalThreadCopies(
	api: LocalApi | null,
	userId: string | null,
	visible: boolean
) {
	const [copies, setCopies] = useState<{
		userId: string;
		threads: LocalThreadCopy[];
	} | null>(null);

	const latestRequest = useRef<Promise<LocalThreadCopy[] | null>>(Promise.resolve(null));
	const currentUserId = useRef(userId);

	useEffect(() => {
		currentUserId.current = userId;
	}, [userId]);

	/** Resolves to the newest successful list, so an older answer never wins. `null` means nothing could be listed. */
	const refresh = useCallback(async (): Promise<LocalThreadCopy[] | null> => {
		if (!api || !userId || currentUserId.current !== userId) return null;

		const request: Promise<LocalThreadCopy[] | null> = api.listLocalThreadCopies({ userId }).then(
			(threads) => {
				if (latestRequest.current === request) setCopies({ userId, threads });

				return threads;
			},
			// A failed refresh keeps the last list.
			() => null
		);

		latestRequest.current = request;
		let answered = request;
		let threads = await answered;

		while (latestRequest.current !== answered) {
			answered = latestRequest.current;
			threads = (await answered) ?? threads;
		}

		return threads;
	}, [api, userId]);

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
			setCopies(
				(previous) =>
					previous && {
						userId: previous.userId,
						threads: previous.threads.filter((thread) => thread.threadId !== threadId)
					}
			);
			void refresh();
		},
		[api, userId, refresh]
	);

	const threads = copies && copies.userId === userId ? copies.threads : [];

	return { threads, refresh, remove };
}
