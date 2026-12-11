import { v, type Infer } from 'convex/values';

export const vInbox = v.union(
	v.object({ state: v.literal('unsettled') }),
	v.object({ state: v.literal('working') }),
	v.object({ state: v.literal('settled'), settledAt: v.number() })
);

export type Inbox = Infer<typeof vInbox>;

export const vInboxState = v.union(v.literal('unsettled'), v.literal('settled'));

export type InboxState = Infer<typeof vInboxState>;

export const INBOX_STATES = ['unsettled', 'settled'] as const;

export const MAX_INBOX_REPOSITORIES = 200;

export function inboxState(thread: { archivedAt?: number }): InboxState {
	return thread.archivedAt === undefined ? 'unsettled' : 'settled';
}

/** Reads roots that `migrations:backfillInbox` has not reached yet from `archivedAt`. */
export function storedInbox(root: { inbox?: Inbox; archivedAt?: number }): Inbox {
	if (root.inbox) return root.inbox;

	return root.archivedAt === undefined
		? { state: 'unsettled' }
		: { state: 'settled', settledAt: root.archivedAt };
}
