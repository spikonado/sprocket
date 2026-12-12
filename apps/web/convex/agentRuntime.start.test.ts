import { describe, expect, it } from 'vitest';
import agentErrorMessages from '@convex/lib/agentErrorCodes.json';
import { getRunWithExecution, patchRunExecution } from '@convex/lib/runExecution';
import { RUN_CLAIM_LEASE_DURATION_MS } from '@convex/lib/runLease';
import { api } from '@convex/_generated/api';
import { createQueuedRun, initConvexTest, seedOwnedThread } from './test.setup';

describe('agentRuntime.start', () => {
	it('mirrors status changes onto the thread record', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-revision-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'sub-revision', executionSecret);

		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-revision',
			runId,
			executionSecret
		});
		expect(await t.run(async (ctx) => (await ctx.db.get('threadRecords', threadId))?.status)).toBe(
			'running'
		);

		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-revision',
			runId,
			executionSecret
		});
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			expectedStatus: 'running',
			expectedClaimId: 'claim-revision',
			text: 'done',
			status: 'completed',
			executionSecret
		});
		expect(await t.run(async (ctx) => (await ctx.db.get('threadRecords', threadId))?.status)).toBe(
			'completed'
		);
	});

	it('claims a queued run and renews the same claim', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-claim-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'sub-claim', executionSecret);

		const expectLeaseSince = async (requestedAt: number) => {
			const run = await t.run(async (ctx) => getRunWithExecution(ctx.db, runId));

			expect(run?.claimExpiresAt).toBeGreaterThanOrEqual(requestedAt + RUN_CLAIM_LEASE_DURATION_MS);
			expect(run?.claimExpiresAt).toBeLessThanOrEqual(Date.now() + RUN_CLAIM_LEASE_DURATION_MS);

			return run;
		};

		const claimRequestedAt = Date.now();

		const claimed = await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-a',
			runId,
			executionSecret
		});

		expect(claimed).toEqual({ claimed: true, leaseDurationMs: RUN_CLAIM_LEASE_DURATION_MS });
		expect(await expectLeaseSince(claimRequestedAt)).toMatchObject({
			status: 'running',
			claimId: 'claim-a'
		});

		const renewRequestedAt = Date.now();

		const renewed = await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-a',
			runId,
			executionSecret
		});

		expect(renewed).toEqual({ claimed: true, leaseDurationMs: RUN_CLAIM_LEASE_DURATION_MS });
		expect((await expectLeaseSince(renewRequestedAt))?.completionAttemptSeq).toBe(0);
	});

	it('does not let an older run finalization overwrite the latest run status', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const older = await createQueuedRun(t, asUser, threadId, 'sub-older', 'older-secret');
		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'older-claim',
			runId: older.runId,
			executionSecret: 'older-secret'
		});

		const newerRunId = await t.run(async (ctx) => {
			const runId = await ctx.db.insert('runs', {
				threadId,
				userId: 'user_alice',
				submissionId: 'sub-newer',
				status: 'queued',
				executionSecretHash: 'newer-fixture',
				selectedModel: 'gpt-5.6-sol',
				reasoningEffort: 'medium',
				completionProvider: 'spikonado',
				fastMode: false
			});

			await ctx.db.insert('runExecutionStates', { runId, completionAttemptSeq: 0 });
			await ctx.db.patch('threadRecords', threadId, { status: 'queued' });

			return runId;
		});

		expect(
			await t.run(async (ctx) =>
				ctx.db
					.query('runs')
					.withIndex('by_threadId', (query) => query.eq('threadId', threadId))
					.order('desc')
					.first()
			)
		).toMatchObject({ _id: newerRunId, status: 'queued' });

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: older.runId,
			expectedStatus: 'running',
			expectedClaimId: 'older-claim',
			text: 'older finished',
			status: 'completed',
			executionSecret: 'older-secret'
		});

		expect(await t.run(async (ctx) => (await ctx.db.get('threadRecords', threadId))?.status)).toBe(
			'queued'
		);
	});

	it('refuses a different claim while the lease is active', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-busy-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'sub-busy', executionSecret);

		await asUser.mutation(api.agentRuntime.start, { claimId: 'claim-a', runId, executionSecret });
		await expect(
			asUser.mutation(api.agentRuntime.start, { claimId: 'claim-b', runId, executionSecret })
		).resolves.toMatchObject({ claimed: false });
	});

	it('does not start a queued run after cancellation is requested', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-cancelled-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'sub-cancelled', executionSecret);

		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });

		await expect(
			asUser.mutation(api.agentRuntime.start, {
				claimId: 'claim-cancelled',
				runId,
				executionSecret
			})
		).resolves.toMatchObject({ claimed: false });
		expect(await t.run(async (ctx) => ctx.db.get('runs', runId))).toMatchObject({
			status: 'queued',
			cancellationRequestedAt: expect.any(Number)
		});
	});

	it('rejects completion writes after a claim expires but lets the owner terminalize the run', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-expired-writes-secret';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-expired-writes',
			executionSecret
		);

		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-expired',
			runId,
			executionSecret
		});
		await t.run(async (ctx) => {
			await patchRunExecution(ctx, runId, { claimExpiresAt: Date.now() - 1 });
		});

		await expect(
			asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
				runId,
				claimId: 'claim-expired',
				attemptSeq: 1,
				executionSecret
			})
		).rejects.toMatchObject({ data: agentErrorMessages.RUN_NO_LONGER_ACTIVE });
		await expect(
			asUser.mutation(api.agentRuntime.finalizeClaimFailure, {
				runId,
				claimId: 'claim-someone-else',
				text: 'stale failure',
				lastError: 'claim expired',
				executionSecret
			})
		).resolves.toMatchObject({ accepted: false });
		await expect(
			asUser.mutation(api.agentRuntime.finalizeClaimFailure, {
				runId,
				claimId: 'claim-expired',
				text: 'stale failure',
				lastError: 'claim expired',
				executionSecret
			})
		).resolves.toMatchObject({ accepted: true });
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', runId))?.status)).toBe('failed');
	});

	it('never transfers an expired claim to another executor', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-takeover-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'sub-takeover', executionSecret);

		await asUser.mutation(api.agentRuntime.start, { claimId: 'claim-a', runId, executionSecret });

		await t.run(async (ctx) => {
			await patchRunExecution(ctx, runId, {
				completionAttemptSeq: 4,
				claimExpiresAt: Date.now() - 1
			});
		});

		await expect(
			asUser.mutation(api.agentRuntime.start, {
				claimId: 'claim-b',
				runId,
				executionSecret
			})
		).resolves.toMatchObject({ claimed: false });
		expect(await t.run(async (ctx) => getRunWithExecution(ctx.db, runId))).toMatchObject({
			claimId: 'claim-a',
			completionAttemptSeq: 4
		});
	});

	it('does not revive the same claim after its lease lapses', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'start-reclaim-secret';
		const { runId } = await createQueuedRun(t, asUser, threadId, 'sub-reclaim', executionSecret);
		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-a',
			runId,
			executionSecret
		});
		await t.run(async (ctx) => {
			await patchRunExecution(ctx, runId, {
				completionAttemptSeq: 2,
				claimExpiresAt: Date.now() - 1
			});
		});

		await expect(
			asUser.mutation(api.agentRuntime.start, {
				claimId: 'claim-a',
				runId,
				executionSecret
			})
		).resolves.toMatchObject({ claimed: false });

		const run = await t.run(async (ctx) => getRunWithExecution(ctx.db, runId));
		expect(run).toMatchObject({
			claimId: 'claim-a',
			completionAttemptSeq: 2
		});
	});
});
