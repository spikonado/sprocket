import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { actionablePendingQuestionsForThread } from '@convex/lib/agentQuestions';
import {
	changeThreadActivity,
	registerChildThread,
	subtreeSummary
} from '@convex/lib/threadHierarchy';
import { recordToolTranscript } from '@convex/lib/transcriptWrites';
import { toolSourceKey } from '@convex/lib/transcriptParts';
import {
	type ConvexTestInstance,
	createQueuedRun,
	finishDueScheduledFunctions,
	initConvexTest,
	insertQueuedRun,
	readTranscriptState,
	seedOwnedThread,
	seedThreadRecord,
	startRun
} from './test.setup';

beforeEach(() => vi.useFakeTimers());

afterEach(() => vi.useRealTimers());

async function createStartedRun(
	t: ConvexTestInstance,
	asUser: Parameters<typeof createQueuedRun>[1],
	threadId: Id<'threadRecords'>,
	submissionId: string,
	executionSecret: string,
	prompt?: string
) {
	const created = await createQueuedRun(t, asUser, threadId, submissionId, executionSecret, prompt);
	await startRun(t, { runId: created.runId, executionSecret, claimId: `${submissionId}-claim` });

	return created;
}

async function seedJobs(
	t: ConvexTestInstance,
	runId: Id<'runs'>,
	count: number,
	largeOutput: boolean
) {
	const jobs: Doc<'executorJobs'>[] = [];

	for (let index = 0; index < count; index++) {
		jobs.push(
			await t.run(async (ctx) => {
				const run = (await ctx.db.get('runs', runId))!;
				const settled = index % 3 !== 0;

				const jobId = await ctx.db.insert('executorJobs', {
					threadId: run.threadId,
					runId,
					kind: 'exec_command',
					payload: { cmd: 'true' },
					status: settled ? 'completed' : 'claimed',
					enqueuedAt: 1,
					completedAt: settled ? 2 : undefined,
					result: settled
						? {
								output: largeOutput ? 'x'.repeat(950_000) : `output-${index}`,
								exitCode: 0,
								success: true,
								running: false,
								timedOut: false,
								completeLogPath: '/output.log',
								eventsPath: '/events.jsonl'
							}
						: undefined,
					sequence: index * 3,
					toolInvocationId: `${runId}:${index}`,
					sectionKey: `section:${runId}:${index}`,
					sectionOrdinal: index
				});

				const job = (await ctx.db.get('executorJobs', jobId))!;

				if (settled && index % 2 === 0) {
					await recordToolTranscript(ctx, {
						threadId: run.threadId,
						runId,
						job
					});
				}

				return job;
			})
		);
	}

	return jobs;
}

async function expectCleanedJobs(t: ConvexTestInstance, jobs: Doc<'executorJobs'>[]) {
	for (const job of jobs) {
		await t.run(async (ctx) => {
			const persisted = await ctx.db.get('executorJobs', job._id);
			expect(persisted?.status).toBe(job.status === 'claimed' ? 'cancelled' : job.status);
			expect(persisted).not.toHaveProperty('payload');
			expect(persisted).not.toHaveProperty('result');

			const part = await ctx.db
				.query('threadTranscriptParts')
				.withIndex('by_threadId_and_sourceKey', (q) =>
					q
						.eq('threadId', job.threadId)
						.eq('sourceKey', toolSourceKey(job.toolInvocationId, 'finished'))
				)
				.unique();

			expect(part?.tool).toMatchObject({
				toolInvocationId: job.toolInvocationId,
				status: persisted?.status
			});

			if (job.status === 'completed') expect(part?.tool?.output).toEqual(job.result);
		});
	}
}

describe('bounded terminal cleanup', { timeout: 30_000 }, () => {
	it('force-cancels a large history and resumes transcript retries in fresh transactions', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const { runId } = await createStartedRun(t, asUser, threadId, 'large-run', 'secret');
		const jobs = await seedJobs(t, runId, 35, true);
		await t.run((ctx) => ctx.db.patch('runs', runId, { cancellationRequestedAt: Date.now() }));

		expect(await t.mutation(internal.runLifecycle.forceCancelRun, { runId })).toBe(true);
		const run = await t.run((ctx) => ctx.db.get('runs', runId));
		expect(run?.status).toBe('cancelled');
		expect((await readTranscriptState(asUser, threadId)).totalParts).toBeLessThan(jobs.length + 1);

		await t.finishAllScheduledFunctions(vi.runAllTimers);
		await expectCleanedJobs(t, jobs);
		expect((await readTranscriptState(asUser, threadId)).totalParts).toBe(jobs.length + 1);

		expect(
			await asUser.run((ctx) =>
				ctx.runMutation(
					api.agentRuntime.finalizeExecutorRun,
					{ runId, executionSecret: 'secret', status: 'cancelled' },
					{ transactionLimits: { functionsScheduled: 0 } }
				)
			)
		).toEqual({ accepted: true, outcome: { status: 'cancelled', error: null } });
		expect((await readTranscriptState(asUser, threadId)).totalParts).toBe(jobs.length + 1);
	});

	it('registers a replacement machine atomically even when its runs have large histories', async () => {
		const t = initConvexTest();
		const { asUser, subject } = await seedOwnedThread(t);

		const machine = {
			machineId: 'large-machine',
			friendlyName: 'Workshop',
			platform: 'linux',
			platformVersion: '6.12',
			architecture: 'x86_64',
			hostname: 'workbench',
			appVersion: '0.3.2'
		};

		await asUser.mutation(api.machines.registerProcess, { ...machine, processId: 'old-process' });
		const runIds: Id<'runs'>[] = [];
		const jobs: Doc<'executorJobs'>[] = [];

		for (let index = 0; index < 3; index++) {
			const threadId = await seedThreadRecord(t, subject, 'alpha');

			const { runId } = await insertQueuedRun(t, asUser, {
				threadId,
				submissionId: `machine-run-${index}`,
				executionSecret: `secret-${index}`,
				prompt: 'Work',
				machineId: machine.machineId
			});

			runIds.push(runId);
			jobs.push(...(await seedJobs(t, runId, 17, true)));
		}

		vi.setSystemTime(Date.now() + 90_001);
		expect(
			await asUser.mutation(api.machines.registerProcess, { ...machine, processId: 'new-process' })
		).toMatchObject({ status: 'registered' });

		for (const runId of runIds) {
			expect(await t.run((ctx) => ctx.db.get('runs', runId))).toMatchObject({
				status: 'failed',
				lastError: 'The machine stopped responding before this run finished.'
			});
		}

		expect(await t.run((ctx) => ctx.db.query('machines').unique())).toMatchObject({
			runIds: [],
			processId: 'new-process'
		});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		await expectCleanedJobs(t, jobs);
	});

	it('preserves answers submitted before deferred question cleanup runs', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const { runId } = await createQueuedRun(t, asUser, threadId, 'early-answer-run', 'secret');
		const [job] = await seedJobs(t, runId, 1, false);

		const questionIds = await t.run(async (ctx) => {
			const ids: Id<'agentQuestions'>[] = [];

			for (let index = 0; index < 35; index++) {
				ids.push(
					await ctx.db.insert('agentQuestions', {
						threadId,
						runId,
						jobId: job._id,
						question: `Question ${index}?`,
						options: [{ id: 'yes', label: `Answer ${index}` }],
						status: 'pending',
						timeoutAt: Date.now() + 60_000,
						sequence: index
					})
				);
			}

			return ids;
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			executionSecret: 'secret',
			status: 'failed'
		});

		for (const questionId of questionIds.slice(0, -1)) {
			await asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId,
				optionId: 'yes'
			});
		}

		const result = await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: questionIds.at(-1)!,
			optionId: 'yes'
		});

		expect(result.continuation).toMatchObject({
			runId,
			prompt: expect.stringContaining('Answer 34')
		});

		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const questions = await t.run((ctx) => ctx.db.query('agentQuestions').collect());

		for (const question of questions) {
			expect(question).toMatchObject({ status: 'answered', requiresContinuation: true });
		}
	});

	it('keeps a newer run question answerable while cancelled questions await cleanup', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const { runId } = await createQueuedRun(t, asUser, threadId, 'old-questions', 'old-secret');
		const jobs = await seedJobs(t, runId, 35, false);
		await t.run(async (ctx) => {
			for (let sequence = 0; sequence < 35; sequence++) {
				await ctx.db.insert('agentQuestions', {
					threadId,
					runId,
					jobId: jobs[0]._id,
					question: 'Old question?',
					options: [{ id: 'yes', label: 'Yes' }],
					status: 'pending',
					timeoutAt: Date.now() + 60_000,
					sequence
				});
			}
		});
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			executionSecret: 'old-secret',
			status: 'cancelled'
		});
		await finishDueScheduledFunctions(t);
		const next = await createQueuedRun(t, asUser, threadId, 'new-question', 'new-secret');
		const [job] = await seedJobs(t, next.runId, 1, false);

		const questionId = await t.run((ctx) =>
			ctx.db.insert('agentQuestions', {
				threadId,
				runId: next.runId,
				jobId: job._id,
				question: 'New question?',
				options: [{ id: 'yes', label: 'Yes' }],
				status: 'pending',
				timeoutAt: Date.now() + 60_000,
				sequence: 35
			})
		);

		expect(await asUser.query(api.agentQuestions.headPendingForThread, { threadId })).toMatchObject(
			{ questionId }
		);
		expect(
			await t.run(async (ctx) =>
				(await actionablePendingQuestionsForThread(ctx.db, threadId)).map(
					(question) => question._id
				)
			)
		).toEqual([questionId]);
		expect(
			await asUser.mutation(api.agentQuestions.answer, { threadId, questionId, optionId: 'yes' })
		).toMatchObject({ question: { status: 'answered' } });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	it('settles a root immediately after child cancellation while job cleanup is deferred', async () => {
		const t = initConvexTest();
		const { asUser, threadId: rootId, subject, repositoryKey } = await seedOwnedThread(t);
		const threadId = await seedThreadRecord(t, subject, repositoryKey);
		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', threadId, { parentThreadId: rootId });
			await registerChildThread(ctx, (await ctx.db.get('threadRecords', threadId))!);
		});
		const { runId } = await createQueuedRun(t, asUser, threadId, 'child-cleanup', 'child-secret');
		const jobs = await seedJobs(t, runId, 35, false);
		await t.run((ctx) =>
			changeThreadActivity(ctx, threadId, async () => {
				for (let sequence = 0; sequence < 35; sequence++) {
					await ctx.db.insert('agentQuestions', {
						threadId,
						runId,
						jobId: jobs[0]._id,
						question: 'Child question?',
						options: [{ id: 'yes', label: 'Yes' }],
						status: 'pending',
						timeoutAt: Date.now() + 60_000,
						sequence
					});
				}
			})
		);

		const rootSummary = () =>
			t.run(async (ctx) => subtreeSummary(ctx.db, (await ctx.db.get('threadRecords', rootId))!));

		expect(await rootSummary()).toMatchObject({ descendantCount: 1, anyActive: true });

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			executionSecret: 'child-secret',
			status: 'cancelled'
		});
		expect(await t.run((ctx) => ctx.db.query('agentQuestions').first())).toMatchObject({
			status: 'cancelled'
		});
		expect(await rootSummary()).toMatchObject({ descendantCount: 1, anyActive: false });
		await asUser.mutation(api.threads.settle, { threadId: rootId });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await rootSummary()).toMatchObject({ descendantCount: 1, anyActive: false });
		expect(await t.run((ctx) => ctx.db.get('threadRecords', rootId))).toMatchObject({
			archivedAt: expect.any(Number)
		});
	});
});
