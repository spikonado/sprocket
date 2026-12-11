import { v, type Infer } from 'convex/values';

export const vInbox = v.union(
	v.object({ state: v.literal('unsettled') }),
	v.object({ state: v.literal('working') }),
	v.object({ state: v.literal('snoozed'), wakeAt: v.number() }),
	v.object({ state: v.literal('settled'), settledAt: v.number() })
);

export type Inbox = Infer<typeof vInbox>;

export type InboxState = Inbox['state'];

export const INBOX_STATES = [
	'unsettled',
	'working',
	'snoozed',
	'settled'
] as const satisfies InboxState[];

export const vInboxState = v.union(
	v.literal('unsettled'),
	v.literal('working'),
	v.literal('snoozed'),
	v.literal('settled')
);

/** Whether a root is settled. Agents page threads by it, and released clients list by it. */
export const vSettlement = v.union(v.literal('unsettled'), v.literal('settled'));

export type Settlement = Infer<typeof vSettlement>;

export function settlementStates(settlement: Settlement): InboxState[] {
	return settlement === 'settled' ? ['settled'] : ['unsettled', 'working', 'snoozed'];
}

export const MAX_INBOX_REPOSITORIES = 200;

/** Reads roots that `migrations:backfillInbox` has not reached yet from `archivedAt`. */
export function storedInbox(root: { inbox?: Inbox; archivedAt?: number }): Inbox {
	if (root.inbox) return root.inbox;

	return root.archivedAt === undefined
		? { state: 'unsettled' }
		: { state: 'settled', settledAt: root.archivedAt };
}
