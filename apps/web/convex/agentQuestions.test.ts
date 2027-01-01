import { describe, expect, it, vi } from 'vitest';

import { api } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import {
	createQueuedRun,
	initConvexTest,
	insertDraftFile,
	seedOwnedThread,
	toolTranscriptAssignment
} from '@convex/test.setup';

async function startRun(
	t: ReturnType<typeof initConvexTest>,
	threadId: Id<'threadRecords'>,
	timeoutMs?: number | null
) {
	const asUser = t.withIdentity({ subject: 'user_alice' });
	const executionSecret = 'question-secret';

	const created = await createQueuedRun(
		t,
		asUser,
		threadId,
		`sub-question-${Math.random()}`,
		executionSecret,
		'Need a choice'
	);

	const claimId = 'claim-question';
	await t.mutation(api.agentRuntime.start, {
		runId: created.runId,
		claimId,
		executionSecret
	});

	const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
		runId: created.runId,
		claimId,
		...toolTranscriptAssignment(created.runId, claimId),
		kind: 'ask_question',
		payload: {
			question: 'placeholder',
			options: [{ id: 'a', label: 'A' }],
			timeoutMs
		},
		executionSecret
	});

	return { asUser, executionSecret, claimId, runId: created.runId, jobId };
}

describe('agentQuestions', () => {
	it('attaches the question to the job the agent passes', async () => {
		const t = initConvexTest();
		const { threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		await t.mutation(api.agentRuntime.beginToolJob, {
			runId,
			claimId,
			...toolTranscriptAssignment(runId, claimId, 2),
			kind: 'ask_question',
			payload: { question: 'other', options: [{ id: 'b', label: 'B' }] },
			executionSecret
		});

		const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			runId,
			claimId,
			jobId,
			question: 'Which one?',
			options: [{ id: 'a', label: 'A' }],
			executionSecret
		});

		expect((await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.jobId).toBe(
			jobId
		);
	});

	it('serves a question to later runs in the same thread only', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const first = await startRun(t, threadId);

		const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId: first.jobId,
			runId: first.runId,
			claimId: first.claimId,
			question: 'Which board?',
			options: [{ id: 'esp32', label: 'ESP32' }],
			executionSecret: first.executionSecret
		});

		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: created.questionId,
			optionId: 'esp32'
		});
		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId: first.runId,
			status: 'completed',
			executionSecret: first.executionSecret
		});

		const later = await createQueuedRun(t, asUser, threadId, 'later', 'later-secret', 'Next');
		const otherThread = await startRun(t, (await seedOwnedThread(t, 'user_alice')).threadId);

		await expect(
			t.query(api.agentQuestions.getForExecutor, {
				runId: later.runId,
				questionId: created.questionId,
				executionSecret: 'later-secret'
			})
		).resolves.toMatchObject({ status: 'answered', answer: { optionId: 'esp32' } });
		await expect(
			t.query(api.agentQuestions.getForExecutor, {
				runId: otherThread.runId,
				questionId: created.questionId,
				executionSecret: otherThread.executionSecret
			})
		).resolves.toBeNull();
	});

	it('keeps a timed question after the run finishes so the answer can continue', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Which database?',
			options: [{ id: 'postgres', label: 'PostgreSQL' }],
			timeoutMs: 1_000,
			executionSecret
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'failed',
			lastError: 'Stopped before receiving the answer.',
			executionSecret
		});

		await t.finishAllScheduledFunctions(() => {
			vi.advanceTimersByTime(2_000);
		});

		const stored = await t.run((ctx) => ctx.db.get('agentQuestions', question.questionId));

		expect(stored?.status).toBe('pending');
		await expect(
			asUser.query(api.agentQuestions.headPendingForThread, { threadId })
		).resolves.toMatchObject({
			questionId: question.questionId,
			status: 'pending'
		});

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: question.questionId,
				optionId: 'postgres'
			})
		).resolves.toMatchObject({
			continuation: {
				runId,
				prompt: 'PostgreSQL'
			}
		});

		vi.useRealTimers();
	});

	it('uses the answer as the continuation prompt for one terminal question', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);
		const fileId = await t.run((ctx) => insertDraftFile(ctx, subject));

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Which database?',
			options: [{ id: 'postgres', label: 'PostgreSQL' }],
			executionSecret
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'failed',
			lastError: 'Stopped before receiving the answer.',
			executionSecret
		});

		const first = await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: question.questionId,
			optionId: 'postgres',
			text: 'Use the existing container',
			fileIds: [fileId]
		});

		const attachments = [
			{ name: 'robot.png', mediaType: 'image/png', size: 5, fileId, storageId: fileId }
		];

		expect(first).toMatchObject({
			continuation: {
				runId,
				prompt: 'PostgreSQL: Use the existing container',
				attachments
			}
		});
		expect(await t.run((ctx) => ctx.db.get('files', fileId))).toMatchObject({ threadId });

		const retry = await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: question.questionId,
			optionId: 'mysql'
		});

		expect(retry.question.answer).toMatchObject({
			optionId: 'postgres',
			optionLabel: 'PostgreSQL',
			text: 'Use the existing container',
			attachments
		});
		expect(retry.continuation).toMatchObject({
			runId,
			prompt: 'PostgreSQL: Use the existing container'
		});
	});

	it('does not repeat answers consumed before the run finished', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const consumed = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Which database?',
			options: [{ id: 'postgres', label: 'PostgreSQL' }],
			executionSecret
		});

		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: consumed.questionId,
			optionId: 'postgres'
		});

		const pending = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Where should I deploy it?',
			options: [{ id: 'fly', label: 'Fly.io' }],
			executionSecret
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'completed',
			executionSecret
		});

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: pending.questionId,
				optionId: 'fly'
			})
		).resolves.toMatchObject({
			continuation: {
				runId,
				prompt: 'Fly.io'
			}
		});
	});

	it('keeps pending questions after completion and aggregates their answers', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);
		const fileId = await t.run((ctx) => insertDraftFile(ctx, subject));

		const first = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'First open question?',
			options: [{ id: 'yes', label: 'Yes' }],
			executionSecret
		});

		const second = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Second open question?',
			options: [{ id: 'ship', label: 'Ship it' }],
			executionSecret
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'completed',
			executionSecret
		});

		await expect(
			asUser.query(api.agentQuestions.headPendingForThread, { threadId })
		).resolves.toMatchObject({
			questionId: first.questionId,
			status: 'pending'
		});

		const firstAnswer = await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: first.questionId,
			optionId: 'yes',
			fileIds: [fileId]
		});

		expect(firstAnswer).toMatchObject({
			question: {
				status: 'answered',
				answer: { optionId: 'yes', optionLabel: 'Yes' }
			}
		});
		expect(firstAnswer).not.toHaveProperty('continuation');
		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: second.questionId,
				optionId: 'ship',
				text: 'include the release notes',
				fileIds: [fileId]
			})
		).resolves.toMatchObject({
			question: {
				status: 'answered',
				answer: {
					optionId: 'ship',
					optionLabel: 'Ship it',
					text: 'include the release notes'
				}
			},
			continuation: {
				runId,
				prompt:
					'Answers to your questions:\n\n1. First open question?\n   Yes\n\n2. Second open question?\n   Ship it: include the release notes',
				attachments: [expect.objectContaining({ fileId })]
			}
		});
	});

	it('keeps a pending head answerable until its timeout mutation runs', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-26T12:00:00.000Z'));
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const overdue = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Overdue?',
			options: [{ id: 'old', label: 'Old' }],
			timeoutMs: 1_000,
			executionSecret
		});

		const next = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Still live?',
			options: [{ id: 'new', label: 'New' }],
			timeoutMs: 60_000,
			executionSecret
		});

		vi.setSystemTime(new Date('2026-07-26T12:00:02.000Z'));

		expect(
			(await asUser.query(api.agentQuestions.headPendingForThread, { threadId }))?.questionId
		).toBe(overdue.questionId);

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: overdue.questionId,
				optionId: 'old'
			})
		).resolves.toMatchObject({
			question: {
				status: 'answered',
				answer: { optionId: 'old', optionLabel: 'Old' }
			}
		});

		expect(
			(await asUser.query(api.agentQuestions.headPendingForThread, { threadId }))?.questionId
		).toBe(next.questionId);

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: next.questionId,
				optionId: 'new'
			})
		).resolves.toMatchObject({
			question: {
				status: 'answered',
				answer: { optionId: 'new', optionLabel: 'New' }
			}
		});
		vi.useRealTimers();
	});

	it('does not start a follow-up when retrying an answer or skip the run already used', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const ask = (question: string) =>
			t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question,
				options: [{ id: 'a', label: 'A' }],
				executionSecret
			});

		const answered = await ask('Choose?');
		const skipped = await ask('Skip me?');

		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: answered.questionId,
			optionId: 'a'
		});
		await asUser.mutation(api.agentQuestions.skip, {
			threadId,
			questionId: skipped.questionId
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'completed',
			executionSecret
		});

		const answerRetry = await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: answered.questionId,
			optionId: 'b'
		});

		expect(answerRetry.question.answer).toMatchObject({ optionId: 'a' });
		expect(answerRetry).not.toHaveProperty('continuation');
		await expect(
			asUser.mutation(api.agentQuestions.skip, { threadId, questionId: skipped.questionId })
		).resolves.toEqual({});
	});
});
