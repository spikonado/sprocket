import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import { changeThreadActivity, registerChildThread } from '@convex/lib/threadHierarchy';
import { FREE_CLOUD_RETENTION, retentionMs } from '@convex/lib/threadRetention';
import {
	finishDueScheduledFunctions,
	initConvexTest,
	insertUser,
	seedThreadRecord,
	type ConvexTestInstance
} from './test.setup';

const DAY_MS = 24 * 60 * 60 * 1_000;

const FREE_MS = retentionMs(FREE_CLOUD_RETENTION);

async function seedRoot(t: ConvexTestInstance, subject: string, lastMessageAt: number) {
	const threadId = await seedThreadRecord(t, subject, 'alpha');
	await t.run((ctx) => ctx.db.patch('threadRecords', threadId, { lastMessageAt }));

	return threadId;
}

async function sweepAt(t: ConvexTestInstance, now: number) {
	await vi.advanceTimersByTimeAsync(now - Date.now());
	await t.mutation(internal.retention.sweep, {});
	await finishDueScheduledFunctions(t);
}

async function remainingThreads(t: ConvexTestInstance) {
	return await t.run(async (ctx) =>
		(await ctx.db.query('threadRecords').collect()).map((thread) => thread._id)
	);
}

async function setRunStatus(
	t: ConvexTestInstance,
	threadId: Id<'threadRecords'>,
	status: 'running' | 'completed'
) {
	await t.run(async (ctx) => {
		const run = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (query) => query.eq('threadId', threadId))
			.unique();

		await changeThreadActivity(ctx, threadId, () => ctx.db.patch('runs', run!._id, { status }));
	});
}

describe('retention sweep', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('deletes free trees idle past the plan limit', async () => {
		const start = Date.now();
		const t = initConvexTest();
		const subject = 'user_alice';
		const old = start - FREE_MS - DAY_MS;

		await seedRoot(t, subject, old);
		const recent = await seedRoot(t, subject, start - 10 * DAY_MS);
		const working = await seedRoot(t, subject, old);
		await setRunStatus(t, working, 'running');

		const replied = await seedRoot(t, subject, old);
		await setRunStatus(t, replied, 'running');
		await setRunStatus(t, replied, 'completed');

		const parent = await seedRoot(t, subject, old);
		const subagent = await seedThreadRecord(t, subject, 'alpha');
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', subagent, { parentThreadId: parent });
			await registerChildThread(ctx, (await ctx.db.get('threadRecords', subagent))!);
		});
		await setRunStatus(t, subagent, 'running');
		await setRunStatus(t, subagent, 'completed');

		await sweepAt(t, start);
		expect(await remainingThreads(t)).toEqual([recent, working, replied, parent, subagent]);

		await sweepAt(t, start + FREE_MS + DAY_MS);
		expect(await remainingThreads(t)).toEqual([working]);
	});

	it('applies each user’s plan and setting', async () => {
		const start = Date.now();
		const t = initConvexTest();
		const paid = 'user_paid';
		const weekly = 'user_weekly';

		await t.run(async (ctx) => {
			await ctx.db.patch('users', await insertUser(ctx, paid), { grantedTier: 'pro' });
		});
		const kept = await seedRoot(t, paid, start - 10 * 365 * DAY_MS);
		const asWeekly = t.withIdentity({ subject: weekly });

		await expect(
			asWeekly.mutation(api.uiPreferences.setCloudThreadRetention, { retention: 'forever' })
		).rejects.toThrow('up to 3 months');
		await asWeekly.mutation(api.uiPreferences.setCloudThreadRetention, {
			retention: { count: 1, unit: 'week' }
		});
		await seedRoot(t, weekly, start - 8 * DAY_MS);

		await sweepAt(t, start);
		expect(await remainingThreads(t)).toEqual([kept]);

		await t.mutation(internal.retention.sweepUser, { userId: paid, cutoff: Date.now() });
		await finishDueScheduledFunctions(t);
		expect(await remainingThreads(t)).toEqual([kept]);
	});

	it('tells machines which missing threads expired and which were deleted', async () => {
		const start = Date.now();
		const t = initConvexTest();
		const subject = 'user_alice';
		const asUser = t.withIdentity({ subject });

		const expired = await seedRoot(t, subject, start - FREE_MS - DAY_MS);
		const deleted = await seedRoot(t, subject, start);
		const present = await seedRoot(t, subject, start);
		await asUser.mutation(api.threads.remove, { threadId: deleted });
		await sweepAt(t, start);

		const statuses = await asUser.query(api.threads.localCopyStatus, {
			threadIds: [expired, deleted, present]
		});

		expect(statuses.map(({ status }) => status)).toEqual(['expired', 'deleted', 'present']);
	});
});
