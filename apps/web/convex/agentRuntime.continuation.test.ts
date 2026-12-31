import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import { ONLY_LATEST_RUN_CAN_CONTINUE, RUN_CANNOT_CONTINUE } from '@convex/lib/runResume';
import {
	createQueuedRun,
	initConvexTest,
	insertQueuedRun,
	knownProviders,
	readTranscriptRange,
	seedOwnedThread,
	startRun
} from './test.setup';

describe('new-run continuation', { timeout: 30_000 }, () => {
	it('creates a linked continuation with a visible prompt from a completed run', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const parent = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-answered-parent',
			'parent-secret'
		);

		await startRun(t, { runId: parent.runId, claimId: 'parent', executionSecret: 'parent-secret' });

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: parent.runId,
			status: 'completed',
			executionSecret: 'parent-secret'
		});
		await expect(
			insertQueuedRun(t, asUser, {
				threadId,
				submissionId: 'sub-empty-completed-continuation',
				executionSecret: 'empty-completed-continuation-secret',
				prompt: '',
				continuationOfRunId: parent.runId
			})
		).rejects.toThrow(RUN_CANNOT_CONTINUE);

		const args = {
			threadId,
			submissionId: 'sub-answered-continuation',
			executionSecret: 'answered-continuation-secret',
			prompt: 'Ship it: include the release notes',
			continuationOfRunId: parent.runId
		};

		const created = await insertQueuedRun(t, asUser, args);
		expect(created.created).toBe(true);
		expect(await t.run(async (ctx) => ctx.db.get('runs', created.runId))).toMatchObject({
			continuationOfRunId: parent.runId,
			pendingPrompt: { text: args.prompt }
		});
		expect(
			await asUser.query(api.agentRuntime.getContext, {
				knownProviders,
				runId: created.runId,
				executionSecret: args.executionSecret
			})
		).toMatchObject({ pendingPrompt: { text: args.prompt } });

		await expect(insertQueuedRun(t, asUser, args)).resolves.toMatchObject({
			created: false,
			runId: created.runId
		});

		await startRun(t, {
			runId: created.runId,
			claimId: 'continuation',
			executionSecret: args.executionSecret
		});
		const parts = await readTranscriptRange(asUser, threadId, 0, 2);
		expect(parts.parts.map((part) => [part.runId, part.prompt?.text])).toEqual([
			[parent.runId, 'Do the thing'],
			[created.runId, args.prompt]
		]);
	});

	it('rejects active and non-latest parents', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const active = await createQueuedRun(t, asUser, threadId, 'sub-active', 'active-secret');
		await expect(
			insertQueuedRun(t, asUser, {
				threadId,
				submissionId: 'sub-continue-active',
				executionSecret: 'continue-active-secret',
				prompt: '',
				continuationOfRunId: active.runId
			})
		).rejects.toThrow(
			'Stop the current run or wait for it to finish before sending another message.'
		);

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: active.runId,
			status: 'completed',
			executionSecret: 'active-secret'
		});

		const failed = await createQueuedRun(t, asUser, threadId, 'sub-failed', 'failed-secret');
		await startRun(t, { runId: failed.runId, claimId: 'failed', executionSecret: 'failed-secret' });
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: failed.runId,
			status: 'failed',
			lastError: 'boom',
			executionSecret: 'failed-secret'
		});

		const first = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'sub-continue-first',
			executionSecret: 'continue-first-secret',
			prompt: '',
			continuationOfRunId: failed.runId
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: first.runId,
			status: 'cancelled',
			executionSecret: 'continue-first-secret'
		});
		await expect(
			insertQueuedRun(t, asUser, {
				threadId,
				submissionId: 'sub-continue-stale',
				executionSecret: 'continue-stale-secret',
				prompt: '',
				continuationOfRunId: failed.runId
			})
		).rejects.toThrow(ONLY_LATEST_RUN_CAN_CONTINUE);
	});
});
