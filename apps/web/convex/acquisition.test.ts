import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { posthog } from '@convex/lib/analytics';
import { initConvexTest, seedThreadRecord } from './test.setup';

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

async function signup() {
	const t = initConvexTest();
	const subject = 'alice';
	const alice = t.withIdentity({ subject, email: 'alice@example.com' });
	await alice.mutation(api.billing.ensureMySubscription, {});
	const capture = vi.spyOn(posthog, 'capture');
	const threadId = await seedThreadRecord(t, subject, 'repo');

	async function advance(minutes: number) {
		await vi.advanceTimersByTimeAsync(minutes * 60_000);
		await t.finishInProgressScheduledFunctions();
	}

	function append(status: Doc<'runs'>['status'], continuationOfRunId?: Id<'runs'>) {
		return t.run((ctx) =>
			ctx.db.insert('runs', {
				threadId,
				userId: subject,
				submissionId: crypto.randomUUID(),
				executionSecretHash: 'fixture',
				selectedModel: 'gpt-5.6-sol',
				completionProvider: 'spikonado',
				reasoningEffort: 'medium',
				status,
				continuationOfRunId,
				completedAt: status === 'running' ? undefined : Date.now(),
				lastError: status === 'failed' ? 'private detail' : undefined
			})
		);
	}

	return { t, capture, threadId, advance, append };
}

it('waits through active work and a quiet period before counting a follow-up', async () => {
	const { t, capture, advance, append } = await signup();
	await advance(5);
	const id = await append('running');
	await advance(60);
	expect(capture).not.toHaveBeenCalled();
	await t.run((ctx) => ctx.db.patch('runs', id, { status: 'completed', completedAt: Date.now() }));
	await advance(10);
	expect(capture).not.toHaveBeenCalled();
	await advance(15);
	expect(capture).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
		distinctId: 'alice',
		event: 'onboarding_assessed',
		properties: { outcome: 'engaged' }
	});
});

it('holds an unresolved failure even after engagement and cancellation', async () => {
	const { capture, advance, append } = await signup();
	await advance(5);
	await append('completed');
	await append('failed');
	await append('cancelled');
	await advance(55);
	expect(capture).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
		distinctId: 'alice',
		event: 'onboarding_assessed',
		properties: { outcome: 'blocked' }
	});
});

it('clears recovered failures without counting continuations or subagents as follow-ups', async () => {
	const { t, capture, threadId, advance, append } = await signup();
	await advance(5);
	const failed = await append('failed');
	await append('completed', failed);
	const child = await seedThreadRecord(t, 'alice', 'repo');
	await t.run((ctx) => ctx.db.patch('threadRecords', child, { parentThreadId: threadId }));
	await advance(55);
	expect(capture).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
		distinctId: 'alice',
		event: 'onboarding_assessed',
		properties: { outcome: 'unknown' }
	});
});

it('does not count two overlapping successful runs as a follow-up', async () => {
	const { t, capture, advance, threadId } = await signup();
	await advance(5);
	await seedThreadRecord(t, 'alice', 'another-repo');
	await advance(5);
	await t.run(async (ctx) => {
		const first = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
			.unique();

		await ctx.db.patch('runs', first!._id, { completedAt: Date.now() });
	});
	await advance(50);
	expect(capture).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
		distinctId: 'alice',
		event: 'onboarding_assessed',
		properties: { outcome: 'unknown' }
	});
});

it('stops deferring without assessing a still-running account', async () => {
	const { t, capture, append } = await signup();
	await append('running');
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(capture).not.toHaveBeenCalled();
});
