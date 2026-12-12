import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FunctionArgs } from 'convex/server';
import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import type { AgentQuestionDetail } from '@convex/lib/agentQuestions';
import { executionSecretHash } from '@convex/lib/auth';
import { appendTranscriptPart } from '@convex/lib/transcriptParts';
import { CANCELLATION_FORCE_AFTER_MS } from '@convex/lib/runCancellation';
import { RUN_CLAIM_LEASE_DURATION_MS } from '@convex/lib/runLease';
import { getRunExecutionState } from '@convex/lib/runExecution';
import {
	abandonRun,
	type ConvexTestInstance,
	createQueuedRun,
	finishDueScheduledFunctions,
	initConvexTest,
	insertQueuedRun,
	knownProviders,
	seedOwnedThread,
	toolTranscriptAssignment,
	startRun
} from './test.setup';

const machine = {
	machineId: 'machine-a',
	friendlyName: 'Workshop',
	platform: 'linux',
	platformVersion: '6.12.1',
	architecture: 'x86_64',
	hostname: 'workbench',
	appVersion: '0.3.2'
};

type CallerRun = {
	asUser: ReturnType<ConvexTestInstance['withIdentity']>;
	threadId: Id<'threadRecords'>;
	runId: Id<'runs'>;
	claimId: string;
	executionSecret: string;
};

async function registerActiveMachine(asUser: CallerRun['asUser']) {
	await asUser.mutation(api.machines.registerProcess, { ...machine, processId: 'machine-process' });
}

async function startCallerRun(t: ConvexTestInstance, subject = 'user_alice'): Promise<CallerRun> {
	const asUser = t.withIdentity({ subject });
	const { threadId } = await seedOwnedThread(t, subject);

	const caller = {
		asUser,
		threadId,
		claimId: 'caller-claim',
		executionSecret: `caller-secret-${Math.random()}`
	};

	await registerActiveMachine(asUser);

	const created = await createQueuedRun(
		t,
		asUser,
		threadId,
		`caller-submission-${Math.random()}`,
		caller.executionSecret,
		'Root task'
	);

	await t.run(async (ctx) => {
		await ctx.db.patch('runs', created.runId, { machineId: machine.machineId });
	});

	await startRun(t, {
		runId: created.runId,
		claimId: caller.claimId,
		executionSecret: caller.executionSecret
	});

	return { ...caller, runId: created.runId };
}

type CreateOrSendArgs = FunctionArgs<typeof api.subagents.createOrSend>;

function createArgs(
	caller: Pick<CallerRun, 'runId' | 'claimId' | 'executionSecret'>,
	overrides: Partial<CreateOrSendArgs> = {}
): CreateOrSendArgs {
	return {
		runId: caller.runId,
		claimId: caller.claimId,
		executionSecret: caller.executionSecret,
		submissionId: `child-submission-${Math.random()}`,
		childExecutionSecret: `child-secret-${Math.random()}`,
		prompt: 'Do the delegated thing',
		model: 'gpt-5.6-sol',
		reasoning: 'medium',
		fast: false,
		completionProvider: 'spikonado',
		...overrides
	};
}

async function createChild(t: ConvexTestInstance, caller: CallerRun) {
	return await t.mutation(api.subagents.createOrSend, createArgs(caller));
}

async function finishTreeCancellation(t: ConvexTestInstance) {
	for (let attempt = 0; attempt < 100; attempt++) {
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());

		if (
			!scheduled.some(
				(entry) =>
					entry.name.includes('cancelDescendants') &&
					(entry.state.kind === 'pending' || entry.state.kind === 'inProgress')
			)
		)
			return;
		await vi.advanceTimersByTimeAsync(1);
		await t.finishInProgressScheduledFunctions();
	}

	throw new Error('Tree cancellation did not finish.');
}

async function claimChildRun(
	t: ConvexTestInstance,
	child: { runId: Id<'runs'>; threadId: Id<'threadRecords'> },
	childExecutionSecret: string,
	claimId = 'child-claim'
) {
	await startRun(t, { runId: child.runId, claimId, executionSecret: childExecutionSecret });

	return {
		runId: child.runId,
		threadId: child.threadId,
		claimId,
		executionSecret: childExecutionSecret
	};
}

afterEach(() => {
	vi.useRealTimers();
});

describe('subagents.createOrSend', () => {
	it('rejects delegated child follow-ups until prior results are committed', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const args = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, args);
		await t.run(async (ctx) => {
			for (let sequence = 0; sequence < 35; sequence++) {
				await ctx.db.insert('executorJobs', {
					threadId: child.threadId,
					runId: child.runId,
					sequence,
					kind: 'exec_command',
					payload: { cmd: 'true' },
					status: 'claimed',
					enqueuedAt: Date.now(),
					toolInvocationId: `invocation-${sequence}`
				});
			}
		});
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			executionSecret: args.childExecutionSecret,
			status: 'failed'
		});

		const followUpArgs = createArgs(caller, {
			threadId: child.threadId,
			prompt: 'Use the results'
		});

		const prepare = () =>
			t.mutation(api.subagents.prepareSubmission, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId
			});

		expect(await prepare()).toBe(false);
		await expect(t.mutation(api.subagents.createOrSend, followUpArgs)).rejects.toMatchObject({
			data: { code: 'SUBMISSION_WAITING' }
		});
		expect(
			await t.run((ctx) =>
				ctx.db
					.query('runs')
					.withIndex('by_userId_submissionId', (q) =>
						q.eq('userId', 'user_alice').eq('submissionId', followUpArgs.submissionId)
					)
					.unique()
			)
		).toBeNull();

		await finishDueScheduledFunctions(t);

		expect(await prepare()).toBe(true);

		const next = await t.mutation(api.subagents.createOrSend, followUpArgs);

		const recovered = await t.mutation(api.subagents.recoverSubmission, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			submissionId: followUpArgs.submissionId,
			childExecutionSecret: followUpArgs.childExecutionSecret
		});

		expect(recovered).toMatchObject({
			runId: next.runId,
			settings: next.settings
		});
		const auth = { runId: next.runId, executionSecret: followUpArgs.childExecutionSecret };
		expect(await startRun(t, { ...auth, claimId: 'queued-claim' })).toMatchObject({
			claimed: true
		});
		expect(await t.query(api.agentRuntime.getContext, { ...auth, knownProviders })).toMatchObject({
			prompt: 'Use the results'
		});
	});

	it('recovers committed settings independently of later saved settings', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const args = createArgs(caller);

		const recoveryArgs = {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			submissionId: args.submissionId,
			childExecutionSecret: args.childExecutionSecret
		};

		expect(await t.mutation(api.subagents.recoverSubmission, recoveryArgs)).toBeNull();
		const created = await t.mutation(api.subagents.createOrSend, args);
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', created.threadId, {
				selectedModel: 'different-model',
				reasoningEffort: 'high',
				fastMode: true,
				completionProvider: 'openai'
			});
		});
		expect(await t.mutation(api.subagents.recoverSubmission, recoveryArgs)).toMatchObject({
			threadId: created.threadId,
			runId: created.runId,
			settings: created.settings
		});
		await expect(
			t.mutation(api.subagents.recoverSubmission, {
				...recoveryArgs,
				childExecutionSecret: 'wrong-secret'
			})
		).rejects.toThrow(/different executor/);

		await expect(
			t.mutation(api.subagents.recoverSubmission, {
				...recoveryArgs,
				claimId: 'stale-claim'
			})
		).rejects.toThrow(/no longer active/);
	});

	it('starts a child on the provider its runner chose', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		const created = await t.mutation(api.subagents.createOrSend, {
			...createArgs(caller),
			completionProvider: 'chatgpt'
		});

		const run = await t.run(async (ctx) => ctx.db.get('runs', created.runId));

		expect(created.settings.completionProvider).toBe('chatgpt');
		expect(run?.completionProvider).toBe('chatgpt');
	});

	it('creates and retries one child with its parent, chosen secret, machine, and prompt', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const args = createArgs(caller);

		const created = await t.mutation(api.subagents.createOrSend, args);

		const [thread, run] = await t.run(async (ctx) =>
			Promise.all([
				ctx.db.get('threadRecords', created.threadId),
				ctx.db.get('runs', created.runId)
			])
		);

		expect(created.threadId).not.toBe(caller.threadId);
		expect(thread).toMatchObject({
			parentThreadId: caller.threadId,
			repositoryKey: 'alpha',
			status: 'queued',
			completionProvider: 'spikonado'
		});
		expect(run).toMatchObject({
			threadId: created.threadId,
			status: 'queued',
			machineId: machine.machineId
		});
		expect(await t.mutation(api.subagents.createOrSend, args)).toEqual(created);
		await expect(
			t.mutation(api.subagents.createOrSend, {
				...args,
				childExecutionSecret: 'different-secret'
			})
		).rejects.toThrow(/different executor/);

		await expect(
			startRun(t, {
				runId: created.runId,
				claimId: 'wrong-claim',
				executionSecret: caller.executionSecret
			})
		).rejects.toThrow(/Run not found/);

		const childRun = await claimChildRun(t, created, args.childExecutionSecret);
		expect(childRun.runId).toBe(created.runId);

		const parts = await t.run(async (ctx) =>
			ctx.db
				.query('threadTranscriptParts')
				.withIndex('by_threadId_and_number', (q) => q.eq('threadId', created.threadId))
				.collect()
		);

		expect(parts).toHaveLength(1);
		expect(parts[0].prompt?.text).toBe('Do the delegated thing');
	});

	it('rejects reusing the parent secret and empty prompts', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		await expect(
			t.mutation(
				api.subagents.createOrSend,
				createArgs(caller, { childExecutionSecret: caller.executionSecret })
			)
		).rejects.toThrow(/fresh execution secret/);

		await expect(
			t.mutation(api.subagents.createOrSend, createArgs(caller, { prompt: '  ' }))
		).rejects.toThrow(/nonempty prompt/);
	});

	it('persists set_cwd on the thread and hands it to new children', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const cwd = '/repo/.worktrees/feature';

		const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			...toolTranscriptAssignment(caller.runId, caller.claimId),
			kind: 'set_cwd',
			payload: { path: '.worktrees/feature' }
		});

		await t.mutation(api.executor.complete, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			jobId,
			result: { cwd }
		});

		const context = await t.query(api.agentRuntime.getContext, {
			knownProviders,
			runId: caller.runId,
			executionSecret: caller.executionSecret
		});

		expect(context.cwd).toBe(cwd);

		const child = await createChild(t, caller);
		const childThread = await t.run((ctx) => ctx.db.get('threadRecords', child.threadId));
		expect(childThread?.cwd).toBe(cwd);
	});

	it('rejects a busy follow-up without recording a prompt or mutating settings', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await claimChildRun(t, child, childArgs.childExecutionSecret);

		const before = await t.run((ctx) => ctx.db.get('threadRecords', child.threadId));

		await expect(
			t.mutation(
				api.subagents.createOrSend,
				createArgs(caller, {
					threadId: child.threadId,
					prompt: 'Another task',
					model: 'other-model'
				})
			)
		).rejects.toThrow(
			'Stop the current run or wait for it to finish before sending another message.'
		);

		const after = await t.run((ctx) => ctx.db.get('threadRecords', child.threadId));
		expect(after?.selectedModel).toBe(before?.selectedModel);
		expect(after?.reasoningEffort).toBe(before?.reasoningEffort);

		const parts = await t.run(async (ctx) =>
			ctx.db
				.query('threadTranscriptParts')
				.withIndex('by_threadId_and_number', (q) => q.eq('threadId', child.threadId))
				.collect()
		);

		expect(parts).toHaveLength(1);
	});

	it('rejects a follow-up while a completed run has an actionable question waiting', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);

		const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: child.runId,
			claimId: childRun.claimId,
			...toolTranscriptAssignment(child.runId, childRun.claimId),
			kind: 'ask_question',
			payload: { question: 'placeholder', options: [{ id: 'a', label: 'A' }] },
			executionSecret: childRun.executionSecret
		});

		await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId: child.runId,
			claimId: childRun.claimId,
			question: 'Need an answer?',
			options: [{ id: 'one', label: 'One' }],
			timeoutMs: 60_000,
			executionSecret: childRun.executionSecret
		});

		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			status: 'completed',
			executionSecret: childRun.executionSecret
		});

		const before = await t.run((ctx) => ctx.db.get('threadRecords', child.threadId));

		await expect(
			t.mutation(
				api.subagents.createOrSend,
				createArgs(caller, { threadId: child.threadId, prompt: 'Another task' })
			)
		).rejects.toThrow(/Answer or cancel pending questions/);

		const after = await t.run((ctx) => ctx.db.get('threadRecords', child.threadId));
		expect(after?.selectedModel).toBe(before?.selectedModel);
	});

	it('follow-up persists the settings its runner chose', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);

		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			status: 'completed',
			executionSecret: childRun.executionSecret
		});

		const followUp = await t.mutation(
			api.subagents.createOrSend,
			createArgs(caller, {
				threadId: child.threadId,
				prompt: 'Follow-up task',
				model: 'gpt-5.6-sol',
				reasoning: 'high',
				fast: true,
				completionProvider: 'openai'
			})
		);

		expect(followUp.threadId).toBe(child.threadId);
		expect(followUp.settings).toMatchObject({
			model: 'gpt-5.6-sol',
			reasoning: 'high',
			serviceTier: 'fast',
			fast: true,
			completionProvider: 'openai'
		});
	});

	it('a new prompt starts a failed child and retries the same submission', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);

		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			status: 'failed',
			lastError: 'boom',
			executionSecret: childRun.executionSecret
		});

		const continuedArgs = createArgs(caller, {
			threadId: child.threadId,
			prompt: 'Fix the failure'
		});

		const continued = await t.mutation(api.subagents.createOrSend, continuedArgs);
		expect(continued.threadId).toBe(child.threadId);
		expect(continued.continuationOfRunId).toBeUndefined();

		await claimChildRun(t, continued, continuedArgs.childExecutionSecret);

		const retry = await t.mutation(api.subagents.createOrSend, continuedArgs);
		expect(retry.threadId).toBe(child.threadId);
		expect(retry.runId).toBe(continued.runId);
		expect(retry.continuationOfRunId).toBeUndefined();

		const parts = await t.run(async (ctx) =>
			ctx.db
				.query('threadTranscriptParts')
				.withIndex('by_threadId_and_number', (q) => q.eq('threadId', child.threadId))
				.collect()
		);

		expect(parts.map((part) => part.prompt?.text)).toEqual([childArgs.prompt, 'Fix the failure']);
	});

	it('enforces the 64-active-runs-per-machine limit for delegated creates', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		await t.run(async (ctx) => {
			const machineDoc = await ctx.db
				.query('machines')
				.withIndex('by_userId_and_machineId', (q) =>
					q.eq('userId', 'user_alice').eq('machineId', machine.machineId)
				)
				.unique();

			const filler: Id<'runs'>[] = [];

			for (let index = 0; index < 64; index += 1) {
				const runId = await ctx.db.insert('runs', {
					threadId: caller.threadId,
					userId: 'user_alice',
					submissionId: `filler-${index}`,
					status: 'running',
					executionSecretHash: await executionSecretHash(`filler-secret-${index}`),
					selectedModel: 'gpt-5.6-sol',
					reasoningEffort: 'medium',
					completionProvider: 'spikonado',
					fastMode: false,
					machineId: machine.machineId
				});

				await ctx.db.insert('runExecutionStates', { runId, completionAttemptSeq: 0 });
				filler.push(runId);
			}

			await ctx.db.patch('machines', machineDoc!._id, { runIds: filler });
		});

		await expect(t.mutation(api.subagents.createOrSend, createArgs(caller))).rejects.toThrow(
			/too many active runs/
		);
	});
});

describe('subagent tool job results', () => {
	it.each([
		'spawn',
		'released spawn',
		'legacy follow-up',
		'send',
		'send with options',
		'stop',
		'poll',
		'list',
		'released list',
		'list models',
		'released list models'
	] as const)(
		'commits and retrieves the %s payload and result through the executor lifecycle',
		async (action) => {
			const t = initConvexTest();
			const caller = await startCallerRun(t);
			const child = await createChild(t, caller);

			const followUp = { threadId: child.threadId, prompt: 'Follow-up task', yieldTimeMs: 0 };

			const metadata = { status: 'running' as const };

			const releasedMetadata = { ...metadata, lastError: null, pendingQuestions: [] };

			const snapshot = {
				...metadata,
				entries: [{ type: 'text' as const, id: 'part-1', text: 'Progress' }],
				nextCursor: 'cursor-1',
				hasMore: false
			};

			const settings = { model: child.settings.model, reasoning: child.settings.reasoning };

			const sendResult = { ...metadata, threadId: child.threadId, settings };

			const listChild = {
				threadId: child.threadId,
				parentThreadId: caller.threadId,
				status: 'running' as const
			};

			const children = [{ ...listChild, settings }];

			const releasedChildren = [{ ...listChild, lastError: null, settings: child.settings }];

			const model = {
				id: 'gpt-5.6-sol',
				reasoningEfforts: ['low', 'high'],
				defaultReasoningEffort: 'high',
				serviceTiers: ['standard', 'fast']
			};

			const models = [model];

			const releasedModels = [
				{ ...model, label: 'GPT-5.6 Sol', vendor: 'openai', supportsImages: true }
			];

			const cases = {
				spawn: {
					kind: 'spawn_subagent',
					payload: { prompt: 'Delegate work', yieldTimeMs: 0 },
					result: sendResult
				},
				'released spawn': {
					kind: 'spawn_subagent',
					payload: { prompt: 'Delegate work', yieldTimeMs: 0 },
					result: { ...releasedMetadata, threadId: child.threadId, settings: child.settings }
				},
				'legacy follow-up': { kind: 'spawn_subagent', payload: followUp, result: sendResult },
				send: {
					kind: 'control_subagent',
					payload: { ...followUp, action: 'send' },
					result: sendResult
				},
				'send with options': {
					kind: 'control_subagent',
					payload: {
						...followUp,
						action: 'send',
						yieldTimeMs: 10_000,
						model: 'gpt-5.6-sol',
						reasoning: 'high',
						fast: true,
						timeoutMs: 30_000
					},
					result: { ...sendResult, ...snapshot }
				},
				stop: {
					kind: 'control_subagent',
					payload: { threadId: child.threadId, action: 'stop', yieldTimeMs: 0 },
					result: { ...metadata, status: 'cancelled' }
				},
				poll: {
					kind: 'poll_subagent',
					payload: { threadId: child.threadId, yieldTimeMs: 0 },
					result: snapshot
				},
				list: {
					kind: 'list_subagents',
					payload: {},
					result: { children, nextCursor: null }
				},
				'released list': {
					kind: 'list_subagents',
					payload: {},
					result: {
						children: releasedChildren,
						nextCursor: null,
						hasMore: false
					}
				},
				'list models': {
					kind: 'list_subagent_models',
					payload: {},
					result: { models }
				},
				'released list models': {
					kind: 'list_subagent_models',
					payload: {},
					result: { defaultModelId: 'gpt-5.6-sol', defaultFast: false, models: releasedModels }
				}
			} as const;

			const { kind, payload, result } = cases[action];

			const job = await t.mutation(api.agentRuntime.beginToolJob, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				...toolTranscriptAssignment(caller.runId, caller.claimId),
				kind,
				payload
			});

			await expect(
				t.mutation(api.executor.complete, {
					runId: caller.runId,
					claimId: caller.claimId,
					executionSecret: caller.executionSecret,
					jobId: job.jobId,
					result
				})
			).resolves.toBe(true);
			await expect(
				t.query(api.executor.getJob, {
					runId: caller.runId,
					executionSecret: caller.executionSecret,
					jobId: job.jobId
				})
			).resolves.toMatchObject({ status: 'completed', result });
			const storedJob = await t.run((ctx) => ctx.db.get('executorJobs', job.jobId));
			expect(storedJob).toMatchObject({
				kind,
				payload
			});
			expect(storedJob?.result).toBeUndefined();
		}
	);
});

describe('subagent monitor info', () => {
	it('reports the latest run and the runs the caller thread sent', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		const child = await t.mutation(
			api.subagents.createOrSend,
			createArgs(caller, { submissionId: `subagent:${caller.runId}:job-1` })
		);

		const userRunId = await t.run((ctx) =>
			ctx.db.insert('runs', {
				threadId: child.threadId,
				userId: 'user_alice',
				submissionId: 'user-follow-up',
				status: 'completed',
				executionSecretHash: 'user-follow-up-secret',
				selectedModel: 'gpt-5.6-sol',
				reasoningEffort: 'medium',
				completionProvider: 'spikonado',
				fastMode: false
			})
		);

		expect(
			await t.mutation(api.subagents.threadMonitorInfo, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId
			})
		).toMatchObject({ runId: userRunId, callerPromptRunIds: [child.runId] });
	});
});

describe('subagents transcript pages', () => {
	async function seedChildParts(t: ConvexTestInstance, count: number, text = '') {
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await claimChildRun(t, child, childArgs.childExecutionSecret);
		await t.run(async (ctx) => {
			for (let number = 1; number < count; number++) {
				await appendTranscriptPart(ctx, {
					threadId: child.threadId,
					runId: child.runId,
					sourceKey: `prompt:${number}`,
					kind: 'prompt',
					prompt: { text: `Part ${number}${text}`, imageUploads: [] },
					work: { ranges: [] }
				});
			}
		});

		const args = {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			start: 0,
			end: count
		};

		return { caller, child, args };
	}

	it.each([undefined, 'asc', 'desc'] as const)(
		'returns at most 100 descendant parts in order %s',
		async (order) => {
			const t = initConvexTest();
			const { child, args } = await seedChildParts(t, 104);

			const page = await t.mutation(api.subagents.transcriptPartsPage, {
				...args,
				start: 1,
				end: 103,
				order
			});

			expect(page.threadId).toBe(child.threadId);
			expect(page.parts.map((part) => part.number)).toEqual(
				Array.from({ length: 100 }, (_, index) => (order === 'asc' ? index + 1 : 102 - index))
			);
		}
	);

	it.each(['asc', 'desc'] as const)(
		'resumes byte-limited descendant pages in %s order without gaps',
		async (order) => {
			const t = initConvexTest();
			const { child, args } = await seedChildParts(t, 8, 'x'.repeat(400_000));

			const measured = await t.mutation(async (ctx) => {
				const before = await ctx.meta.getTransactionMetrics();
				const result = await ctx.runMutation(api.subagents.transcriptPartsPage, { ...args, order });
				const after = await ctx.meta.getTransactionMetrics();

				return { result, bytes: after.bytesRead.used - before.bytesRead.used };
			});

			expect(measured.result.parts.length).toBeGreaterThan(0);
			expect(measured.result.parts.length).toBeLessThan(args.end);
			expect(measured.bytes).toBeGreaterThanOrEqual(1_000_000);
			expect(measured.bytes).toBeLessThan(1_500_000);
			await t.run((ctx) =>
				appendTranscriptPart(ctx, {
					threadId: child.threadId,
					runId: child.runId,
					sourceKey: 'prompt:live',
					kind: 'prompt',
					prompt: { text: 'Appended live', imageUploads: [] },
					work: { ranges: [] }
				})
			);

			let start = args.start;
			let end = args.end;
			let page = measured.result;
			const fetched: number[] = [];

			for (let attempt = 0; attempt < args.end && start < end; attempt++) {
				expect(page.parts.map((part) => part.number)).toEqual(
					Array.from({ length: page.parts.length }, (_, index) =>
						order === 'asc' ? start + index : end - 1 - index
					)
				);
				fetched.push(...page.parts.map((part) => part.number));
				expect(page.parts.length).toBeGreaterThan(0);
				const lastNumber = page.parts.at(-1)!.number;

				if (order === 'asc') start = lastNumber + 1;
				else end = lastNumber;

				if (start < end) {
					page = await t.mutation(api.subagents.transcriptPartsPage, {
						...args,
						start,
						end,
						order
					});
				}
			}

			expect(start).toBe(end);
			expect(fetched).toEqual(
				Array.from({ length: args.end }, (_, index) =>
					order === 'asc' ? index : args.end - 1 - index
				)
			);
		}
	);

	it('requires a live claim and descendant access, including for grandchild pages', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childCaller = await claimChildRun(t, child, childArgs.childExecutionSecret);
		const grandchildArgs = createArgs(childCaller);
		const grandchild = await t.mutation(api.subagents.createOrSend, grandchildArgs);
		await claimChildRun(t, grandchild, grandchildArgs.childExecutionSecret, 'grandchild-claim');
		const sibling = await createChild(t, caller);
		const unrelated = await seedOwnedThread(t);
		const foreign = await seedOwnedThread(t, 'user_bob');

		const args = {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: grandchild.threadId,
			start: 0,
			end: 1
		};

		expect(await t.mutation(api.subagents.transcriptPartsPage, args)).toMatchObject({
			threadId: grandchild.threadId,
			parts: [{ number: 0 }]
		});

		for (const threadId of [caller.threadId, unrelated.threadId, foreign.threadId]) {
			await expect(
				t.mutation(api.subagents.transcriptPartsPage, { ...args, threadId })
			).rejects.toThrow('Thread not found.');
		}

		await expect(
			t.mutation(api.subagents.transcriptPartsPage, {
				...args,
				...childCaller,
				threadId: sibling.threadId
			})
		).rejects.toThrow('Thread not found.');
		await expect(
			t.mutation(api.subagents.transcriptPartsPage, {
				...args,
				...childCaller,
				threadId: caller.threadId
			})
		).rejects.toThrow('Thread not found.');
		await expect(
			t.mutation(api.subagents.transcriptPartsPage, { ...args, executionSecret: 'wrong' })
		).rejects.toThrow('Run not found.');
		await expect(
			t.mutation(api.subagents.transcriptPartsPage, { ...args, claimId: 'stale' })
		).rejects.toMatchObject({ data: { code: 'RUN_NO_LONGER_ACTIVE' } });
		await expect(
			t.mutation(api.subagents.transcriptPartsPage, { ...args, start: -1 })
		).rejects.toThrow('Invalid transcript range.');
		await t.run(async (ctx) => {
			const execution = await ctx.db
				.query('runExecutionStates')
				.withIndex('by_runId', (q) => q.eq('runId', caller.runId))
				.unique();

			if (!execution) throw new Error('Missing fixture execution.');
			await ctx.db.patch('runExecutionStates', execution._id, { claimExpiresAt: Date.now() - 1 });
		});
		await expect(t.mutation(api.subagents.transcriptPartsPage, args)).rejects.toMatchObject({
			data: { code: 'RUN_NO_LONGER_ACTIVE' }
		});
		await t.run((ctx) =>
			ctx.db.patch('runs', caller.runId, { cancellationRequestedAt: Date.now() })
		);
		await expect(t.mutation(api.subagents.transcriptPartsPage, args)).rejects.toMatchObject({
			data: { code: 'RUN_CANCELLED' }
		});
	});
});

describe('subagents access control', () => {
	it('lets a grandparent control a grandchild but rejects siblings and unrelated threads', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);

		const grandchildArgs = createArgs(childRun);

		const grandchild = await t.mutation(api.subagents.createOrSend, grandchildArgs);

		await expect(
			t.mutation(api.subagents.snapshot, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: grandchild.threadId
			})
		).resolves.toMatchObject({ settings: grandchild.settings });

		const grandchildRun = await claimChildRun(t, grandchild, grandchildArgs.childExecutionSecret);

		await expect(
			t.mutation(api.subagents.snapshot, {
				runId: grandchildRun.runId,
				claimId: grandchildRun.claimId,
				executionSecret: grandchildRun.executionSecret,
				threadId: child.threadId
			})
		).rejects.toThrow();

		const otherCaller = await startCallerRun(t);
		await expect(
			t.mutation(api.subagents.snapshot, {
				runId: otherCaller.runId,
				claimId: otherCaller.claimId,
				executionSecret: otherCaller.executionSecret,
				threadId: grandchild.threadId
			})
		).rejects.toThrow();

		const foreign = await startCallerRun(t, 'user_bob');
		await expect(
			t.mutation(api.subagents.snapshot, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: foreign.threadId
			})
		).rejects.toThrow();
	});

	it('lists immediate children by default and requires descendant access for other parents', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const first = await createChild(t, caller);
		const second = await createChild(t, caller);

		const listing = await t.mutation(api.subagents.listChildren, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			paginationOpts: { numItems: 10, cursor: null }
		});

		expect(listing.page.map((entry) => entry.threadId).sort()).toEqual(
			[first.threadId, second.threadId].sort()
		);
		expect(listing.isDone).toBe(true);
		expect(listing.page[0].settings.model).toBe('gpt-5.6-sol');

		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);
		await expect(
			t.mutation(api.subagents.listChildren, {
				runId: childRun.runId,
				claimId: childRun.claimId,
				executionSecret: childRun.executionSecret,
				parentThreadId: caller.threadId,
				paginationOpts: { numItems: 10, cursor: null }
			})
		).rejects.toThrow();
	});

	it('rejects expired-claim reads and controls', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const child = await createChild(t, caller);

		await vi.advanceTimersByTimeAsync(RUN_CLAIM_LEASE_DURATION_MS + 1_000);

		await expect(
			t.mutation(api.subagents.snapshot, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId
			})
		).rejects.toThrow(/no longer active/);

		await expect(
			t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'stop'
			})
		).rejects.toThrow(/no longer active/);
	});
});

describe('subagents.control', () => {
	it('stops a large historical tree in batches', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);
		const grandchildArgs = createArgs(childRun);
		const grandchild = await t.mutation(api.subagents.createOrSend, grandchildArgs);
		const grandchildRun = await claimChildRun(t, grandchild, grandchildArgs.childExecutionSecret);

		for (let batch = 0; batch < 10; batch++) {
			await t.run(async (ctx) => {
				const thread = (await ctx.db.get('threadRecords', child.threadId))!;

				for (let index = 0; index < 40; index++) {
					const submissionId = `historical-${batch}-${index}`;

					const threadId = await ctx.db.insert('threadRecords', {
						userId: thread.userId,
						parentThreadId: child.threadId,
						status: 'completed',
						repositoryKey: thread.repositoryKey,
						selectedModel: thread.selectedModel,
						reasoningEffort: thread.reasoningEffort,
						completionProvider: thread.completionProvider,
						fastMode: thread.fastMode,
						lastMessageAt: Date.now() + 1
					});

					const runId = await ctx.db.insert('runs', {
						threadId,
						userId: thread.userId,
						submissionId,
						status: 'completed',
						executionSecretHash: 'historical',
						selectedModel: thread.selectedModel,
						reasoningEffort: thread.reasoningEffort,
						completionProvider: thread.completionProvider,
						fastMode: thread.fastMode,
						completedAt: Date.now()
					});

					await ctx.db.insert('runExecutionStates', { runId, completionAttemptSeq: 0 });
				}
			});
		}

		await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId });

		const spawnedDuringStop = await t.mutation(
			api.subagents.createOrSend,
			createArgs(grandchildRun)
		);

		await finishTreeCancellation(t);

		for (const run of [grandchild, spawnedDuringStop]) {
			expect(
				(await t.run((ctx) => ctx.db.get('runs', run.runId)))?.cancellationRequestedAt
			).toBeDefined();
		}
	}, 30_000);

	async function childWithPendingQuestion(
		t: ConvexTestInstance,
		timeoutMs: number | null = 60_000,
		detail?: AgentQuestionDetail
	) {
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);

		const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: child.runId,
			claimId: childRun.claimId,
			...toolTranscriptAssignment(child.runId, childRun.claimId),
			kind: 'ask_question',
			payload: { question: 'placeholder', options: [{ id: 'a', label: 'A' }] },
			executionSecret: childRun.executionSecret
		});

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId: child.runId,
			claimId: childRun.claimId,
			question: 'Pick one?',
			options: [
				{ id: 'one', label: 'One' },
				{ id: 'two', label: 'Two' }
			],
			timeoutMs,
			detail,
			executionSecret: childRun.executionSecret
		});

		return { caller, child, childRun, questionId: question.questionId };
	}

	it.each(['answer_question', 'stop'] as const)(
		'keeps a completed child with a no-expiry question visible until %s',
		async (action) => {
			const t = initConvexTest();
			const { caller, child, childRun, questionId } = await childWithPendingQuestion(t, null);

			await t.mutation(api.agentRuntime.finalizeExecutorRun, {
				runId: child.runId,
				status: 'completed',
				executionSecret: childRun.executionSecret
			});

			const target = {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId
			};

			const monitor = await t.mutation(api.subagents.threadMonitorInfo, target);

			expect(monitor.pendingQuestions).toHaveLength(1);
			expect(monitor.pendingQuestions[0]).toMatchObject({ questionId, status: 'pending' });
			expect(monitor.pendingQuestions[0]).not.toHaveProperty('timeoutAt');
			expect(monitor).toMatchObject({
				status: 'completed',
				active: true,
				pendingQuestions: [expect.objectContaining({ questionId })]
			});

			const transcript = await t.run(async (ctx) => {
				const state = await ctx.db
					.query('threadTranscriptStates')
					.withIndex('by_threadId', (q) => q.eq('threadId', child.threadId))
					.unique();

				await ctx.db.patch('threadTranscriptStates', state!._id, {
					contextSummary: 'Prior delegated work',
					contextSummaryPartCount: 1
				});

				return (await ctx.db.get('threadTranscriptStates', state!._id))!;
			});

			expect((await t.mutation(api.subagents.threadMonitorInfo, target)).transcript).toEqual({
				threadId: child.threadId,
				totalParts: transcript.totalParts,
				historyFromNumber: 1,
				contextSummary: 'Prior delegated work'
			});
			expect(
				await caller.asUser.query(api.threads.subtreeSummaryForThread, {
					threadId: caller.threadId
				})
			).toMatchObject({
				descendantsActive: true,
				descendantCount: 1
			});

			const controlled = await t.mutation(api.subagents.control, {
				...target,
				action,
				questionId,
				optionId: 'one'
			});

			if (action === 'answer_question') {
				expect(controlled.answer).toMatchObject({ optionId: 'one', optionLabel: 'One' });
				expect(controlled.continuation).toEqual({ runId: child.runId, prompt: 'One' });
			} else {
				expect(controlled.stoppedRunId).toBe(child.runId);
				expect((await t.run((ctx) => ctx.db.get('agentQuestions', questionId)))?.status).toBe(
					'cancelled'
				);
				await expect(
					t.mutation(api.subagents.control, {
						...target,
						action: 'answer_question',
						questionId,
						optionId: 'one'
					})
				).rejects.toThrow(/no longer awaiting an answer/);
			}

			expect(await t.mutation(api.subagents.threadMonitorInfo, target)).toMatchObject({
				status: 'completed',
				active: false,
				pendingQuestions: []
			});
			expect(
				await caller.asUser.query(api.threads.subtreeSummaryForThread, {
					threadId: caller.threadId
				})
			).toMatchObject({
				descendantsActive: false,
				descendantCount: 1
			});
		}
	);

	it('clears ancestor activity when the last question of a completed child times out', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const { caller, child, childRun, questionId } = await childWithPendingQuestion(t);
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			status: 'completed',
			executionSecret: childRun.executionSecret
		});

		const summary = () =>
			caller.asUser.query(api.threads.subtreeSummaryForThread, { threadId: caller.threadId });

		expect(await summary()).toMatchObject({
			workingDescendantCount: 0,
			descendantsActive: true
		});
		const question = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
		vi.setSystemTime(question!.timeoutAt!);
		await t.mutation(internal.agentQuestions.timeout, { questionId });
		expect(await summary()).toMatchObject({
			descendantCount: 1,
			workingDescendantCount: 0,
			descendantsActive: false
		});
		await t.mutation(internal.agentQuestions.timeout, { questionId });
		expect((await summary()).descendantsActive).toBe(false);
	});

	it('parent discovers and answers a child question; first answer wins', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await childWithPendingQuestion(t);

		const monitor = await t.mutation(api.subagents.threadMonitorInfo, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId
		});

		expect(monitor).toMatchObject({
			status: 'running',
			active: true,
			pendingQuestions: [expect.objectContaining({ questionId })]
		});

		await caller.asUser.mutation(api.agentQuestions.answer, {
			threadId: child.threadId,
			questionId,
			optionId: 'two'
		});

		const second = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			questionId,
			optionId: 'one'
		});

		expect(second.alreadyAnswered).toBe(true);
		expect(second.answer).toMatchObject({ optionId: 'two' });

		const stored = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
		expect(stored?.answer).toMatchObject({ optionId: 'two' });
	});

	it('agent answers first; UI sees the committed answer and cannot overwrite', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await childWithPendingQuestion(t);

		const answered = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			questionId,
			optionId: 'one'
		});

		expect(answered.answer).toMatchObject({ optionId: 'one', optionLabel: 'One' });
		expect(answered.alreadyAnswered).toBeUndefined();

		const ui = await caller.asUser.mutation(api.agentQuestions.answer, {
			threadId: child.threadId,
			questionId,
			optionId: 'two'
		});

		expect(ui.question.answer).toMatchObject({ optionId: 'one' });

		const stored = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
		expect(stored?.answer).toMatchObject({ optionId: 'one' });
	});

	it('leaves a child tool approval to the user', async () => {
		const t = initConvexTest();

		const { caller, child, questionId } = await childWithPendingQuestion(t, null, {
			type: 'approval',
			connector: 'linear',
			tool: 'create_issue',
			arguments: '{}'
		});

		await expect(
			t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question',
				questionId,
				optionId: 'allow'
			})
		).rejects.toThrow(/Only the user/);

		await expect(
			caller.asUser.mutation(api.agentQuestions.answer, {
				threadId: child.threadId,
				questionId,
				optionId: 'allow'
			})
		).resolves.toMatchObject({ question: { answer: { optionId: 'allow' } } });
	});

	it.each(['tool', 'ui', 'executor'] as const)(
		'%s stop cancels the entire descendant tree and leaves siblings running',
		async (source) => {
			vi.useFakeTimers();
			const t = initConvexTest();
			const caller = await startCallerRun(t);
			const sibling = await createChild(t, caller);
			const childArgs = createArgs(caller);
			const child = await t.mutation(api.subagents.createOrSend, childArgs);
			const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);
			const grandchildArgs = createArgs(childRun);
			const grandchild = await t.mutation(api.subagents.createOrSend, grandchildArgs);
			const grandchildRun = await claimChildRun(t, grandchild, grandchildArgs.childExecutionSecret);

			const greatGrandchild = await t.mutation(
				api.subagents.createOrSend,
				createArgs(grandchildRun)
			);

			const otherGrandchild = await t.mutation(api.subagents.createOrSend, createArgs(childRun));

			if (source === 'tool') {
				const stopped = await t.mutation(api.subagents.control, {
					runId: caller.runId,
					claimId: caller.claimId,
					executionSecret: caller.executionSecret,
					threadId: child.threadId,
					action: 'stop'
				});

				expect(stopped.stoppedRunId).toBe(child.runId);
			} else if (source === 'ui') {
				expect(
					await caller.asUser.mutation(api.agentRuntime.requestCancellation, {
						runId: child.runId
					})
				).toBe(true);
			} else {
				await t.mutation(api.agentRuntime.finalizeExecutorRun, {
					runId: child.runId,
					expectedClaimId: childRun.claimId,
					executionSecret: childRun.executionSecret,
					status: 'cancelled'
				});
			}

			await finishTreeCancellation(t);

			for (const target of [child, grandchild, greatGrandchild, otherGrandchild]) {
				expect(await t.run((ctx) => ctx.db.get('runs', target.runId))).toMatchObject({
					cancellationRequestedAt: expect.any(Number)
				});
			}

			for (const target of [caller, sibling]) {
				expect(
					(await t.run((ctx) => ctx.db.get('runs', target.runId)))?.cancellationRequestedAt
				).toBeUndefined();
			}

			await expect(
				t.mutation(api.subagents.createOrSend, createArgs(grandchildRun))
			).rejects.toThrow(/cancelled/);
			await vi.advanceTimersByTimeAsync(CANCELLATION_FORCE_AFTER_MS + 1);
			await t.finishInProgressScheduledFunctions();

			for (const target of [child, grandchild, greatGrandchild, otherGrandchild]) {
				expect((await t.run((ctx) => ctx.db.get('runs', target.runId)))?.status).toBe('cancelled');
			}
		}
	);

	it.each(['tool', 'ui'] as const)(
		'%s stop traverses completed children and cancels descendant questions',
		async (source) => {
			vi.useFakeTimers();
			const t = initConvexTest();
			const { caller, child, childRun, questionId } = await childWithPendingQuestion(t);
			const grandchildArgs = createArgs(childRun);
			const grandchild = await t.mutation(api.subagents.createOrSend, grandchildArgs);
			const grandchildRun = await claimChildRun(t, grandchild, grandchildArgs.childExecutionSecret);

			const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
				runId: grandchild.runId,
				claimId: grandchildRun.claimId,
				executionSecret: grandchildRun.executionSecret,
				...toolTranscriptAssignment(grandchild.runId, grandchildRun.claimId),
				kind: 'ask_question',
				payload: { question: 'Continue?', options: [{ id: 'yes', label: 'Yes' }] }
			});

			const descendantQuestion = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId: grandchild.runId,
				claimId: grandchildRun.claimId,
				executionSecret: grandchildRun.executionSecret,
				question: 'Continue?',
				options: [{ id: 'yes', label: 'Yes' }]
			});

			const greatGrandchild = await t.mutation(
				api.subagents.createOrSend,
				createArgs(grandchildRun)
			);

			for (const run of [childRun, grandchildRun]) {
				await t.mutation(api.agentRuntime.finalizeExecutorRun, {
					runId: run.runId,
					executionSecret: run.executionSecret,
					status: 'completed'
				});
			}

			if (source === 'tool') {
				await t.mutation(api.subagents.control, {
					runId: caller.runId,
					claimId: caller.claimId,
					executionSecret: caller.executionSecret,
					threadId: child.threadId,
					action: 'stop'
				});
			} else {
				await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId });
			}

			await finishTreeCancellation(t);

			for (const id of [questionId, descendantQuestion.questionId]) {
				expect((await t.run((ctx) => ctx.db.get('agentQuestions', id)))?.status).toBe('cancelled');
			}

			expect(
				(await t.run((ctx) => ctx.db.get('runs', greatGrandchild.runId)))?.cancellationRequestedAt
			).toBeDefined();

			for (const run of [child, grandchild]) {
				expect((await t.run((ctx) => ctx.db.get('runs', run.runId)))?.status).toBe('completed');
			}
		}
	);

	it('stopping an old child run leaves replacement descendants running', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			executionSecret: childArgs.childExecutionSecret,
			status: 'completed'
		});
		const replacementArgs = createArgs(caller, { threadId: child.threadId });
		const replacement = await t.mutation(api.subagents.createOrSend, replacementArgs);

		const replacementRun = await claimChildRun(
			t,
			replacement,
			replacementArgs.childExecutionSecret
		);

		const grandchild = await t.mutation(api.subagents.createOrSend, createArgs(replacementRun));
		expect(
			await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId })
		).toBe(false);

		for (const run of [replacement, grandchild]) {
			expect(
				(await t.run((ctx) => ctx.db.get('runs', run.runId)))?.cancellationRequestedAt
			).toBeUndefined();
		}
	});

	it('stopping an abandoned child also stops its recovery descendants', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await claimChildRun(t, child, childArgs.childExecutionSecret);
		await abandonRun(t, child.runId);

		const recovery = await insertQueuedRun(t, caller.asUser, {
			threadId: child.threadId,
			submissionId: 'recovery-stopped-tree',
			executionSecret: 'recovery-secret',
			prompt: '',
			machineId: machine.machineId,
			continuationOfRunId: child.runId,
			automaticRecovery: true
		});

		const recoveryRun = await claimChildRun(t, recovery, 'recovery-secret');
		const grandchild = await t.mutation(api.subagents.createOrSend, createArgs(recoveryRun));
		expect(
			await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId })
		).toBe(true);

		for (const run of [recovery, grandchild]) {
			expect(
				(await t.run((ctx) => ctx.db.get('runs', run.runId)))?.cancellationRequestedAt
			).toBeDefined();
		}
	});

	it('reports an abandoned child as failed and stopping it discards its recovery', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const args = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, args);
		await claimChildRun(t, child, args.childExecutionSecret);
		await abandonRun(t, child.runId);
		const queryArgs = { submissionId: args.submissionId, machineId: machine.machineId };
		expect(await caller.asUser.query(api.runRecovery.state, queryArgs)).toMatchObject({
			state: 'recover'
		});

		const target = {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId
		};

		const monitor = () => t.mutation(api.subagents.threadMonitorInfo, target);
		expect(await monitor()).toMatchObject({ status: 'failed', active: false });
		expect(
			await t.query(api.subagents.threadActivity, {
				runId: caller.runId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId
			})
		).toEqual({ status: 'failed', active: false, hasPendingQuestions: false });

		const stopArgs = { ...target, action: 'stop' as const };

		expect(await t.mutation(api.subagents.control, stopArgs)).toEqual({
			stoppedRunId: child.runId
		});
		const stopped = await t.run((ctx) => ctx.db.get('runs', child.runId));
		expect(stopped?.cancellationRequestedAt).toBeDefined();
		expect(stopped?.status).toBe('failed');
		expect(await monitor()).toMatchObject({ status: 'failed', active: false });
		await t.mutation(api.subagents.control, stopArgs);
		expect(await t.run((ctx) => ctx.db.get('runs', child.runId))).toEqual(stopped);
		expect(await caller.asUser.query(api.runRecovery.state, queryArgs)).toEqual({
			state: 'discard'
		});
		await expect(
			insertQueuedRun(t, caller.asUser, {
				threadId: child.threadId,
				submissionId: 'recovery-stopped-child',
				executionSecret: 'recovery-secret',
				prompt: '',
				machineId: machine.machineId,
				continuationOfRunId: child.runId,
				automaticRecovery: true
			})
		).rejects.toThrow('This run cannot recover automatically.');
	});

	it('observes the stopped run even after replacement work starts', async () => {
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		const credentials = {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret
		};

		const child = await createChild(t, caller);

		const stopped = await t.mutation(api.subagents.control, {
			...credentials,
			threadId: child.threadId,
			action: 'stop'
		});

		await t.run(async (ctx) => {
			await ctx.db.patch('runs', child.runId, { status: 'cancelled' });
			const state = await getRunExecutionState(ctx.db, child.runId);
			await ctx.db.patch('runExecutionStates', state!._id, { terminalJobsReconciled: true });
			await ctx.db.patch('threadRecords', child.threadId, { status: 'cancelled' });
		});
		await t.mutation(
			api.subagents.createOrSend,
			createArgs(caller, { threadId: child.threadId, prompt: 'Replacement work' })
		);
		const target = { ...credentials, threadId: child.threadId };
		expect(
			await t.mutation(api.subagents.threadMonitorInfo, {
				...target,
				targetRunId: stopped.stoppedRunId
			})
		).toMatchObject({ status: 'cancelled' });

		const activity = (targetRunId?: Id<'runs'>) =>
			t.query(api.subagents.threadActivity, {
				runId: caller.runId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				targetRunId
			});

		expect(await activity(stopped.stoppedRunId)).toMatchObject({
			status: 'cancelled',
			active: false
		});
		expect(await activity()).toMatchObject({ status: 'queued', active: true });
		expect(await t.mutation(api.subagents.threadMonitorInfo, target)).toMatchObject({
			status: 'queued'
		});
		const sibling = await createChild(t, caller);
		await expect(
			t.mutation(api.subagents.threadMonitorInfo, {
				...target,
				targetRunId: sibling.runId
			})
		).rejects.toThrow(/does not belong/);
		await expect(activity(sibling.runId)).rejects.toThrow(/does not belong/);
	});
});

describe('subagents.control delegated answer retries', () => {
	async function completedChildWithQuestion(t: ConvexTestInstance) {
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller);
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);

		const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: child.runId,
			claimId: childRun.claimId,
			...toolTranscriptAssignment(child.runId, childRun.claimId),
			kind: 'ask_question',
			payload: { question: 'placeholder', options: [{ id: 'a', label: 'A' }] },
			executionSecret: childRun.executionSecret
		});

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId: child.runId,
			claimId: childRun.claimId,
			question: 'Which region?',
			options: [
				{ id: 'east', label: 'East' },
				{ id: 'west', label: 'West' }
			],
			timeoutMs: 60_000,
			executionSecret: childRun.executionSecret
		});

		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: child.runId,
			status: 'completed',
			executionSecret: childRun.executionSecret
		});

		return { caller, child, childRun, questionId: question.questionId };
	}

	async function beginControlJob(
		t: ConvexTestInstance,
		caller: CallerRun,
		targetThreadId: Id<'threadRecords'>,
		questionId: Id<'agentQuestions'>,
		ordinal = 9
	) {
		const job = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: caller.runId,
			claimId: caller.claimId,
			...toolTranscriptAssignment(caller.runId, caller.claimId, ordinal),
			kind: 'control_subagent',
			payload: { threadId: targetThreadId, action: 'answer_question', questionId },
			executionSecret: caller.executionSecret
		});

		return job.jobId;
	}

	function controlArgs(
		caller: CallerRun,
		targetThreadId: Id<'threadRecords'>,
		questionId: Id<'agentQuestions'>,
		toolJobId: Id<'executorJobs'>,
		optionId = 'east'
	) {
		return {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: targetThreadId,
			action: 'answer_question' as const,
			toolJobId,
			questionId,
			optionId
		};
	}

	it('a committed answer is authorized only by its matching answer job', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await completedChildWithQuestion(t);
		const other = await completedChildWithQuestion(t);
		const jobId = await beginControlJob(t, caller, child.threadId, questionId);
		const args = controlArgs(caller, child.threadId, questionId, jobId);

		for (const payload of [
			{ threadId: child.threadId, prompt: 'Follow-up' },
			{ threadId: child.threadId, action: 'stop', questionId },
			{ threadId: caller.threadId, action: 'answer_question', questionId },
			{ threadId: child.threadId, action: 'answer_question', questionId: other.questionId }
		]) {
			await t.run((ctx) => ctx.db.patch('executorJobs', jobId, { payload }));
			await expect(t.mutation(api.subagents.control, args)).rejects.toThrow(
				/Invalid subagent control job/
			);
		}

		await t.run((ctx) =>
			ctx.db.patch('executorJobs', jobId, {
				payload: { threadId: child.threadId, action: 'answer_question', questionId }
			})
		);
		const result = await t.mutation(api.subagents.control, args);
		expect(result.answer).toMatchObject({ optionId: 'east', optionLabel: 'East' });
		expect(result.continuation?.prompt).toBe('East');
	});

	it('a lost-response retry under the same live claim reconstructs the committed answer', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await completedChildWithQuestion(t);
		const jobId = await beginControlJob(t, caller, child.threadId, questionId);

		const first = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			toolJobId: jobId,
			questionId,
			optionId: 'east'
		});

		expect(first.alreadyAnswered).toBeUndefined();
		expect(first.answer).toMatchObject({ optionId: 'east', optionLabel: 'East' });
		expect(first.continuation).toMatchObject({ runId: child.runId, prompt: 'East' });

		const retry = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			toolJobId: jobId,
			questionId,
			optionId: 'west'
		});

		expect(retry.alreadyAnswered).toBe(true);
		expect(retry.answer).toMatchObject({ optionId: 'east' });
		expect(retry.continuation).toEqual(first.continuation);
	});

	it.each([false, true])(
		'a restarted caller preserves the answer and recovers only accepted work (accepted: %s)',
		async (accepted) => {
			const t = initConvexTest();
			const { caller, child, questionId } = await completedChildWithQuestion(t);
			const jobId = await beginControlJob(t, caller, child.threadId, questionId);

			const controlArgs = {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question' as const,
				toolJobId: jobId,
				questionId,
				optionId: 'east'
			};

			const answered = await t.mutation(api.subagents.control, controlArgs);

			const continuationArgs = createArgs(caller, {
				threadId: child.threadId,
				prompt: answered.continuation!.prompt,
				continuationOfRunId: child.runId,
				continuationQuestionId: questionId
			});

			const queued = accepted
				? await t.mutation(api.subagents.createOrSend, continuationArgs)
				: undefined;

			const claimId = 'restarted-caller-claim';
			await t.run(async (ctx) => {
				const execution = await ctx.db
					.query('runExecutionStates')
					.withIndex('by_runId', (q) => q.eq('runId', caller.runId))
					.unique();

				await ctx.db.patch('runExecutionStates', execution!._id, { claimId });
			});

			const retry = await t.mutation(api.subagents.control, { ...controlArgs, claimId });
			expect(retry.alreadyAnswered).toBe(true);
			expect(retry.answer).toMatchObject({ optionId: 'east', optionLabel: 'East' });
			expect(retry.continuation).toBeUndefined();

			const recovered = await t.mutation(api.subagents.recoverSubmission, {
				runId: caller.runId,
				claimId,
				executionSecret: caller.executionSecret,
				submissionId: continuationArgs.submissionId,
				childExecutionSecret: continuationArgs.childExecutionSecret
			});

			if (queued) {
				expect(recovered).toMatchObject({ runId: queued.runId });
				expect(await t.run((ctx) => ctx.db.get('runs', queued.runId))).toMatchObject({
					pendingPrompt: { text: 'East' }
				});

				const duplicate = await t.mutation(api.subagents.createOrSend, {
					...continuationArgs,
					claimId
				});

				expect(duplicate).toMatchObject({ runId: queued.runId });
			} else {
				expect(recovered).toBeNull();
				await expect(
					t.mutation(api.subagents.createOrSend, { ...continuationArgs, claimId })
				).rejects.toThrow(/Question continuation is no longer available/);
			}

			const runs = await t.run((ctx) =>
				ctx.db
					.query('runs')
					.withIndex('by_threadId', (q) => q.eq('threadId', child.threadId))
					.collect()
			);

			expect(runs).toHaveLength(accepted ? 2 : 1);
		}
	);

	it('a different job id or a UI answer does not replay the continuation', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await completedChildWithQuestion(t);
		const jobId = await beginControlJob(t, caller, child.threadId, questionId);

		await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			toolJobId: jobId,
			questionId,
			optionId: 'east'
		});

		const otherJobId = await beginControlJob(t, caller, child.threadId, questionId, 10);

		const duplicate = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			toolJobId: otherJobId,
			questionId,
			optionId: 'east'
		});

		expect(duplicate.alreadyAnswered).toBe(true);
		expect(duplicate.answer).toMatchObject({ optionId: 'east' });
		expect(duplicate.continuation).toBeUndefined();

		const ui = await caller.asUser.mutation(api.agentQuestions.answer, {
			threadId: child.threadId,
			questionId,
			optionId: 'east'
		});

		expect(ui.question.answer).toMatchObject({ optionId: 'east' });
		expect(ui.continuation).toBeUndefined();
	});

	it('rolls back an answer when continuationError is set and a continuation is needed, but commits answers needing no continuation', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await completedChildWithQuestion(t);
		const jobId = await beginControlJob(t, caller, child.threadId, questionId);

		await expect(
			t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question',
				toolJobId: jobId,
				questionId,
				optionId: 'east',
				continuationError: "subagents are restricted to the parent's model (parent-model)"
			})
		).rejects.toThrow(/restricted to the parent's model/);

		const rolledBack = await t.run(async (ctx) => ctx.db.get('agentQuestions', questionId));
		expect(rolledBack?.status).toBe('pending');
		expect(rolledBack?.continuationClaim).toBeUndefined();

		const activeArgs = createArgs(caller, {
			submissionId: 'active-child',
			childExecutionSecret: 'active-secret'
		});

		const active = await t.mutation(api.subagents.createOrSend, activeArgs);
		const activeRun = await claimChildRun(t, active, activeArgs.childExecutionSecret);

		const { jobId: questionJobId } = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: active.runId,
			claimId: activeRun.claimId,
			...toolTranscriptAssignment(active.runId, activeRun.claimId),
			kind: 'ask_question',
			payload: { question: 'Still running?', options: [{ id: 'east', label: 'East' }] },
			executionSecret: activeRun.executionSecret
		});

		const activeQuestion = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId: questionJobId,
			runId: active.runId,
			claimId: activeRun.claimId,
			question: 'Still running?',
			options: [
				{ id: 'east', label: 'East' },
				{ id: 'west', label: 'West' }
			],
			timeoutMs: 60_000,
			executionSecret: activeRun.executionSecret
		});

		const activeJobId = await beginControlJob(
			t,
			caller,
			active.threadId,
			activeQuestion.questionId,
			11
		);

		const answered = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: active.threadId,
			action: 'answer_question',
			toolJobId: activeJobId,
			questionId: activeQuestion.questionId,
			optionId: 'east',
			continuationError: "subagents are restricted to the parent's model (parent-model)"
		});

		expect(answered.answer).toMatchObject({ optionId: 'east' });
		expect(answered.continuation).toBeUndefined();
	});

	it('rejects a tool job bound to another run, thread, or a non-control kind', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await completedChildWithQuestion(t);

		const otherCaller = await startCallerRun(t);
		const foreignJobId = await beginControlJob(t, otherCaller, child.threadId, questionId, 11);
		await expect(
			t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question',
				toolJobId: foreignJobId,
				questionId,
				optionId: 'east'
			})
		).rejects.toThrow(/Invalid subagent control job/);

		const execJob = await t.mutation(api.agentRuntime.beginToolJob, {
			runId: caller.runId,
			claimId: caller.claimId,
			...toolTranscriptAssignment(caller.runId, caller.claimId, 12),
			kind: 'exec_cmd',
			payload: { cmd: 'echo hi' },
			executionSecret: caller.executionSecret
		});

		await expect(
			t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question',
				toolJobId: execJob.jobId,
				questionId,
				optionId: 'east'
			})
		).rejects.toThrow(/Invalid subagent control job/);

		const stored = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
		expect(stored?.status).toBe('pending');
	});

	it('queued continuation from the answer retried with the same submission and secret creates no duplicate run or prompt', async () => {
		const t = initConvexTest();
		const { caller, child, questionId } = await completedChildWithQuestion(t);
		const jobId = await beginControlJob(t, caller, child.threadId, questionId);

		const answered = await t.mutation(api.subagents.control, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			threadId: child.threadId,
			action: 'answer_question',
			toolJobId: jobId,
			questionId,
			optionId: 'west',
			text: 'Use the west cluster'
		});

		expect(answered.continuation).toMatchObject({
			runId: child.runId,
			prompt: 'West: Use the west cluster'
		});

		const continuationArgs = createArgs(caller, {
			threadId: child.threadId,
			prompt: answered.continuation!.prompt,
			submissionId: 'continuation-submission-1',
			childExecutionSecret: 'continuation-secret-1',
			continuationOfRunId: answered.continuation!.runId,
			continuationQuestionId: questionId
		});

		const queued = await t.mutation(api.subagents.createOrSend, continuationArgs);
		expect(queued.threadId).toBe(child.threadId);
		expect(queued.continuationOfRunId).toBe(child.runId);

		const retried = await t.mutation(api.subagents.createOrSend, continuationArgs);
		expect(retried.runId).toBe(queued.runId);
		expect(retried.threadId).toBe(child.threadId);

		const runs = await t.run((ctx) =>
			ctx.db
				.query('runs')
				.withIndex('by_threadId', (q) => q.eq('threadId', child.threadId))
				.collect()
		);

		expect(runs.map((run) => run._id)).toEqual([child.runId, queued.runId]);
		expect(runs[1].pendingPrompt?.text).toBe('West: Use the west cluster');

		await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: queued.runId });
		const stoppedRetry = await t.mutation(api.subagents.createOrSend, continuationArgs);
		expect(stoppedRetry).toMatchObject({ runId: queued.runId });

		const recovered = await t.mutation(api.subagents.recoverSubmission, {
			runId: caller.runId,
			claimId: caller.claimId,
			executionSecret: caller.executionSecret,
			submissionId: continuationArgs.submissionId,
			childExecutionSecret: continuationArgs.childExecutionSecret
		});

		expect(recovered).toMatchObject({ runId: queued.runId });
		expect(
			await startRun(t, {
				runId: queued.runId,
				claimId: 'stopped-child-claim',
				executionSecret: continuationArgs.childExecutionSecret
			})
		).toMatchObject({ claimed: false });
	});

	it.each([
		{
			name: 'native control stop',
			stop: async (
				t: ConvexTestInstance,
				caller: CallerRun,
				child: { threadId: Id<'threadRecords'>; runId: Id<'runs'> }
			) => {
				await t.mutation(api.subagents.control, {
					runId: caller.runId,
					claimId: caller.claimId,
					executionSecret: caller.executionSecret,
					threadId: child.threadId,
					action: 'stop'
				});
			}
		},
		{
			name: 'UI run-bound Stop',
			stop: async (
				t: ConvexTestInstance,
				caller: CallerRun,
				child: { threadId: Id<'threadRecords'>; runId: Id<'runs'> }
			) => {
				await caller.asUser.mutation(api.agentRuntime.requestCancellation, { runId: child.runId });
			}
		}
	])(
		'stop between committed answer and queue keeps the answer but voids the continuation ($name)',
		async ({ stop }) => {
			const t = initConvexTest();
			const { caller, child, questionId } = await completedChildWithQuestion(t);
			const jobId = await beginControlJob(t, caller, child.threadId, questionId);

			const answered = await t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question',
				toolJobId: jobId,
				questionId,
				optionId: 'east'
			});

			expect(answered.continuation).toMatchObject({ runId: child.runId, prompt: 'East' });

			await stop(t, caller, child);

			const stored = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
			expect(stored?.status).toBe('answered');
			expect(stored?.answer).toMatchObject({ optionId: 'east' });

			const retry = await t.mutation(api.subagents.control, {
				runId: caller.runId,
				claimId: caller.claimId,
				executionSecret: caller.executionSecret,
				threadId: child.threadId,
				action: 'answer_question',
				toolJobId: jobId,
				questionId,
				optionId: 'east'
			});

			expect(retry.alreadyAnswered).toBe(true);
			expect(retry.answer).toMatchObject({ optionId: 'east' });
			expect(retry.continuation).toBeUndefined();

			await expect(
				t.mutation(
					api.subagents.createOrSend,
					createArgs(caller, {
						threadId: child.threadId,
						prompt: 'East',
						submissionId: 'stale-continuation-submission',
						childExecutionSecret: 'stale-continuation-secret',
						continuationOfRunId: answered.continuation!.runId,
						continuationQuestionId: questionId
					})
				)
			).rejects.toThrow(/Question continuation is no longer available/);

			const runs = await t.run(async (ctx) =>
				ctx.db
					.query('runs')
					.withIndex('by_threadId', (q) => q.eq('threadId', child.threadId))
					.collect()
			);

			expect(runs).toHaveLength(1);

			const parts = await t.run(async (ctx) =>
				ctx.db
					.query('threadTranscriptParts')
					.withIndex('by_threadId_and_number', (q) => q.eq('threadId', child.threadId))
					.collect()
			);

			expect(parts.filter((part) => part.prompt)).toHaveLength(1);
		}
	);
});

describe('subagents task deadline', () => {
	it('a task deadline also stops descendant work', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const childArgs = createArgs(caller, { timeoutMs: 30_000 });
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		const childRun = await claimChildRun(t, child, childArgs.childExecutionSecret);
		const grandchild = await t.mutation(api.subagents.createOrSend, createArgs(childRun));
		await vi.advanceTimersByTimeAsync(30_001);
		await t.finishInProgressScheduledFunctions();
		expect((await t.run((ctx) => ctx.db.get('runs', child.runId)))?.status).toBe('cancelled');
		expect(
			(await t.run((ctx) => ctx.db.get('runs', grandchild.runId)))?.cancellationRequestedAt
		).toBeDefined();
	});

	it('A completes before its deadline, B starts running, then A deadline is a no-op', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		const taskAArgs = createArgs(caller, { timeoutMs: 30_000 });
		const taskA = await t.mutation(api.subagents.createOrSend, taskAArgs);

		const runA = await claimChildRun(t, taskA, taskAArgs.childExecutionSecret);
		await t.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: taskA.runId,
			status: 'completed',
			executionSecret: runA.executionSecret
		});

		const taskBArgs = createArgs(caller, { threadId: taskA.threadId, prompt: 'Second task' });
		const taskB = await t.mutation(api.subagents.createOrSend, taskBArgs);
		await claimChildRun(t, taskB, taskBArgs.childExecutionSecret, 'claim-b');

		await vi.advanceTimersByTimeAsync(31_000);

		const [aDoc, bDoc] = await t.run(async (ctx) =>
			Promise.all([ctx.db.get('runs', taskA.runId), ctx.db.get('runs', taskB.runId)])
		);

		expect(aDoc?.status).toBe('completed');
		expect(bDoc?.status).toBe('running');
		expect(bDoc?.cancellationRequestedAt).toBeUndefined();
	});

	it('carries the task deadline into automatic recovery', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);

		const childArgs = createArgs(caller, { timeoutMs: 30_000 });
		const child = await t.mutation(api.subagents.createOrSend, childArgs);
		await claimChildRun(t, child, childArgs.childExecutionSecret);

		await abandonRun(t, child.runId);

		const recovery = await insertQueuedRun(t, caller.asUser, {
			threadId: child.threadId,
			submissionId: 'recovery-timed-child',
			executionSecret: 'recovery-secret',
			prompt: '',
			machineId: machine.machineId,
			continuationOfRunId: child.runId,
			automaticRecovery: true
		});

		await vi.advanceTimersByTimeAsync(30_001);
		expect((await t.run((ctx) => ctx.db.get('runs', recovery.runId)))?.status).toBe('cancelled');
	});

	it.each([30_000, 0])('cancels the bound execution after a %i ms timeout', async (timeoutMs) => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const caller = await startCallerRun(t);
		const timed = await t.mutation(api.subagents.createOrSend, createArgs(caller, { timeoutMs }));
		const deadlineMs = Math.max(1, timeoutMs);

		await vi.advanceTimersByTimeAsync(deadlineMs - 1);
		expect((await t.run((ctx) => ctx.db.get('runs', timed.runId)))?.status).toBe('queued');

		await vi.advanceTimersByTimeAsync(2);
		const expired = await t.run((ctx) => ctx.db.get('runs', timed.runId));
		expect(expired?.status).toBe('cancelled');
		expect(expired?.lastError).toMatch(/deadline/);
	});
});
