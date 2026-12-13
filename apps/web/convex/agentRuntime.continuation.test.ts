import { describe, expect, it } from 'vitest';
import { patchRunExecution } from '@convex/lib/runExecution';
import { api } from '@convex/_generated/api';
import { RUN_ABANDONED_BY_MACHINE } from '@convex/lib/agentErrors';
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
	it('creates a linked run without a visible prompt and is idempotent', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const parent = await createQueuedRun(t, asUser, threadId, 'sub-parent', 'parent-secret');
		await startRun(t, { runId: parent.runId, claimId: 'parent', executionSecret: 'parent-secret' });
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: parent.runId,
			status: 'failed',
			lastError: 'boom',
			executionSecret: 'parent-secret'
		});
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', threadId, { lastMessageAt: 0 });
		});

		const args = {
			threadId,
			submissionId: 'sub-continue',
			executionSecret: 'continue-secret',
			prompt: '',
			continuationOfRunId: parent.runId,
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'high' as const,
			fastMode: true
		};

		const created = await insertQueuedRun(t, asUser, args);
		expect(created).toMatchObject({ created: true, runId: expect.any(String) });
		expect(created.runId).not.toBe(parent.runId);

		const again = await insertQueuedRun(t, asUser, args);
		expect(again).toMatchObject({ created: false, runId: created.runId });

		const continuation = await t.run(async (ctx) => ctx.db.get('runs', created.runId));
		expect(continuation).toMatchObject({
			status: 'queued',
			continuationOfRunId: parent.runId,
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'high',
			serviceTier: 'fast',
			submissionId: 'sub-continue'
		});
		expect(continuation).not.toHaveProperty('fastMode');
		expect(
			(await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.lastMessageAt
		).toBeGreaterThan(0);

		const parts = await readTranscriptRange(asUser, threadId, 0, 2);
		expect(parts.parts.map((part) => [part.number, part.kind, part.runId])).toEqual([
			[0, 'prompt', parent.runId]
		]);

		const context = await asUser.query(api.agentRuntime.getContext, {
			knownProviders,
			runId: created.runId,
			executionSecret: 'continue-secret'
		});

		expect(context.prompt).toBe('');
		expect(context.run.continuationOfRunId).toBe(parent.runId);
	});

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

	it('rejects a second continuation while the first is still the latest run', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const parent = await createQueuedRun(t, asUser, threadId, 'sub-race-parent', 'race-parent');
		await startRun(t, { runId: parent.runId, claimId: 'parent', executionSecret: 'race-parent' });
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: parent.runId,
			status: 'cancelled',
			executionSecret: 'race-parent'
		});
		await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'sub-race-one',
			executionSecret: 'race-one',
			prompt: '',
			continuationOfRunId: parent.runId
		});
		await expect(
			insertQueuedRun(t, asUser, {
				threadId,
				submissionId: 'sub-race-two',
				executionSecret: 'race-two',
				prompt: '',
				continuationOfRunId: parent.runId
			})
		).rejects.toThrow(
			'Stop the current run or wait for it to finish before sending another message.'
		);
	});

	it('fails an abandoned claimed parent, then continues from it', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const abandoned = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-abandoned-continue',
			'abandoned-continue'
		);

		await startRun(t, {
			claimId: 'claim-abandoned-continue',
			runId: abandoned.runId,
			executionSecret: 'abandoned-continue'
		});
		await t.run(async (ctx) => {
			await patchRunExecution(ctx, abandoned.runId, { claimExpiresAt: Date.now() - 1 });
		});

		const continuation = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'sub-after-abandoned-continue',
			executionSecret: 'after-abandoned-continue',
			prompt: '',
			continuationOfRunId: abandoned.runId
		});

		expect(continuation.created).toBe(true);
		expect(continuation.runId).not.toBe(abandoned.runId);
		expect(await t.run(async (ctx) => ctx.db.get('runs', abandoned.runId))).toMatchObject({
			status: 'failed',
			lastError: RUN_ABANDONED_BY_MACHINE,
			failureKind: 'abandoned'
		});
		expect(await t.run(async (ctx) => ctx.db.get('runs', continuation.runId))).toMatchObject({
			continuationOfRunId: abandoned.runId,
			status: 'queued'
		});
	});

	it('reconciles a queued continuation after a failed start', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const parent = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-cleanup-parent',
			'cleanup-parent'
		);

		await startRun(t, {
			runId: parent.runId,
			claimId: 'parent',
			executionSecret: 'cleanup-parent'
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: parent.runId,
			status: 'failed',
			lastError: 'boom',
			executionSecret: 'cleanup-parent'
		});

		const args = {
			submissionId: 'sub-cleanup-continue',
			threadId,
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
			prompt: '',
			executionSecret: 'cleanup-continue',
			continuationOfRunId: parent.runId
		});

		await expect(
			t.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				executionSecret: 'cleanup-continue',
				lastError: 'startup timed out'
			})
		).resolves.toBe('finalized');
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', created.runId))?.status)).toBe(
			'failed'
		);
	});
});
