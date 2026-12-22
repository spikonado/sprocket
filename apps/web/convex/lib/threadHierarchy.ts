import type { Doc, Id } from '@convex/_generated/dataModel';
import type { DatabaseReader, MutationCtx, QueryCtx } from '@convex/_generated/server';
import { paginationOptsValidator } from 'convex/server';
import type { Infer } from 'convex/values';
import { isRunFinalStatus } from '@convex/lib/validators';
import { headActionablePendingQuestion } from '@convex/lib/agentQuestions';
import { storedInbox, type Inbox } from '@convex/lib/inboxState';

async function latestRunActive(db: DatabaseReader, threadId: Id<'threadRecords'>) {
	const latest = await db
		.query('runs')
		.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
		.order('desc')
		.first();

	return latest !== null && !isRunFinalStatus(latest.status);
}

/** Only the run that started a checkout can finish it after approval. */
async function purchaseAwaitingApproval(db: DatabaseReader, threadId: Id<'threadRecords'>) {
	const latest = await db
		.query('runs')
		.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
		.order('desc')
		.first();

	if (!latest || isRunFinalStatus(latest.status) || latest.cancellationRequestedAt !== undefined) {
		return false;
	}

	const purchases = db
		.query('purchases')
		.withIndex('by_threadId_status', (q) =>
			q.eq('threadId', threadId).eq('status', 'awaiting_approval')
		);

	for await (const purchase of purchases) {
		if (purchase.runId === latest._id && purchase.approvalUrl !== undefined) return true;
	}

	return false;
}

/** Questions, integration requests, tool approvals, and purchase approvals. */
export async function waitingForInput(db: DatabaseReader, threadId: Id<'threadRecords'>) {
	return (
		(await headActionablePendingQuestion(db, threadId)) !== null ||
		(await purchaseAwaitingApproval(db, threadId))
	);
}

async function ownActivity(db: DatabaseReader, threadId: Id<'threadRecords'>) {
	const waiting = await waitingForInput(db, threadId);

	return { waiting, active: waiting || (await latestRunActive(db, threadId)) };
}

/** Returns null when an ancestor is missing, as it is while a deleted tree is cleaned up. */
async function findAncestorThreads(
	db: DatabaseReader,
	thread: Doc<'threadRecords'>
): Promise<Doc<'threadRecords'>[] | null> {
	const seen = new Set<string>([thread._id]);
	const ancestors: Doc<'threadRecords'>[] = [];
	let current = thread;

	while (current.parentThreadId !== undefined) {
		const parent = await db.get('threadRecords', current.parentThreadId);

		if (!parent || parent.userId !== thread.userId || seen.has(parent._id)) return null;

		seen.add(parent._id);
		ancestors.push(parent);
		current = parent;
	}

	return ancestors;
}

async function ancestorThreads(
	db: DatabaseReader,
	thread: Doc<'threadRecords'>
): Promise<Doc<'threadRecords'>[]> {
	const ancestors = await findAncestorThreads(db, thread);

	if (!ancestors) throw new Error('Thread not found.');

	return ancestors;
}

export async function findThreadRoot(
	db: DatabaseReader,
	thread: Doc<'threadRecords'>
): Promise<Doc<'threadRecords'> | null> {
	const ancestors = await findAncestorThreads(db, thread);

	return ancestors && (ancestors.at(-1) ?? thread);
}

export async function threadRoot(
	db: DatabaseReader,
	thread: Doc<'threadRecords'>
): Promise<Doc<'threadRecords'>> {
	return (await ancestorThreads(db, thread)).at(-1) ?? thread;
}

export async function treeSettled(db: DatabaseReader, thread: Doc<'threadRecords'>) {
	return storedInbox(await threadRoot(db, thread)).state === 'settled';
}

export async function threadAncestryIds(
	db: DatabaseReader,
	thread: Doc<'threadRecords'>
): Promise<Id<'threadRecords'>[]> {
	return (await ancestorThreads(db, thread)).reverse().map((parent) => parent._id);
}

export async function assertDescendantThreadAccess(
	db: DatabaseReader,
	callerRun: Pick<Doc<'runs'>, 'threadId' | 'userId'>,
	targetThreadId: Id<'threadRecords'>
): Promise<Doc<'threadRecords'>> {
	const target = await db.get('threadRecords', targetThreadId);

	if (!target || target.userId !== callerRun.userId || target._id === callerRun.threadId) {
		throw new Error('Thread not found.');
	}

	const ancestors = await ancestorThreads(db, target);

	if (!ancestors.some((parent) => parent._id === callerRun.threadId)) {
		throw new Error('Thread not found.');
	}

	return target;
}

export async function hierarchyState(db: DatabaseReader, threadId: Id<'threadRecords'>) {
	return await db
		.query('threadHierarchyStates')
		.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
		.unique();
}

async function ensureHierarchyState(ctx: MutationCtx, threadId: Id<'threadRecords'>) {
	const existing = await hierarchyState(ctx.db, threadId);

	if (existing) return existing;

	const initial: Omit<Doc<'threadHierarchyStates'>, '_id' | '_creationTime'> = {
		threadId,
		descendantCount: 0,
		activeDescendantCount: 0,
		workingDescendantCount: 0,
		waitingDescendantCount: 0
	};

	const state = { ...initial, _id: await ctx.db.insert('threadHierarchyStates', initial) };
	const thread = await ctx.db.get('threadRecords', threadId);

	if (!thread) throw new Error('Thread not found.');

	await addOwnActivityToAncestors(ctx, thread);

	return state;
}

async function addOwnActivityToAncestors(ctx: MutationCtx, thread: Doc<'threadRecords'>) {
	const own = await ownActivity(ctx.db, thread._id);

	await applyAncestorCountChanges(ctx, thread, {
		total: 0,
		active: Number(own.active),
		working: Number(thread.status === 'running'),
		waiting: Number(own.waiting),
		runQueued: thread.status === 'queued'
	});
}

type CountChanges = {
	total: number;
	active: number;
	working: number;
	waiting: number;
	runQueued?: boolean;
};

async function applyAncestorCountChanges(
	ctx: MutationCtx,
	thread: Doc<'threadRecords'>,
	changes: CountChanges
): Promise<void> {
	const ancestors = await findAncestorThreads(ctx.db, thread);

	if (
		changes.total !== 0 ||
		changes.active !== 0 ||
		changes.working !== 0 ||
		changes.waiting !== 0
	) {
		if (!ancestors) throw new Error('Thread not found.');

		await applyCountChanges(ctx, ancestors, changes);
	}

	if (ancestors) await syncRootInbox(ctx, (ancestors.at(-1) ?? thread)._id, changes);
}

async function applyCountChanges(
	ctx: MutationCtx,
	ancestors: Doc<'threadRecords'>[],
	changes: CountChanges
) {
	for (const ancestor of ancestors) {
		const state = await ensureHierarchyState(ctx, ancestor._id);
		const descendantCount = state.descendantCount + changes.total;
		const activeDescendantCount = state.activeDescendantCount + changes.active;
		const workingCount = state.workingDescendantCount + changes.working;
		const waitingDescendantCount = state.waitingDescendantCount + changes.waiting;

		if (
			descendantCount < 0 ||
			activeDescendantCount < 0 ||
			workingCount < 0 ||
			waitingDescendantCount < 0
		) {
			throw new Error('Invalid thread activity aggregate.');
		}

		const counts: Partial<Doc<'threadHierarchyStates'>> = {
			descendantCount,
			activeDescendantCount,
			workingDescendantCount: workingCount,
			waitingDescendantCount
		};

		if (changes.active !== 0) counts.lastActivityAt = Date.now();
		await ctx.db.patch('threadHierarchyStates', state._id, counts);
	}
}

export async function currentRootInbox(
	db: DatabaseReader,
	root: Doc<'threadRecords'>,
	changes?: CountChanges
): Promise<Inbox> {
	const hierarchy = await hierarchyState(db, root._id);

	const working =
		root.status === 'running' ||
		root.status === 'queued' ||
		(hierarchy?.workingDescendantCount ?? 0) > 0;

	const waiting = async () =>
		(hierarchy?.waitingDescendantCount ?? 0) > 0 || (await waitingForInput(db, root._id));

	if (working && !(await waiting())) return { state: 'working' };

	const stored = storedInbox(root);

	if (
		stored.state === 'working' ||
		(stored.state === 'settled' && changes && changes.active > 0) ||
		(stored.state === 'snoozed' && changes?.runQueued)
	) {
		return { state: 'unsettled' };
	}

	return stored;
}

/** Unsettled and Working sort by `lastMessageAt`, so bumping it puts arrivals at their section's top. */
async function moveInbox(ctx: MutationCtx, root: Doc<'threadRecords'>, inbox: Inbox) {
	const arrives = inbox.state === 'unsettled' || inbox.state === 'working';

	await ctx.db.patch('threadRecords', root._id, {
		inbox,
		archivedAt: inbox.state === 'settled' ? inbox.settledAt : undefined,
		...(arrives && { lastMessageAt: Math.max(root.lastMessageAt, Date.now()) })
	});
}

async function syncRootInbox(ctx: MutationCtx, rootId: Id<'threadRecords'>, changes: CountChanges) {
	const root = await ctx.db.get('threadRecords', rootId);

	if (!root) return;

	const inbox = await currentRootInbox(ctx.db, root, changes);

	if (root.inbox?.state !== inbox.state) await moveInbox(ctx, root, inbox);
}

export async function registerChildThread(ctx: MutationCtx, thread: Doc<'threadRecords'>) {
	await ensureHierarchyState(ctx, thread._id);
	await applyAncestorCountChanges(ctx, thread, {
		total: 1,
		active: 0,
		working: 0,
		waiting: 0
	});
}

const threadsChangingActivity = new WeakMap<MutationCtx['db'], Set<Id<'threadRecords'>>>();

/**
 * Wrap every write to `threadRecords.status`, `runs.status`,
 * `runs.cancellationRequestedAt`, `agentQuestions.status`, or a purchase's `status`
 * and `approvalUrl` so ancestor counters follow it.
 */
export async function changeThreadActivity<T>(
	ctx: MutationCtx,
	threadId: Id<'threadRecords'>,
	change: () => Promise<T>
): Promise<T> {
	let changing = threadsChangingActivity.get(ctx.db);

	if (!changing) {
		changing = new Set();
		threadsChangingActivity.set(ctx.db, changing);
	}

	if (changing.has(threadId)) throw new Error('Thread activity changes must not nest.');
	changing.add(threadId);

	try {
		return await countActivityChange(ctx, threadId, change);
	} finally {
		changing.delete(threadId);
	}
}

async function countActivityChange<T>(
	ctx: MutationCtx,
	threadId: Id<'threadRecords'>,
	change: () => Promise<T>
): Promise<T> {
	const before = await ctx.db.get('threadRecords', threadId);

	if (!before) return await change();

	const was = await ownActivity(ctx.db, threadId);
	const ownState = await ensureHierarchyState(ctx, threadId);

	const result = await change();
	const after = await ctx.db.get('threadRecords', threadId);

	if (after) {
		const now = await ownActivity(ctx.db, threadId);
		const active = Number(now.active) - Number(was.active);

		if (active !== 0) {
			await ctx.db.patch('threadHierarchyStates', ownState._id, { lastActivityAt: Date.now() });
		}

		await applyAncestorCountChanges(ctx, after, {
			total: 0,
			active,
			working: Number(after.status === 'running') - Number(before.status === 'running'),
			waiting: Number(now.waiting) - Number(was.waiting),
			runQueued: after.status === 'queued' && before.status !== 'queued'
		});
	}

	return result;
}

export async function subtreeSummary(db: DatabaseReader, thread: Doc<'threadRecords'>) {
	const state = await hierarchyState(db, thread._id);
	const descendantsActive = (state?.activeDescendantCount ?? 0) > 0;
	const ownWaitingForInput = await waitingForInput(db, thread._id);

	return {
		descendantCount: state?.descendantCount ?? 0,
		workingDescendantCount: state?.workingDescendantCount ?? 0,
		anyActive: descendantsActive || ownWaitingForInput || (await latestRunActive(db, thread._id)),
		descendantsActive,
		waitingForInput: ownWaitingForInput
	};
}

export async function settleRoot(ctx: MutationCtx, root: Doc<'threadRecords'>): Promise<boolean> {
	if (root.parentThreadId !== undefined) throw new Error('Only root threads can be settled.');

	if (storedInbox(root).state === 'settled') return true;

	if ((await subtreeSummary(ctx.db, root)).anyActive) return false;

	await moveInbox(ctx, root, { state: 'settled', settledAt: Date.now() });

	return true;
}

export async function unsettleRoot(ctx: MutationCtx, thread: Doc<'threadRecords'>) {
	const root = await threadRoot(ctx.db, thread);

	if (storedInbox(root).state === 'settled') await moveInbox(ctx, root, { state: 'unsettled' });
}

/** Working roots can't be snoozed, since any run wakes them anyway. */
export async function snoozeRoot(
	ctx: MutationCtx,
	root: Doc<'threadRecords'>,
	wakeAt: number
): Promise<boolean> {
	if (root.parentThreadId !== undefined) throw new Error('Only root threads can be snoozed.');

	const { state } = await currentRootInbox(ctx.db, root);

	if (state !== 'unsettled' && state !== 'snoozed') return false;

	await moveInbox(ctx, root, { state: 'snoozed', wakeAt });

	return true;
}

export async function wakeRoot(ctx: MutationCtx, root: Doc<'threadRecords'>) {
	if (storedInbox(root).state === 'snoozed') await moveInbox(ctx, root, { state: 'unsettled' });
}

export async function listDirectChildrenPage(
	ctx: QueryCtx | MutationCtx,
	userId: string,
	parentThreadId: Id<'threadRecords'>,
	paginationOpts: Infer<typeof paginationOptsValidator>
) {
	return await ctx.db
		.query('threadRecords')
		.withIndex('by_userId_and_parentThreadId_and_lastMessageAt', (q) =>
			q.eq('userId', userId).eq('parentThreadId', parentThreadId)
		)
		.order('desc')
		.paginate(paginationOpts);
}
