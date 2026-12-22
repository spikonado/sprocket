import { v, type Infer } from 'convex/values';

export const vInbox = v.union(
	v.object({ state: v.literal('unsettled') }),
	v.object({ state: v.literal('working') }),
	v.object({ state: v.literal('snoozed'), wakeAt: v.number() }),
	v.object({ state: v.literal('settled'), settledAt: v.number() })
);

export type Inbox = Infer<typeof vInbox>;

export type InboxState = Inbox['state'];

const states = vInbox.members.map((member) => member.fields.state);
export const vInboxState = v.union(...states);
export const INBOX_STATES = states.map((state) => state.value);

/** Whether a root is settled. Agents page threads by it, and released clients list by it. */
export const vSettlement = v.union(v.literal('unsettled'), v.literal('settled'));

export type Settlement = Infer<typeof vSettlement>;

export function settlementStates(settlement: Settlement): InboxState[] {
	if (settlement === 'settled') return ['settled'];

	return INBOX_STATES.filter((state) => state !== 'settled');
}

export const MAX_INBOX_REPOSITORIES = 200;

/** Reads roots that `migrations:backfillInbox` has not reached yet from `archivedAt`. */
export function storedInbox(root: { inbox?: Inbox; archivedAt?: number }): Inbox {
	if (root.inbox) return root.inbox;

	return root.archivedAt === undefined
		? { state: 'unsettled' }
		: { state: 'settled', settledAt: root.archivedAt };
}

/** Unsettled and Working sort by `lastMessageAt`, so bumping it puts arrivals at their section's top. */
export function inboxMove(root: { lastMessageAt: number }, inbox: Inbox) {
	const arrives = inbox.state === 'unsettled' || inbox.state === 'working';

	return {
		inbox,
		archivedAt: inbox.state === 'settled' ? inbox.settledAt : undefined,
		...(arrives && { lastMessageAt: Math.max(root.lastMessageAt, Date.now()) })
	};
}
