import { describe, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Infer } from 'convex/values';
import type { vCommandExecResult } from '@convex/lib/validators';
import {
	beginToolJobHandler,
	getContextHandler,
	isFinishedHandler,
	registerCompletionAttemptHandler,
	renewClaimHandler,
	startHandler
} from '@convex/agentRuntime';
import { selectedThreadLifecycleHandler } from '@convex/chat';
import { completeHandler, failHandler, getJobHandler } from '@convex/executor';
import { getRunWithExecution, patchRunExecution } from '@convex/lib/runExecution';
import { registerChildThread } from '@convex/lib/threadHierarchy';
import {
	createQueuedRun,
	initConvexTest,
	readTranscriptRange,
	seedOwnedThread,
	toolTranscriptAssignment
} from './test.setup';

async function startedRun(depth = 0) {
	const t = initConvexTest();
	const { asUser, threadId } = await seedOwnedThread(t);
	let descendantId = threadId;

	for (let level = 0; level < depth; level += 1) {
		const parent = await seedOwnedThread(t);
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', descendantId, { parentThreadId: parent.threadId });
			await registerChildThread(ctx, (await ctx.db.get('threadRecords', descendantId))!);
		});
		descendantId = parent.threadId;
	}

	const executionSecret = 'execution-state-secret';
	const { runId } = await createQueuedRun(t, asUser, threadId, 'execution-state', executionSecret);
	const auth = { runId, executionSecret, claimId: 'execution-claim' };
	await asUser.mutation(api.agentRuntime.start, auth);

	return { t, asUser, threadId, auth };
}

describe('run execution state', () => {
	it('keeps released list_threads results readable after the tier migration', async () => {
		const { asUser, threadId, auth } = await startedRun();

		const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
			...auth,
			...toolTranscriptAssignment(auth.runId, auth.claimId),
			kind: 'list_threads',
			payload: {}
		});

		const result = {
			threads: [
				{
					threadId,
					status: 'running' as const,
					repositoryKey: 'github.com/acme/robot',
					lastMessageAt: '2026-12-03T00:00:00Z',
					settled: false,
					descendantCount: 0,
					settings: {
						model: 'gpt-6.1-sol',
						reasoning: 'high' as const,
						fast: true,
						completionProvider: 'openai' as const
					}
				}
			],
			nextCursor: null
		};

		expect(await asUser.mutation(api.executor.complete, { ...auth, jobId, result })).toBe(true);

		const job = await asUser.query(api.executor.getJob, {
			runId: auth.runId,
			executionSecret: auth.executionSecret,
			jobId
		});

		expect(job?.result).toEqual(result);
	});

	it.each([1, 2])(
		'preserves ordinary tools while excluding payment jobs at depth %i',
		async (depth) => {
			const { t, asUser, auth } = await startedRun(depth);

			const paymentCalls = [
				{ kind: 'card_checkout', payload: { amount: '1.00', currency: 'usd', payButton: '@e1' } },
				{ kind: 'poll_checkout', payload: { purchaseId: 'purchase' } },
				{ kind: 'report_order', payload: { purchaseId: 'purchase', orderNumber: '1' } }
			] as const;

			for (const call of paymentCalls) {
				await expect(
					asUser.mutation(api.agentRuntime.beginToolJob, {
						...auth,
						...toolTranscriptAssignment(auth.runId, auth.claimId),
						...call
					})
				).rejects.toThrow('Payment tools are not available to subagents.');
			}

			const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
				...auth,
				...toolTranscriptAssignment(auth.runId, auth.claimId),
				kind: 'exec_cmd',
				payload: { cmd: 'true' }
			});

			expect(await t.run((ctx) => ctx.db.query('executorJobs').collect())).toEqual([
				expect.objectContaining({ _id: jobId, kind: 'exec_cmd' })
			]);
		}
	);

	it('keeps root payment tools available', async () => {
		const { asUser, auth } = await startedRun();

		const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
			...auth,
			...toolTranscriptAssignment(auth.runId, auth.claimId),
			kind: 'report_order',
			payload: { purchaseId: 'purchase', orderNumber: '1' }
		});

		expect(
			(
				await asUser.query(api.executor.getJob, {
					runId: auth.runId,
					executionSecret: auth.executionSecret,
					jobId
				})
			)?.status
		).toBe('claimed');
	});

	it('tells released agents that mandate tools moved to Agentcard', async () => {
		const { asUser, auth } = await startedRun();

		await expect(
			asUser.mutation(api.agentRuntime.beginToolJob, {
				...auth,
				...toolTranscriptAssignment(auth.runId, auth.claimId),
				kind: 'mandate_list',
				payload: {}
			})
		).rejects.toThrow('Payments moved to Agentcard.');
	});

	it.each([
		{ kind: 'exec_cmd' as const, running: false },
		{ kind: 'exec_cmd' as const, running: true },
		{ kind: 'control_cmd' as const, running: false },
		{ kind: 'control_cmd' as const, running: true },
		{ kind: 'poll_cmd' as const, running: false },
		{ kind: 'poll_cmd' as const, running: true }
	])('records $kind results with running=$running', async ({ kind, running }) => {
		const { t, asUser, threadId, auth } = await startedRun();
		const callId = 'command-call';

		const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
			...auth,
			...toolTranscriptAssignment(auth.runId, auth.claimId),
			kind,
			callId,
			payload:
				kind === 'exec_cmd'
					? { cmd: 'echo ok' }
					: kind === 'control_cmd'
						? { sessionId: '1', action: 'write' as const, chars: 'yes\n' }
						: { sessionId: '1' }
		});

		const output: Infer<typeof vCommandExecResult> = {
			running,
			completeLogPath: '/transcripts/command/output.log'
		};

		if (!running)
			Object.assign(output, { exitCode: 0, success: true, timedOut: false, output: 'ok\n' });

		if (kind === 'exec_cmd' && running) output.sessionId = '1';

		const result = kind === 'exec_cmd' ? output : { ...output, command: 'echo ok', workdir: '/' };

		expect(await asUser.mutation(api.executor.complete, { ...auth, jobId, result })).toBe(true);
		expect(
			await asUser.query(api.executor.getJob, {
				runId: auth.runId,
				executionSecret: auth.executionSecret,
				jobId
			})
		).toEqual({
			jobId,
			status: 'completed',
			result,
			part: expect.objectContaining({
				kind: 'tool',
				tool: expect.objectContaining({ callId, name: kind, status: 'completed', output: result })
			})
		});
		await t.run(async (ctx) => {
			expect((await getRunWithExecution(ctx.db, auth.runId))?.activeJobId).toBeUndefined();
		});

		const { parts } = await readTranscriptRange(asUser, threadId, 0, 3);

		expect(parts.filter((part) => part.kind === 'tool').map((part) => part.tool)).toEqual([
			expect.objectContaining({ callId, name: kind, status: 'started' }),
			expect.objectContaining({ callId, name: kind, status: 'completed', output: result })
		]);
	});

	it('accepts command results from executors', async () => {
		const { asUser, auth } = await startedRun();

		const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
			...auth,
			...toolTranscriptAssignment(auth.runId, auth.claimId),
			kind: 'exec_cmd',
			payload: { cmd: 'echo ok' }
		});

		const result = {
			output: 'ok\n',
			exitCode: 0,
			success: true,
			running: false,
			timedOut: false,
			completeLogPath: '/transcripts/command/output.log',
			eventsPath: '/transcripts/command/events.jsonl'
		};

		expect(await asUser.mutation(api.executor.complete, { ...auth, jobId, result })).toBe(true);
		expect(
			await asUser.query(api.executor.getJob, {
				runId: auth.runId,
				executionSecret: auth.executionSecret,
				jobId
			})
		).toEqual({
			jobId,
			status: 'completed',
			result,
			part: expect.objectContaining({
				kind: 'tool',
				tool: expect.objectContaining({ name: 'exec_cmd', status: 'completed', output: result })
			})
		});
	});

	it('does not write subscribed run or thread records during execution updates', async () => {
		const { t, asUser, threadId, auth } = await startedRun();
		await t.run(async (ctx) => {
			const patch = vi.spyOn(ctx.db, 'patch');
			await startHandler(ctx, auth);
			await renewClaimHandler(ctx, auth);
			await registerCompletionAttemptHandler(ctx, { ...auth, attemptSeq: 1 });

			const first = await beginToolJobHandler(ctx, {
				...auth,
				...toolTranscriptAssignment(auth.runId, auth.claimId, 1, 1),
				kind: 'exec_cmd',
				payload: { cmd: 'true' }
			});

			const second = await beginToolJobHandler(ctx, {
				...auth,
				...toolTranscriptAssignment(auth.runId, auth.claimId, 2, 1),
				kind: 'exec_cmd',
				payload: { cmd: 'false' }
			});

			expect(
				await completeHandler(ctx, {
					...auth,
					jobId: first.jobId,
					result: {
						output: '',
						exitCode: 0,
						success: true,
						running: false,
						timedOut: false,
						completeLogPath: '/transcripts/command/output.log',
						eventsPath: '/transcripts/command/events.jsonl'
					}
				})
			).toBe(true);
			expect((await getRunWithExecution(ctx.db, auth.runId))?.activeJobId).toBe(second.jobId);
			expect(
				await failHandler(ctx, {
					...auth,
					jobId: second.jobId,
					error: 'failed'
				})
			).toBe(true);
			await registerCompletionAttemptHandler(ctx, { ...auth, attemptSeq: 2 });
			expect((await getRunWithExecution(ctx.db, auth.runId))?.activeJobId).toBeUndefined();
			expect(
				patch.mock.calls.some(([table]) => table === 'runs' || table === 'threadRecords')
			).toBe(false);
			expect((await ctx.db.get('runs', auth.runId))?.status).toBe('running');
			expect((await ctx.db.get('threadRecords', threadId))?.status).toBe('running');
		});

		const queryArgs = { runId: auth.runId, executionSecret: auth.executionSecret };
		expect(await asUser.query(api.agentRuntime.isFinished, queryArgs)).toBe(false);
		await asUser.mutation(api.agentRuntime.requestCancellation, { runId: auth.runId });
		expect(await asUser.query(api.agentRuntime.isFinished, queryArgs)).toBe(true);
		expect((await asUser.query(api.chat.selectedThreadLifecycle, { threadId })).phase).toBe(
			'cancellation_requested'
		);
		await expect(
			asUser.query(api.agentRuntime.isFinished, {
				...queryArgs,
				executionSecret: 'wrong-secret'
			})
		).rejects.toThrow('Run not found.');
	});

	it('keeps cancellation, lifecycle, and job subscriptions off execution state', async () => {
		const { asUser, threadId, auth } = await startedRun();

		const { jobId } = await asUser.mutation(api.agentRuntime.beginToolJob, {
			...auth,
			...toolTranscriptAssignment(auth.runId, auth.claimId),
			kind: 'exec_cmd',
			payload: { cmd: 'true' }
		});

		await asUser.run(async (ctx) => {
			const query = vi.spyOn(ctx.db, 'query');
			const get = vi.spyOn(ctx.db, 'get');
			expect(await isFinishedHandler(ctx, auth)).toBe(false);
			const context = await getContextHandler(ctx, auth);
			expect(context.run._id).toBe(auth.runId);
			expect(Object.keys(context.run).sort()).toEqual([
				'_id',
				'completionProvider',
				'continuationOfRunId',
				'fastMode',
				'parentThreadId',
				'reasoningEffort',
				'repositoryKey',
				'selectedModel',
				'serviceTier',
				'startedAt',
				'threadId',
				'userId'
			]);
			expect(
				(
					await selectedThreadLifecycleHandler(ctx, {
						threadId
					})
				).phase
			).toBe('running');
			expect((await getJobHandler(ctx, { ...auth, jobId }))?.status).toBe('claimed');
			expect(query.mock.calls.some(([table]) => table === 'runExecutionStates')).toBe(false);
			expect(get.mock.calls.some(([table]) => table === 'runExecutionStates')).toBe(false);
		});
	});

	it('fails instead of recreating a missing execution state', async () => {
		const { t, auth } = await startedRun();
		await t.run(async (ctx) => {
			const state = await ctx.db
				.query('runExecutionStates')
				.withIndex('by_runId', (query) => query.eq('runId', auth.runId))
				.unique();

			if (!state) throw new Error('Missing execution state fixture.');
			await ctx.db.delete('runExecutionStates', state._id);

			await expect(getRunWithExecution(ctx.db, auth.runId)).rejects.toThrow(
				'Run execution state not found.'
			);
			await expect(patchRunExecution(ctx, auth.runId, { completionAttemptSeq: 2 })).rejects.toThrow(
				'Run execution state not found.'
			);
		});
	});
});
