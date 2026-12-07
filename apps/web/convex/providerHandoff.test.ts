import { afterEach, describe, expect, it, vi } from 'vitest';
import agentErrorMessages from '@convex/lib/agentErrorCodes.json';
import { api, internal } from '@convex/_generated/api';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { appendTranscriptPart, getOrCreateTranscriptState } from '@convex/lib/transcriptParts';
import { patchRunExecution } from '@convex/lib/runExecution';
import {
	emptyCompletionAssignments,
	initConvexTest,
	insertQueuedRun,
	seedOwnedThread,
	seedTiers,
	type ConvexTestInstance
} from './test.setup';

type Provider = NonNullable<Doc<'runs'>['completionProvider']>;

async function historicalRun(
	t: ConvexTestInstance,
	threadId: Id<'threadRecords'>,
	completionProvider: Provider | undefined,
	completion: 'nonempty' | 'empty' | 'none' = 'nonempty'
) {
	return await t.run(async (ctx) => {
		const runId = await ctx.db.insert('runs', {
			threadId,
			userId: 'user_alice',
			submissionId: crypto.randomUUID(),
			status: 'failed',
			executionSecretHash: 'fixture',
			completionProvider,
			selectedModel: 'old-model',
			reasoningEffort: 'high',
			fastMode: true
		});

		await ctx.db.insert('runExecutionStates', {
			runId,
			completionAttemptSeq: 0,
			terminalJobsReconciled: true
		});

		if (completion !== 'none') {
			await appendTranscriptPart(ctx, {
				threadId,
				runId,
				kind: 'completion',
				sourceKey: `completion:${runId}`,
				completion: {
					items:
						completion === 'empty'
							? []
							: [
									{
										type: 'reasoning',
										id: 'reasoning',
										text: '',
										providerMetadata: { encrypted: 'old-provider-data' }
									}
								]
				},
				work: { ranges: [] }
			});
		}

		return runId;
	});
}

async function currentRun(
	t: ConvexTestInstance,
	threadId: Id<'threadRecords'>,
	completionProvider: Provider,
	settings: Pick<Doc<'runs'>, 'serviceTier' | 'fastMode'> = { fastMode: false }
) {
	const asUser = t.withIdentity({ subject: 'user_alice' });

	await asUser.mutation(api.uiPreferences.setProviderOrder, {
		providerOrder: [...providers, 'claude' as const, 'openrouter' as const].map((provider) => ({
			provider,
			enabled: true
		}))
	});

	const created = await insertQueuedRun(t, asUser, {
		threadId,
		submissionId: crypto.randomUUID(),
		completionProvider,
		selectedModel: 'new-model',
		reasoningEffort: 'low',
		...settings,
		prompt: 'Continue on the new provider',
		executionSecret: 'secret'
	});

	return { runId: created.runId, executionSecret: 'secret' };
}

const providers: Provider[] = ['spikonado', 'openai', 'chatgpt'];

const switches = providers.flatMap((source) =>
	providers.flatMap((target) => (source !== target ? [{ source, target }] : []))
);

describe('provider handoff provenance', () => {
	it.each(switches)(
		'uses the completion model and reasoning at Standard for $source to $target',
		async ({ source, target }) => {
			const t = initConvexTest();
			const { threadId } = await seedOwnedThread(t);
			await historicalRun(t, threadId, source);
			await historicalRun(t, threadId, target, 'none');
			await historicalRun(t, threadId, target, 'empty');
			const run = await currentRun(t, threadId, target);
			const context = await t.query(api.agentRuntime.getContext, run);

			expect(context.providerHandoff).toEqual({
				completionProvider: source,
				selectedModel: 'old-model',
				reasoningEffort: 'high',
				serviceTier: 'standard',
				fastMode: false
			});
			expect(context.run).toMatchObject({
				completionProvider: target,
				selectedModel: 'new-model',
				reasoningEffort: 'low',
				fastMode: false
			});
			await t.withIdentity({ subject: 'user_alice' }).mutation(api.uiPreferences.setProviderOrder, {
				providerOrder: providers.map((provider) => ({ provider, enabled: provider !== source }))
			});

			for (const args of [run, { ...run, knownProviders: providers }]) {
				expect(await t.query(api.agentRuntime.getContext, args)).not.toHaveProperty(
					'providerHandoff'
				);
			}

			expect(await t.query(api.transcript.getStateForRun, run)).toMatchObject({
				reasoningStrippedThroughPartNumber: 1
			});
		}
	);

	it.each([
		{ sourceTier: 'ultrafast', targetTier: 'standard' },
		{ sourceTier: 'ultrafast', targetTier: 'fast' },
		{ sourceTier: 'fast', targetTier: 'ultrafast' }
	])('hands off $sourceTier to $targetTier at Standard', async ({ sourceTier, targetTier }) => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		const sourceRunId = await historicalRun(t, threadId, 'openai');
		await t.run(async (ctx) => {
			await ctx.db.patch('runs', sourceRunId, { serviceTier: sourceTier, fastMode: undefined });
		});
		const run = await currentRun(t, threadId, 'chatgpt', { serviceTier: targetTier });
		const context = await t.query(api.agentRuntime.getContext, run);

		expect(context.providerHandoff).toMatchObject({ serviceTier: 'standard', fastMode: false });
		expect(context.run).toMatchObject({ serviceTier: targetTier, fastMode: targetTier === 'fast' });
	});

	it('defaults missing historical provider to Spikonado without execution state', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		const historicalRunId = await historicalRun(t, threadId, undefined);
		const run = await currentRun(t, threadId, 'chatgpt');
		await t.run(async (ctx) => {
			const state = await ctx.db
				.query('runExecutionStates')
				.withIndex('by_runId', (query) => query.eq('runId', historicalRunId))
				.unique();

			if (state) await ctx.db.delete('runExecutionStates', state._id);
		});

		expect(
			(await t.query(api.agentRuntime.getContext, run)).providerHandoff?.completionProvider
		).toBe('spikonado');
	});

	it.each(providers)(
		'returns model changes on %s for catalog vendor comparison',
		async (provider) => {
			const t = initConvexTest();
			const { threadId } = await seedOwnedThread(t);
			await historicalRun(t, threadId, provider === 'openai' ? 'chatgpt' : 'openai');
			await historicalRun(t, threadId, provider);
			const run = await currentRun(t, threadId, provider);

			expect((await t.query(api.agentRuntime.getContext, run)).providerHandoff).toEqual({
				completionProvider: provider,
				selectedModel: 'old-model',
				reasoningEffort: 'high',
				serviceTier: 'standard',
				fastMode: false
			});
			await t.run(async (ctx) => {
				await ctx.db.patch('runs', run.runId, { selectedModel: 'old-model' });
			});
			expect(await t.query(api.agentRuntime.getContext, run)).not.toHaveProperty('providerHandoff');
		}
	);

	it('does not hand off empty histories', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		await historicalRun(t, threadId, 'openai', 'none');
		await historicalRun(t, threadId, 'chatgpt', 'empty');
		const run = await currentRun(t, threadId, 'spikonado');

		expect(await t.query(api.agentRuntime.getContext, run)).not.toHaveProperty('providerHandoff');
	});

	it('hands off only to callers that know the source provider', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		await historicalRun(t, threadId, 'openrouter');
		const run = await currentRun(t, threadId, 'spikonado');

		expect(await t.query(api.agentRuntime.getContext, run)).not.toHaveProperty('providerHandoff');
		expect(
			await t.query(api.agentRuntime.getContext, { ...run, knownProviders: ['spikonado'] })
		).not.toHaveProperty('providerHandoff');
		expect(
			(
				await t.query(api.agentRuntime.getContext, {
					...run,
					knownProviders: ['spikonado', 'openrouter']
				})
			).providerHandoff?.completionProvider
		).toBe('openrouter');
	});

	it.each(['history', 'claim'])('keeps reasoning omitted on re-enable before %s', async (stage) => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		await historicalRun(t, threadId, 'spikonado');
		await historicalRun(t, threadId, 'openai');
		const run = await currentRun(t, threadId, 'chatgpt');

		await asUser.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'spikonado', enabled: true },
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'openai', enabled: false }
			]
		});

		for (const args of [run, { ...run, knownProviders: providers }]) {
			expect(await t.query(api.agentRuntime.getContext, args)).not.toHaveProperty(
				'providerHandoff'
			);
		}

		if (stage === 'claim') {
			expect(await t.query(api.transcript.getStateForRun, run)).toMatchObject({
				historyFromNumber: 0,
				reasoningStrippedThroughPartNumber: 1
			});
		}

		await asUser.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: [
				{ provider: 'spikonado', enabled: true },
				{ provider: 'chatgpt', enabled: true },
				{ provider: 'openai', enabled: true }
			]
		});
		expect((await t.query(api.agentRuntime.getContext, run)).providerHandoff).toMatchObject({
			completionProvider: 'openai'
		});

		if (stage === 'history') {
			expect(await t.query(api.transcript.getStateForRun, run)).toMatchObject({
				historyFromNumber: 0,
				reasoningStrippedThroughPartNumber: 1
			});
		}

		const claim = { ...run, claimId: 'claim' };
		await t.mutation(api.agentRuntime.start, claim);
		expect(await asUser.query(api.transcript.getState, { threadId })).toMatchObject({
			reasoningStrippedThroughPartNumber: 1
		});
		await t.mutation(api.agentRuntime.registerCompletionAttempt, { ...claim, attemptSeq: 1 });
		await t.mutation(api.agentRuntime.finalizeCompletionCall, {
			...claim,
			attemptSeq: 1,
			streamId: 'continued-without-handoff',
			items: [
				{
					type: 'reasoning',
					id: 'current-reasoning',
					text: '',
					providerMetadata: { encrypted: 'current-provider-data' }
				},
				{ type: 'text', id: 'answer', text: 'Continued on the selected provider.' }
			],
			...emptyCompletionAssignments
		});
		expect(await t.query(api.transcript.getStateForRun, run)).toMatchObject({
			totalParts: 4,
			reasoningStrippedThroughPartNumber: 1
		});
		await t.mutation(api.agentRuntime.finalizeExecutorRun, { ...run, status: 'completed' });

		const next = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'same-provider-follow-up',
			executionSecret: run.executionSecret,
			completionProvider: 'chatgpt',
			selectedModel: 'new-model',
			reasoningEffort: 'low',
			prompt: 'Continue again'
		});

		const nextRun = { runId: next.runId, executionSecret: run.executionSecret };

		expect(await t.query(api.agentRuntime.getContext, nextRun)).not.toHaveProperty(
			'providerHandoff'
		);
		expect(await t.query(api.transcript.getStateForRun, nextRun)).toMatchObject({
			reasoningStrippedThroughPartNumber: 1
		});
	});

	it('ignores current-run completions and completions covered by a handoff', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t);
		await historicalRun(t, threadId, 'openai');
		const run = await currentRun(t, threadId, 'chatgpt');
		await t.run(async (ctx) => {
			await appendTranscriptPart(ctx, {
				threadId,
				runId: run.runId,
				kind: 'completion',
				sourceKey: 'current',
				completion: { items: [{ type: 'text', id: 'current', text: 'Current completion' }] },
				work: { ranges: [] }
			});
		});

		expect(
			(await t.query(api.agentRuntime.getContext, run)).providerHandoff?.completionProvider
		).toBe('openai');
		await t.run(async (ctx) => {
			const state = await getOrCreateTranscriptState(ctx, threadId);
			await ctx.db.patch('threadTranscriptStates', state._id, {
				contextSummary: 'Old work summarized',
				contextSummaryPartCount: 1
			});
		});
		expect(await t.query(api.agentRuntime.getContext, run)).not.toHaveProperty('providerHandoff');
	});
});

describe('provider handoff credential authorization', () => {
	afterEach(() => vi.unstubAllEnvs());

	it.each([
		{ source: 'spikonado', target: 'openai' },
		{ source: 'openai', target: 'spikonado' },
		{ source: 'claude', target: 'spikonado' }
	] as const)(
		'authorizes $source only until the handoff is saved, keeps $target authorized',
		async ({ source, target }) => {
			vi.stubEnv('MODEL_GATEWAY_TOKEN_SECRET', 'gateway-test-secret');
			const t = initConvexTest();
			await seedTiers(t);
			const { threadId } = await seedOwnedThread(t);
			await historicalRun(t, threadId, source);
			const run = await currentRun(t, threadId, target);
			const args = { ...run, claimId: 'claim' };
			await t.mutation(api.agentRuntime.start, args);

			const authorize = (provider: Provider, credentials = args) =>
				provider === 'spikonado'
					? t.mutation(api.agentRuntime.issueGatewayCredential, credentials)
					: t.query(internal.providerCredentials.authorizeRunCredential, {
							...credentials,
							provider: provider === 'claude' ? 'claude' : 'openai'
						});

			await expect(authorize(source)).resolves.toBeDefined();
			await expect(authorize(target)).resolves.toBeDefined();
			await expect(authorize(source, { ...args, claimId: 'stale' })).rejects.toMatchObject({
				data: agentErrorMessages.RUN_NO_LONGER_ACTIVE
			});
			await expect(authorize(source, { ...args, executionSecret: 'wrong' })).rejects.toThrow(
				'Run not found.'
			);
			await t.run(async (ctx) => {
				await ctx.db.patch('runs', run.runId, { cancellationRequestedAt: Date.now() });
			});
			await expect(authorize(source)).rejects.toMatchObject({
				data: agentErrorMessages.RUN_NO_LONGER_ACTIVE
			});
			await t.run(async (ctx) => {
				await ctx.db.patch('runs', run.runId, { cancellationRequestedAt: undefined });
			});
			await t.mutation(api.agentRuntime.registerCompletionAttempt, { ...args, attemptSeq: 1 });
			await expect(
				t.mutation(api.agentRuntime.saveContextHandoff, {
					...args,
					completionAttemptSeq: 1,
					beforePrompt: true,
					summary: 'Old provider summary'
				})
			).resolves.toBe(true);
			expect(await t.query(api.agentRuntime.getContext, run)).not.toHaveProperty('providerHandoff');
			await expect(authorize(source)).rejects.toThrow('Run is not configured');
			await expect(authorize(target)).resolves.toBeDefined();
			await t.run(async (ctx) => {
				await patchRunExecution(ctx, run.runId, { claimExpiresAt: Date.now() - 1 });
			});
			await expect(authorize(target)).rejects.toMatchObject({
				data: agentErrorMessages.RUN_NO_LONGER_ACTIVE
			});
		}
	);
});
