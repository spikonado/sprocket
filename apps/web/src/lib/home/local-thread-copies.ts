import { useCallback, useEffect, useRef, useState } from 'react';
import type { Id } from '@convex/_generated/dataModel';
import type { LocalApi, LocalThreadCopy } from '$lib/types/sprocket';

/** Threads that expired from the cloud but this machine still has, refreshed on focus instead of polled. */
export function useLocalThreadCopies(
	api: Pick<LocalApi, 'listLocalThreadCopies' | 'deleteLocalThreadCopy'> | null,
	userId: string | null,
	visible: boolean
) {
	const [copies, setCopies] = useState<{
		userId: string;
		threads: LocalThreadCopy[];
	} | null>(null);

	const started = useRef(0);

	const newest = useRef<{ request: number; userId: string; threads: LocalThreadCopy[] } | null>(
		null
	);

	const unsettled = useRef<Promise<unknown>>(Promise.resolve());
	const currentUserId = useRef(userId);

	useEffect(() => {
		currentUserId.current = userId;
	}, [userId]);

	/** Resolves to the newest successful list once every request started so far settles. `null` means none since this call succeeded. */
	const refresh = useCallback(async (): Promise<LocalThreadCopy[] | null> => {
		if (!api || !userId || currentUserId.current !== userId) return null;

		const request = ++started.current;

		const listed = api.listLocalThreadCopies({ userId }).then(
			(threads) => {
				if (newest.current && newest.current.request > request) return;

				newest.current = { request, userId, threads };
				setCopies({ userId, threads });
			},
			// A failed refresh keeps the last list.
			() => {}
		);

		unsettled.current = Promise.all([unsettled.current, listed]);
		let awaited: Promise<unknown>;

		do {
			awaited = unsettled.current;
			await awaited;
		} while (awaited !== unsettled.current);

		const result = newest.current;

		return result && result.request >= request && result.userId === userId ? result.threads : null;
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
