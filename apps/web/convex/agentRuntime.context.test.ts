import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import { getTranscriptState } from '@convex/lib/transcriptParts';
import { RUN_CANNOT_CONTINUE } from '@convex/lib/runResume';
import type { ModelCallUsage } from '@convex/lib/validators';
import {
	type ConvexTestInstance,
	createQueuedRun,
	emptyCompletionAssignments,
	initConvexTest,
	insertQueuedRun,
	knownProviders,
	readTranscriptRange,
	seedOwnedThread,
	startRun
} from './test.setup';

async function readThreadUsage(t: ConvexTestInstance, threadId: Id<'threadRecords'>) {
	return await t.run(async (ctx) => {
		const contextRow = await ctx.db
			.query('threadUsage')
			.withIndex('by_threadId', (query) => query.eq('threadId', threadId))
			.unique();

		const totals = await ctx.db
			.query('threadTokenUsage')
			.withIndex('by_threadId_model', (query) => query.eq('threadId', threadId))
			.collect();

		const calls = await ctx.db.query('modelCallUsage').collect();
		const userBuckets = await ctx.db.query('userTokenUsage').collect();

		return { contextTokens: contextRow?.contextTokens, totals, calls, userBuckets };
	});
}

async function readThreadCutoff(t: ConvexTestInstance, threadId: Id<'threadRecords'>) {
	return await t.run(async (ctx) => {
		const state = await getTranscriptState(ctx, threadId);

		return {
			contextSummary: state?.contextSummary,
			contextSummaryPartCount: state?.contextSummaryPartCount
		};
	});
}

async function finalizeTextCompletion(
	asUser: ReturnType<ConvexTestInstance['withIdentity']>,
	args: {
		runId: Id<'runs'>;
		claimId: string;
		executionSecret: string;
		attemptSeq: number;
		streamId: string;
		text: string;
		usage?: { contextTokens: number; call?: ModelCallUsage };
	}
) {
	await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
		runId: args.runId,
		claimId: args.claimId,
		attemptSeq: args.attemptSeq,
		executionSecret: args.executionSecret
	});

	const result = await asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
		runId: args.runId,
		claimId: args.claimId,
		attemptSeq: args.attemptSeq,
		streamId: args.streamId,
		items: [
			{
				type: 'text' as const,
				id: `${args.streamId}:text`,
				text: args.text,
				turnId: args.streamId
			}
		],
		...emptyCompletionAssignments,
		usage: args.usage,
		executionSecret: args.executionSecret
	});

	if (result && 'parts' in result) throw new Error('Expected legacy completion return.');

	return result;
}

async function registerCompletionAttempt(
	asUser: ReturnType<ConvexTestInstance['withIdentity']>,
	args: { runId: Id<'runs'>; claimId: string; executionSecret: string; attemptSeq: number }
) {
	await asUser.mutation(api.agentRuntime.registerCompletionAttempt, {
		runId: args.runId,
		claimId: args.claimId,
		attemptSeq: args.attemptSeq,
		executionSecret: args.executionSecret
	});
}

describe('agentRuntime context accounting', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('does not record context tokens when a completion has no durable items', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'empty-context-usage-secret';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'empty-context-usage',
			executionSecret,
			'Continue'
		);

		await asUser.mutation(api.agentRuntime.start, {
			runId,
			claimId: 'claim-empty-usage',
			executionSecret
		});
		await registerCompletionAttempt(asUser, {
			runId,
			claimId: 'claim-empty-usage',
			executionSecret,
			attemptSeq: 1
		});

		await expect(
			asUser.mutation(api.agentRuntime.finalizeCompletionCall, {
				runId,
				claimId: 'claim-empty-usage',
				attemptSeq: 1,
				streamId: 'stream-empty-usage',
				items: [],
				...emptyCompletionAssignments,
				usage: { contextTokens: 8_000 },
				executionSecret
			})
		).resolves.toBeNull();
		expect((await readThreadUsage(t, threadId)).contextTokens).toBeUndefined();
	});

	it('begins a deferred run with its context before its prompt', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'begin-secret';
		const claim = { claimId: 'claim-begin', executionSecret };

		const { runId } = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'begin',
			executionSecret,
			prompt: 'Do the long task'
		});

		await expect(
			asUser.query(api.agentRuntime.getContext, { knownProviders, runId, executionSecret })
		).resolves.toMatchObject({ pendingPrompt: { text: 'Do the long task', imageUploads: [] } });

		await asUser.mutation(api.agentRuntime.start, { runId, ...claim });
		const environment = { kind: 'environment' as const, text: '# Environment' };

		for (let attempt = 0; attempt < 2; attempt++) {
			await expect(
				asUser.mutation(api.agentRuntime.beginRun, {
					runId,
					...claim,
					workspaceContext: [environment],
					returnParts: true
				})
			).resolves.toMatchObject({
				accepted: true,
				parts: [
					{ number: 0, prompt: { hidden: 'environment' } },
					{ number: 1, prompt: { text: 'Do the long task' } }
				]
			});
		}

		await expect(
			asUser.mutation(api.agentRuntime.beginRun, {
				runId,
				...claim,
				workspaceContext: [environment]
			})
		).resolves.toBe(true);

		await expect(
			asUser.query(api.agentRuntime.getContext, { knownProviders, runId, executionSecret })
		).resolves.not.toHaveProperty('pendingPrompt');

		await finalizeTextCompletion(asUser, {
			runId,
			...claim,
			attemptSeq: 1,
			streamId: 'stream-begin',
			text: 'Finished the first step'
		});
		await registerCompletionAttempt(asUser, { runId, ...claim, attemptSeq: 2 });

		const handoffArgs = {
			runId,
			...claim,
			summary: 'First step is done.',
			completionAttemptSeq: 2,
			workspaceContext: [environment],
			returnParts: true
		};

		const handoff = await asUser.mutation(api.agentRuntime.saveContextHandoff, handoffArgs);

		expect(handoff).toMatchObject({
			accepted: true,
			parts: [{ number: 3, prompt: { hidden: 'environment' } }]
		});
		expect(await asUser.mutation(api.agentRuntime.saveContextHandoff, handoffArgs)).toEqual(
			handoff
		);

		const parts = await t.run(async (ctx) =>
			ctx.db
				.query('threadTranscriptParts')
				.withIndex('by_threadId_and_number', (query) => query.eq('threadId', threadId))
				.collect()
		);

		expect(parts.map((part) => [part.kind, part.prompt?.hidden ?? part.prompt?.text])).toEqual([
			['prompt', 'environment'],
			['prompt', 'Do the long task'],
			['completion', undefined],
			['prompt', 'environment']
		]);
		expect(await readThreadCutoff(t, threadId)).toMatchObject({
			contextSummary: handoffArgs.summary,
			contextSummaryPartCount: 3
		});
		const thread = await t.run((ctx) => ctx.db.get('threadRecords', threadId));

		expect(thread).not.toHaveProperty('contextSummary');
	});

	it('begins a run with a handoff that covers the earlier runs', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const first = await createQueuedRun(t, asUser, threadId, 'begin-first', 'first-secret');
		const firstClaim = { claimId: 'claim-1', executionSecret: 'first-secret' };

		await startRun(t, { runId: first.runId, ...firstClaim });
		await finalizeTextCompletion(asUser, {
			runId: first.runId,
			...firstClaim,
			attemptSeq: 1,
			streamId: 'stream-first',
			text: 'Old work completed',
			usage: { contextTokens: 90_000 }
		});
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: first.runId,
			expectedStatus: 'running',
			expectedClaimId: 'claim-1',
			status: 'completed',
			executionSecret: 'first-secret'
		});

		const claim = { claimId: 'claim-2', executionSecret: 'second-secret' };

		const second = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'begin-second',
			executionSecret: claim.executionSecret,
			prompt: 'New prompt'
		});

		await asUser.mutation(api.agentRuntime.start, { runId: second.runId, ...claim });
		await registerCompletionAttempt(asUser, { runId: second.runId, ...claim, attemptSeq: 1 });

		await expect(
			asUser.mutation(api.agentRuntime.beginRun, {
				runId: second.runId,
				...claim,
				workspaceContext: [{ kind: 'environment', text: '# Environment' }],
				handoff: {
					summary: 'The old work is complete.',
					completionAttemptSeq: 1
				}
			})
		).resolves.toBe(true);

		expect(await readThreadCutoff(t, threadId)).toEqual({
			contextSummary: 'The old work is complete.',
			contextSummaryPartCount: 2
		});
		expect((await readThreadUsage(t, threadId)).contextTokens).toBeUndefined();

		const retained = await readTranscriptRange(asUser, threadId, 2, 4);

		expect(retained.parts.map((part) => part.prompt?.hidden ?? part.prompt?.text)).toEqual([
			'environment',
			'New prompt'
		]);
	});

	it('settles a new thread whose first run fails before it begins', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'never-began-secret';

		const { runId } = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'never-began',
			executionSecret,
			prompt: 'Lost before begin'
		});

		await asUser.mutation(api.agentRuntime.finalizeFailedStart, {
			submissionId: 'never-began',
			threadId,
			selectedModel: 'gpt-5.6-sol',
			completionProvider: 'spikonado',
			reasoningEffort: 'medium',
			fastMode: false,
			executionSecret,
			lastError: 'startup failed'
		});

		const { run, thread } = await t.run(async (ctx) => ({
			run: await ctx.db.get('runs', runId),
			thread: await ctx.db.get('threadRecords', threadId)
		}));

		expect(run).toMatchObject({ status: 'failed', pendingPrompt: { text: 'Lost before begin' } });
		expect(thread?.archivedAt).toBeTypeOf('number');

		await expect(
			insertQueuedRun(t, asUser, {
				threadId,
				submissionId: 'continue-never-began',
				executionSecret,
				prompt: '',
				continuationOfRunId: runId
			})
		).rejects.toThrow(RUN_CANNOT_CONTINUE);
		await expect(
			asUser.query(api.chat.selectedThreadLifecycle, { threadId })
		).resolves.toMatchObject({ phase: 'failed', run: { promptUnsent: true } });
	});

	it('does not begin a run the user stopped', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'stopped-secret';
		const claim = { claimId: 'claim-stopped', executionSecret };

		const { runId } = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'stopped',
			executionSecret,
			prompt: 'Stop me'
		});

		await asUser.mutation(api.agentRuntime.start, { runId, ...claim });
		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });

		await expect(
			asUser.mutation(api.agentRuntime.beginRun, { runId, ...claim, workspaceContext: [] })
		).resolves.toBe(false);
	});

	it("stores a released agent's usage-limit failure as a plain run error", async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'usage-limit-secret';

		const { runId } = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'usage-limit',
			executionSecret,
			prompt: 'Out of usage'
		});

		await asUser.mutation(api.agentRuntime.start, { runId, claimId: 'claim', executionSecret });
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			expectedClaimId: 'claim',
			status: 'failed',
			lastError: 'Usage limit reached.',
			failureKind: 'usage_limit',
			executionSecret
		});

		const run = await t.run((ctx) => ctx.db.get('runs', runId));
		expect(run).toMatchObject({ status: 'failed', lastError: 'Usage limit reached.' });
		expect(run?.failureKind).toBeUndefined();
	});

	it('reports a committed begin when its retry follows a stop', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'begun-stopped-secret';
		const claim = { claimId: 'claim-begun-stopped', executionSecret };

		const { runId } = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'begun-stopped',
			executionSecret,
			prompt: 'Begin, then stop'
		});

		await asUser.mutation(api.agentRuntime.start, { runId, ...claim });

		const begin = {
			runId,
			...claim,
			workspaceContext: [{ kind: 'environment' as const, text: 'Environment' }]
		};

		const saved = await asUser.mutation(api.agentRuntime.beginRun, { ...begin, returnParts: true });

		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });

		await expect(asUser.mutation(api.agentRuntime.beginRun, begin)).resolves.toBe(true);
		expect(
			await asUser.mutation(api.agentRuntime.beginRun, { ...begin, returnParts: true })
		).toEqual(saved);
	});

	it('records an omitted reasoning replay without replacing the conversation', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'omit-reasoning-secret';

		const { runId } = await createQueuedRun(
			t,
			asUser,
			threadId,
			'omit-reasoning',
			executionSecret,
			'Continue on the new provider'
		);

		await startRun(t, { runId, claimId: 'claim-omit', executionSecret });

		const completion = await finalizeTextCompletion(asUser, {
			runId,
			claimId: 'claim-omit',
			executionSecret,
			attemptSeq: 1,
			streamId: 'stream-omit',
			text: 'Visible answer',
			usage: { contextTokens: 10 }
		});

		expect(completion?.number).toBe(1);
		await expect(
			asUser.mutation(api.agentRuntime.omitReasoningReplay, {
				runId,
				claimId: 'wrong-claim',
				executionSecret
			})
		).resolves.toBe(false);
		await expect(
			asUser.mutation(api.agentRuntime.omitReasoningReplay, {
				runId,
				claimId: 'claim-omit',
				executionSecret
			})
		).resolves.toBe(true);
		await expect(
			asUser.mutation(api.agentRuntime.omitReasoningReplay, {
				runId,
				claimId: 'claim-omit',
				executionSecret
			})
		).resolves.toBe(true);

		const state = await t.run((ctx) => getTranscriptState(ctx, threadId));

		expect(state?.contextSummary).toBeUndefined();
		expect(state?.reasoningStrippedThroughPartNumber).toBe(1);
		expect(await asUser.query(api.transcript.getState, { threadId })).toMatchObject({
			historyFromNumber: 0,
			reasoningStrippedThroughPartNumber: 1
		});
	});
});
