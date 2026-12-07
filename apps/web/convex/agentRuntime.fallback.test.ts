import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import {
	emptyCompletionAssignments,
	initConvexTest,
	insertQueuedRun,
	readThread,
	seedOwnedThread
} from './test.setup';

describe('provider fallback', () => {
	it('keeps fallback run-local and hands off from the last provider that commits a turn', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'fallback-secret';

		await asUser.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'spikonado', enabled: true },
				{ provider: 'openai', enabled: true }
			]
		});

		const request = {
			threadId,
			submissionId: 'fallback-run',
			executionSecret,
			prompt: 'Use the first provider that works',
			completionProvider: 'chatgpt' as const,
			selectedModel: 'gpt-6.1-sol',
			reasoningEffort: 'high' as const,
			serviceTier: 'ultrafast'
		};

		const { runId } = await insertQueuedRun(t, asUser, request);

		await asUser.mutation(api.agentRuntime.start, { runId, claimId: 'claim', executionSecret });

		await expect(
			asUser.mutation(api.agentRuntime.fallBackToProvider, {
				runId,
				claimId: 'other-claim',
				executionSecret,
				completionProvider: 'openai'
			})
		).resolves.toBe(false);
		await expect(
			asUser.mutation(api.agentRuntime.fallBackToProvider, {
				runId,
				claimId: 'claim',
				executionSecret,
				completionProvider: 'openai'
			})
		).resolves.toBe(true);
		expect(await t.run(async (ctx) => ctx.db.get('threadRecords', threadId))).toMatchObject({
			completionProvider: 'chatgpt'
		});
		await expect(
			asUser.mutation(api.agentRuntime.fallBackToProvider, {
				runId,
				claimId: 'claim',
				executionSecret,
				completionProvider: 'spikonado'
			})
		).resolves.toBe(true);

		const context = await asUser.query(api.agentRuntime.getContext, { runId, executionSecret });
		const thread = await t.run(async (ctx) => ctx.db.get('threadRecords', threadId));

		const settings = {
			selectedModel: request.selectedModel,
			reasoningEffort: request.reasoningEffort,
			serviceTier: request.serviceTier
		};

		expect(context.run).toMatchObject({ completionProvider: 'spikonado', ...settings });
		expect(context.restrictSubagentsToParentModel).toBe(false);
		expect(thread).toMatchObject({ completionProvider: 'chatgpt', ...settings });
		expect(await asUser.query(api.transcript.getState, { threadId })).toMatchObject({
			reasoningStrippedThroughPartNumber: 0
		});
		await expect(insertQueuedRun(t, asUser, request)).resolves.toMatchObject({
			created: false,
			runId
		});

		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
			runId,
			claimId: 'claim',
			executionSecret,
			attemptSeq: 2
		});

		const completion = {
			runId,
			claimId: 'claim',
			executionSecret,
			streamId: 'fallback-completion',
			items: [{ type: 'text' as const, id: 'answer', text: 'This provider works.' }],
			...emptyCompletionAssignments
		};

		await expect(
			asUser.mutation(api.agentRuntime.finalizeCompletionCall, { ...completion, attemptSeq: 1 })
		).resolves.toBeNull();
		expect(await t.run(async (ctx) => ctx.db.get('threadRecords', threadId))).toMatchObject({
			completionProvider: 'chatgpt'
		});

		await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			...completion,
			attemptSeq: 2
		});
		expect(await t.run(async (ctx) => ctx.db.get('runs', runId))).toMatchObject({
			completionProvider: 'spikonado',
			lastCompletionProvider: 'spikonado'
		});
		expect(await t.run(async (ctx) => ctx.db.get('threadRecords', threadId))).toMatchObject({
			completionProvider: 'chatgpt',
			...settings
		});

		await asUser.mutation(api.agentRuntime.fallBackToProvider, {
			runId,
			claimId: 'claim',
			executionSecret,
			completionProvider: 'openai'
		});
		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
			runId,
			claimId: 'claim',
			executionSecret,
			attemptSeq: 3
		});

		const savedCompletion = await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			...completion,
			streamId: 'second-provider-completion',
			attemptSeq: 3
		});

		await asUser.mutation(api.agentRuntime.fallBackToProvider, {
			runId,
			claimId: 'claim',
			executionSecret,
			completionProvider: 'chatgpt'
		});
		await expect(
			asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
				...completion,
				streamId: 'second-provider-completion',
				attemptSeq: 3
			})
		).resolves.toEqual(savedCompletion);
		expect(await t.run(async (ctx) => ctx.db.get('runs', runId))).toMatchObject({
			completionProvider: 'chatgpt',
			lastCompletionProvider: 'openai'
		});
		expect(await t.run(async (ctx) => ctx.db.get('threadRecords', threadId))).toMatchObject({
			completionProvider: 'chatgpt',
			...settings
		});
		await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
			runId,
			claimId: 'claim',
			executionSecret,
			attemptSeq: 4
		});
		await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
			...completion,
			streamId: 'empty-fallback-completion',
			attemptSeq: 4,
			items: []
		});
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			executionSecret,
			status: 'failed'
		});
		expect(await t.run(async (ctx) => ctx.db.get('threadRecords', threadId))).toMatchObject({
			completionProvider: 'chatgpt',
			...settings
		});

		const preferences = await readThread(asUser, threadId);

		const { runId: nextRunId } = await insertQueuedRun(t, asUser, {
			...request,
			submissionId: 'next-run',
			completionProvider: preferences.completionProvider
		});

		const providerHandoff = {
			completionProvider: 'openai',
			selectedModel: request.selectedModel,
			reasoningEffort: request.reasoningEffort,
			serviceTier: 'standard',
			fastMode: false
		};

		expect(
			await asUser.query(api.agentRuntime.getContext, { runId: nextRunId, executionSecret })
		).toMatchObject({
			run: { completionProvider: 'chatgpt', ...settings },
			providerHandoff
		});

		await asUser.mutation(api.agentRuntime.start, {
			runId: nextRunId,
			claimId: 'next-claim',
			executionSecret
		});
		await asUser.mutation(api.agentRuntime.fallBackToProvider, {
			runId: nextRunId,
			claimId: 'next-claim',
			executionSecret,
			completionProvider: 'openai'
		});
		expect(
			await asUser.query(api.agentRuntime.getContext, { runId: nextRunId, executionSecret })
		).not.toHaveProperty('providerHandoff');
		await asUser.mutation(api.agentRuntime.fallBackToProvider, {
			runId: nextRunId,
			claimId: 'next-claim',
			executionSecret,
			completionProvider: 'spikonado'
		});
		expect(
			await asUser.query(api.agentRuntime.getContext, { runId: nextRunId, executionSecret })
		).toMatchObject({
			providerHandoff
		});
		await asUser.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'spikonado', enabled: true },
				{ provider: 'openai', enabled: false }
			]
		});

		const disabledContext = await asUser.query(api.agentRuntime.getContext, {
			runId: nextRunId,
			executionSecret
		});

		expect(disabledContext.run).toMatchObject({ completionProvider: 'spikonado' });
		expect(disabledContext).not.toHaveProperty('providerHandoff');
	});

	it('reports the preferences runners read', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'preferences-secret';

		await asUser.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'spikonado', enabled: false },
				{ provider: 'openai', enabled: true }
			]
		});
		await asUser.mutation(api.uiPreferences.setCoAuthorCommits, { enabled: false });
		await asUser.mutation(api.uiPreferences.setRestrictSubagentsToParentModel, { enabled: true });

		const { runId } = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'preferences-run',
			executionSecret,
			prompt: 'Delegate'
		});

		const context = await asUser.query(api.agentRuntime.getContext, { runId, executionSecret });

		expect(context.providerPreferences).toEqual({
			enabledProviders: ['chatgpt', 'openai'],
			restrictSubagentsToProvider: false
		});
		expect(
			(
				await asUser.query(api.agentRuntime.getContext, {
					runId,
					executionSecret,
					knownProviders: ['openai', 'chatgpt', 'claude', 'vercel']
				})
			).providerPreferences.enabledProviders
		).toEqual(['chatgpt', 'openai']);
		expect(context.coAuthorCommits).toBe(false);
		expect(context.restrictSubagentsToParentModel).toBe(true);
	});
});
