import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import agentErrorMessages from '@convex/lib/agentErrorCodes.json';
import {
	getRunExecutionState,
	getRunWithExecution,
	patchRunExecution
} from '@convex/lib/runExecution';
import { api, internal } from '@convex/_generated/api';
import {
	createQueuedRun,
	initConvexTest,
	insertDraftFile,
	insertQueuedRun,
	readThread,
	seedOwnedThread
} from './test.setup';

describe('agentRuntime.insertGatewayRun', () => {
	it('atomically creates a new thread with its first queued run', async () => {
		const t = initConvexTest();
		const userId = 'user_alice';

		const created = await t.mutation(internal.agentRuntime.insertGatewayRun, {
			userId,
			submissionId: 'new-thread-submission',
			repositoryKey: 'alpha',
			prompt: 'Build it',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			completionProvider: 'spikonado',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'new-thread-secret'
		});

		const [thread, run] = await t.run(async (ctx) =>
			Promise.all([
				ctx.db.get('threadRecords', created.threadId),
				ctx.db.get('runs', created.runId)
			])
		);

		expect(thread).toMatchObject({
			userId,
			repositoryKey: 'alpha',
			status: 'queued',
			completionProvider: 'spikonado',
			serviceTier: 'standard'
		});
		expect(run).toMatchObject({
			threadId: created.threadId,
			status: 'queued',
			completionProvider: 'spikonado',
			serviceTier: 'standard'
		});
		expect(thread).not.toHaveProperty('fastMode');
		expect(run).not.toHaveProperty('fastMode');
	});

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

	it('rejects an empty prompt with no images', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		await expect(
			insertQueuedRun(t, asUser, {
				submissionId: 'sub-empty',
				threadId,
				prompt: '   ',
				fileIds: [],
				selectedModel: 'openai-model',
				completionProvider: 'openai',
				reasoningEffort: 'medium',
				fastMode: false,
				executionSecret: 'empty-prompt-secret'
			})
		).rejects.toThrow('Message cannot be empty.');
		const unchangedThread = await readThread(asUser, threadId);
		expect(unchangedThread.selectedModel).toBe('gpt-5.6-sol');
		expect(unchangedThread.completionProvider).toBe('spikonado');
	});

	it('creates a queued run and is idempotent for the same submission', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t);

		const fileId = await t.run((ctx) => insertDraftFile(ctx, subject));

		const args = {
			submissionId: 'sub-1',
			threadId,
			prompt: 'Hello',
			fileIds: [fileId],
			selectedModel: 'gpt-5.6-sol' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false,
			executionSecret: 'idempotent-secret'
		};

		const created = await insertQueuedRun(t, asUser, args);
		expect(created).toMatchObject({
			created: true
		});

		const again = await insertQueuedRun(t, asUser, args);
		expect(again).toEqual({
			created: false,
			runId: created.runId,
			threadId: created.threadId,
			userId: created.userId,
			promptPart: created.promptPart
		});
		expect(created.promptPart).toMatchObject({
			number: 0,
			sourceKey: `prompt:${created.runId}`,
			kind: 'prompt',
			runId: created.runId,
			prompt: {
				text: 'Hello',
				imageUploads: [
					{
						name: 'robot.png',
						mediaType: 'image/png',
						size: 5,
						fileId,
						storageId: fileId
					}
				]
			}
		});

		const run = await t.run(async (ctx) => ctx.db.get('runs', created.runId));
		expect(run).toMatchObject({
			status: 'queued',
			submissionId: 'sub-1'
		});
		expect(await t.run(async (ctx) => ctx.db.get('files', fileId))).toMatchObject({ threadId });
	});

	it('rejects a file already sent in another thread', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t);
		const other = await seedOwnedThread(t, subject);

		const fileId = await t.run(async (ctx) => {
			const fileId = await insertDraftFile(ctx, subject);
			await ctx.db.patch('files', fileId, { threadId: other.threadId });

			return fileId;
		});

		await expect(
			insertQueuedRun(t, asUser, {
				submissionId: 'reused-file',
				threadId,
				prompt: 'Hello',
				fileIds: [fileId],
				executionSecret: 'reused-file-secret'
			})
		).rejects.toThrow('File attachment was not found.');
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

	it('never rebinds a queued submission to a different executor', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const args = {
			submissionId: 'sub-rebind',
			threadId,
			prompt: 'Recover this launch',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
			executionSecret: 'lost-secret'
		});

		await expect(
			insertQueuedRun(t, asUser, {
				...args,
				executionSecret: 'replacement-secret'
			})
		).rejects.toMatchObject({ data: agentErrorMessages.SUBMISSION_OWNED_BY_ANOTHER_EXECUTOR });
		await expect(
			t.mutation(api.agentRuntime.start, {
				runId: created.runId,
				claimId: 'original-claim',
				executionSecret: 'lost-secret'
			})
		).resolves.toMatchObject({ claimed: true });
	});

	it('reconciles a queued run by capability after browser authentication is gone', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'cleanup-secret';

		const args = {
			submissionId: 'sub-capability-cleanup',
			threadId,
			prompt: 'Reconcile me',
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
			executionSecret
		});

		await expect(
			t.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				storageIds: [],
				executionSecret,
				text: 'Run failed before the model started.',
				lastError: 'startup timed out'
			})
		).resolves.toBe('finalized');
		expect(await t.run(async (ctx) => (await ctx.db.get('runs', created.runId))?.status)).toBe(
			'failed'
		);
	});

	it('reconciles legacy fast retries and refuses a different tier', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const args = {
			threadId,
			submissionId: 'tier-retry',
			prompt: 'Run',
			selectedModel: 'model',
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			executionSecret: 'secret'
		};

		const created = await insertQueuedRun(t, asUser, { ...args, fastMode: true });
		expect(await insertQueuedRun(t, asUser, { ...args, serviceTier: 'fast' })).toMatchObject({
			created: false,
			runId: created.runId
		});
		await expect(
			insertQueuedRun(t, asUser, { ...args, serviceTier: 'priority' })
		).rejects.toMatchObject({ data: agentErrorMessages.SUBMISSION_OWNED_BY_ANOTHER_RUN });
		await expect(
			t.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				serviceTier: 'priority',
				lastError: 'failed'
			})
		).resolves.toBe('standDown');
		expect((await t.run((ctx) => ctx.db.get('runs', created.runId)))?.status).toBe('queued');
	});

	it('returns an open tier in run context and thread queries', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'priority',
			prompt: 'Run',
			executionSecret: 'secret',
			serviceTier: 'priority'
		});

		const context = await asUser.query(api.agentRuntime.getContext, {
			runId: created.runId,
			executionSecret: 'secret'
		});

		expect(context.run).toMatchObject({ serviceTier: 'priority', fastMode: false });
		expect(await asUser.query(api.threads.getByThreadId, { threadId })).toMatchObject({
			serviceTier: 'priority',
			fastMode: false
		});

		const inbox = await asUser.query(api.inbox.list, {
			state: 'unsettled',
			repositoryKeys: ['alpha'],
			paginationOpts: { numItems: 10, cursor: null }
		});

		expect(inbox.page.find((thread) => thread._id === threadId)).toMatchObject({
			serviceTier: 'priority',
			fastMode: false
		});
	});

	it('reports pending while the submission has no run yet', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		await expect(
			asUser.mutation(api.agentRuntime.finalizeFailedStart, {
				submissionId: 'sub-not-created-yet',
				threadId,
				prompt: 'Reconcile me',
				storageIds: [],
				selectedModel: 'gpt-5.6-sol',
				completionProvider: 'spikonado',
				reasoningEffort: 'medium',
				fastMode: false,
				executionSecret: 'some-secret',
				text: 'Run failed before the model started.',
				lastError: 'startup timed out'
			})
		).resolves.toBe('pending');
	});

	it('finalizes with the original capability when a duplicate launch is rejected', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const args = {
			submissionId: 'sub-rebound-anonymous',
			threadId,
			prompt: 'Two launches, one submission',
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		await insertQueuedRun(t, asUser, {
			...args,
			executionSecret: 'loser-secret'
		});
		await expect(
			insertQueuedRun(t, asUser, { ...args, executionSecret: 'winner-secret' })
		).rejects.toMatchObject({ data: agentErrorMessages.SUBMISSION_OWNED_BY_ANOTHER_EXECUTOR });
		await expect(
			t.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				storageIds: [],
				executionSecret: 'loser-secret',
				text: 'Run failed before the model started.',
				lastError: 'original launch failed'
			})
		).resolves.toBe('finalized');
	});

	it('tells the losing launch of a racing submission to stand down', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const args = {
			submissionId: 'sub-raced',
			threadId,
			prompt: 'Two launches, one submission',
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
			executionSecret: 'loser-secret'
		});

		await expect(
			insertQueuedRun(t, asUser, { ...args, executionSecret: 'winner-secret' })
		).rejects.toMatchObject({ data: agentErrorMessages.SUBMISSION_OWNED_BY_ANOTHER_EXECUTOR });

		await expect(
			asUser.mutation(api.agentRuntime.finalizeFailedStart, {
				...args,
				storageIds: [],
				executionSecret: 'winner-secret',
				text: 'Run failed before the model started.',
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
			prompt: 'Already running',
			selectedModel: 'gpt-5.6-sol' as const,
			completionProvider: 'spikonado' as const,
			reasoningEffort: 'medium' as const,
			fastMode: false
		};

		const created = await insertQueuedRun(t, asUser, {
			...args,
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
				storageIds: [],
				executionSecret,
				text: 'Run failed before the model started.',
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
		).rejects.toMatchObject({ data: agentErrorMessages.SUBMISSION_OWNED_BY_ANOTHER_EXECUTOR });
	});

	it('rejects a second run while the thread has an active run', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		await insertQueuedRun(t, asUser, {
			submissionId: 'sub-active',
			threadId,
			prompt: 'First',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'active-first-secret'
		});

		await expect(
			insertQueuedRun(t, asUser, {
				submissionId: 'sub-next',
				threadId,
				prompt: 'Second',
				fileIds: [],
				selectedModel: 'gpt-5.6-sol',
				reasoningEffort: 'medium',
				fastMode: false,
				executionSecret: 'active-second-secret'
			})
		).rejects.toThrow(
			'Stop the current run or wait for it to finish before sending another message.'
		);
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

	it('allows a new run after the previous run reaches a final status', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		const first = await insertQueuedRun(t, asUser, {
			submissionId: 'sub-done',
			threadId,
			prompt: 'First',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'completed-first-secret'
		});

		await t.run(async (ctx) => {
			await ctx.db.patch('runs', first.runId, { status: 'completed', completedAt: Date.now() });
			const state = await getRunExecutionState(ctx.db, first.runId);
			await ctx.db.patch('runExecutionStates', state!._id, { terminalJobsReconciled: true });
		});

		const second = await insertQueuedRun(t, asUser, {
			submissionId: 'sub-after',
			threadId,
			prompt: 'Second',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'completed-second-secret'
		});

		expect(second.created).toBe(true);
		expect(second.runId).not.toBe(first.runId);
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

describe('agentRuntime.createGatewayRun attachment identity', () => {
	const gatewayUrl = 'https://preview.gateway.example';

	beforeEach(() => {
		vi.stubEnv('MODEL_GATEWAY_URL', gatewayUrl);
		vi.stubEnv('MODEL_GATEWAY_TOKEN_SECRET', 'test-gateway-token-secret');
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('records file attachments on the prompt', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t);
		const fileId = await t.run((ctx) => insertDraftFile(ctx, subject));

		const created = await asUser.action(api.agentRuntime.createGatewayRun, {
			submissionId: 'file-ids-run',
			threadId,
			prompt: 'Hello',
			fileIds: [fileId],
			selectedModel: 'gpt-5.6-sol',
			completionProvider: 'spikonado',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret: 'file-ids-secret'
		});

		expect(created.promptPart?.prompt?.imageUploads).toEqual([
			{ name: 'robot.png', mediaType: 'image/png', size: 5, fileId, storageId: fileId }
		]);
	}, 15_000);
});
