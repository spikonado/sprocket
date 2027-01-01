import { describe, expect, it } from 'vitest';
import { getRunWithExecution, patchRunExecution } from '@convex/lib/runExecution';
import { api } from '@convex/_generated/api';
import {
	createQueuedRun,
	initConvexTest,
	insertQueuedRun,
	readThread,
	seedOwnedThread
} from './test.setup';

describe('agentRuntime.insertGatewayRun', () => {
	it('updates the thread model and provider when the next run is submitted', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const initialThread = await readThread(asUser, threadId);
		expect(initialThread.selectedModel).toBe('gpt-5.6-sol');
		expect(initialThread.completionProvider).toBe('spikonado');

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'direct-openai',
			executionSecret: 'direct-openai-secret',
			prompt: 'Use OpenAI directly',
			selectedModel: 'openai-model',
			completionProvider: 'openai'
		});

		const [thread, run] = await t.run(async (ctx) =>
			Promise.all([
				ctx.db.get('threadRecords', created.threadId),
				ctx.db.get('runs', created.runId)
			])
		);

		expect(thread).toMatchObject({
			selectedModel: 'openai-model',
			completionProvider: 'openai'
		});
		expect(run).toMatchObject({
			selectedModel: 'openai-model',
			completionProvider: 'openai'
		});
	});

	it('lets the local executor continue without a browser identity using its run capability', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'executor-secret';

		const created = await insertQueuedRun(t, asUser, {
			submissionId: 'sub-capability',
			threadId,
			prompt: 'Keep going after the tab closes',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret
		});

		await expect(
			t.mutation(api.agentRuntime.start, {
				runId: created.runId,
				claimId: 'claim-wrong',
				executionSecret: 'wrong-secret'
			})
		).rejects.toThrow('Run not found.');

		await expect(
			t.mutation(api.agentRuntime.start, {
				runId: created.runId,
				claimId: 'claim-local',
				executionSecret
			})
		).resolves.toMatchObject({ claimed: true });
		expect(
			await t.run(async (ctx) => (await ctx.db.get('runs', created.runId))?.executionSecretHash)
		).not.toBe(executionSecret);

		const expiredAt = await t.run(async (ctx) => {
			const claimExpiresAt = Date.now() - 1;
			await patchRunExecution(ctx, created.runId, { claimExpiresAt });

			return claimExpiresAt;
		});

		await expect(
			t.mutation(api.agentRuntime.renewClaim, {
				runId: created.runId,
				claimId: 'claim-local',
				executionSecret
			})
		).resolves.toMatchObject({ renewed: false });
		expect(
			await t.run(async (ctx) => (await getRunWithExecution(ctx.db, created.runId))?.claimExpiresAt)
		).toBe(expiredAt);
	});

	it('reconciles a queued run by capability after browser authentication is gone', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'cleanup-secret';

		const args = {
			submissionId: 'sub-capability-cleanup',
			threadId,
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
			prompt: 'Reconcile me',
			executionSecret
		});

		await expect(
			t.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				executionSecret,
				lastError: 'startup timed out'
			})
		).resolves.toBe('finalized');
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', created.runId))?.status)).toBe(
			'failed'
		);
	});

	it('reports pending while the submission has no run yet', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		await expect(
			asUser.mutation(api.agentRuntime.finalizeFailedStart, {
				submissionId: 'sub-not-created-yet',
				threadId,
				selectedModel: 'gpt-5.6-sol',
				completionProvider: 'spikonado',
				reasoningEffort: 'medium',
				fastMode: false,
				executionSecret: 'some-secret',
				lastError: 'startup timed out'
			})
		).resolves.toBe('pending');
	});

	it('tells the losing launch of a racing submission to stand down', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const args = {
			submissionId: 'sub-raced',
			threadId,
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const prompt = 'Two launches, one submission';

		const created = await insertQueuedRun(t, asUser, {
			...args,
			prompt,
			executionSecret: 'loser-secret'
		});

		await expect(
			insertQueuedRun(t, asUser, { ...args, prompt, executionSecret: 'winner-secret' })
		).rejects.toMatchObject({ data: { code: 'SUBMISSION_OWNED_BY_ANOTHER_EXECUTOR' } });

		await expect(
			asUser.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				executionSecret: 'winner-secret',
				lastError: 'lost the launch race'
			})
		).resolves.toBe('standDown');
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', created.runId))?.status)).toBe(
			'queued'
		);
	});

	it('leaves a claimed run to its executor', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'claimed-secret';

		const args = {
			submissionId: 'sub-claimed',
			threadId,
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
			prompt: 'Already running',
			executionSecret
		});

		await t.mutation(api.agentRuntime.start, {
			runId: created.runId,
			claimId: 'claim-claimed',
			executionSecret
		});

		await expect(
			asUser.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				executionSecret,
				lastError: 'late cleanup'
			})
		).resolves.toBe('standDown');
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', created.runId))?.status)).toBe(
			'running'
		);
	});

	it('keeps the submission conflict message readable for the losing launch', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const created = await createQueuedRun(t, asUser, threadId, 'sub-owned', 'owner-secret');
		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-owner',
			runId: created.runId,
			executionSecret: 'owner-secret'
		});

		await expect(
			insertQueuedRun(t, asUser, {
				submissionId: 'sub-owned',
				threadId,
				prompt: 'Do the thing',
				fileIds: [],
				selectedModel: 'gpt-5.6-sol',
				reasoningEffort: 'medium',
				fastMode: false,
				executionSecret: 'intruder-secret'
			})
		).rejects.toMatchObject({ data: { code: 'SUBMISSION_OWNED_BY_ANOTHER_EXECUTOR' } });
	});

	it('marks an abandoned claimed run as failed when a new submission arrives', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'abandoned-secret';
		const abandoned = await createQueuedRun(t, asUser, threadId, 'sub-abandoned', executionSecret);
		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-abandoned',
			runId: abandoned.runId,
			executionSecret
		});
		await t.run(async (ctx) => {
			await patchRunExecution(ctx, abandoned.runId, { claimExpiresAt: Date.now() - 1 });
		});

		const next = await insertQueuedRun(t, asUser, {
			submissionId: 'sub-after-abandoned',
			threadId,
			prompt: 'Second',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'after-abandoned-secret'
		});

		expect(next.created).toBe(true);
		expect(next.runId).not.toBe(abandoned.runId);

		const abandonedRun = await t.run(async (ctx) => ctx.db.get('runs', abandoned.runId));
		expect(abandonedRun).toMatchObject({
			status: 'failed',
			lastError: 'The machine stopped responding before this run finished.'
		});
	});

	it('rejects a new submission while the latest run holds an active claim', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'active-claim-secret';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'sub-active-claim',
			executionSecret
		);

		await asUser.mutation(api.agentRuntime.start, {
			claimId: 'claim-active',
			runId,
			executionSecret
		});

		await expect(
			insertQueuedRun(t, asUser, {
				submissionId: 'sub-during-active-claim',
				threadId,
				prompt: 'Second',
				fileIds: [],
				selectedModel: 'gpt-5.6-sol',
				reasoningEffort: 'medium',
				fastMode: false,
				executionSecret: 'during-active-claim-secret'
			})
		).rejects.toThrow(
			'Stop the current run or wait for it to finish before sending another message.'
		);
	});

	it('unsettles a settled thread when a new prompt is sent', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		await asUser.mutation(api.threads.settle, { threadId });
		expect((await t.run((ctx) => ctx.db.get('threadRecords', threadId)))?.archivedAt).toBeTypeOf(
			'number'
		);

		await insertQueuedRun(t, asUser, {
			submissionId: 'sub-unsettle',
			threadId,
			prompt: 'Keep going',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'unsettle-secret'
		});

		const thread = await t.run((ctx) => ctx.db.get('threadRecords', threadId));
		expect(thread?.archivedAt).toBeUndefined();
		expect(thread?.status).toBe('queued');
	});
});
