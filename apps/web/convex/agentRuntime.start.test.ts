import { describe, expect, it } from 'vitest';
import { patchRunExecution } from '@convex/lib/runExecution';
import { api } from '@convex/_generated/api';
import { createQueuedRun, initConvexTest, seedOwnedThread } from './test.setup';

describe('agentRuntime.start', () => {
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
		).rejects.toMatchObject({ data: { code: 'RUN_NO_LONGER_ACTIVE' } });
		await expect(
			asUser.mutation(api.agentRuntime.finalizeClaimFailure, {
				runId,
				claimId: 'claim-someone-else',
				lastError: 'claim expired',
				executionSecret
			})
		).resolves.toMatchObject({ accepted: false });
		await expect(
			asUser.mutation(api.agentRuntime.finalizeClaimFailure, {
				runId,
				claimId: 'claim-expired',
				lastError: 'claim expired',
				executionSecret
			})
		).resolves.toMatchObject({ accepted: true });
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', runId))?.status)).toBe('failed');
	});
});
