import { describe, expect, it, vi } from 'vitest';

import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import {
	AGENT_DECIDE_OPTION_ID,
	QUESTION_TIMEOUT_CHECKPOINT_MS,
	type AgentQuestionDetail
} from '@convex/lib/agentQuestions';
import {
	createQueuedRun,
	initConvexTest,
	insertDraftFile,
	seedOwnedThread,
	tickPastLastCommit,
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

	it('creates a question with agent_decide, enforces FIFO answers, and times out', async () => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		await expect(
			t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'x'.repeat(2001),
				options: [{ id: 'a', label: 'A' }],
				executionSecret
			})
		).rejects.toThrow(/2000/);

		const first = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'First question?',
			options: [
				{ id: 'one', label: 'One' },
				{ id: 'two', label: 'Two' }
			],
			timeoutMs: 5_000,
			executionSecret
		});

		expect(first.options.map((option) => option.id)).toEqual([
			'one',
			'two',
			AGENT_DECIDE_OPTION_ID
		]);

		expect(first.timeoutAt).toBeGreaterThan(Date.now());

		const second = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Second question?',
			options: [{ id: 'alpha', label: 'Alpha' }],
			timeoutMs: 60_000,
			executionSecret
		});

		const head = await asUser.query(api.agentQuestions.headPendingForThread, {
			threadId
		});

		expect(head?.questionId).toBe(first.questionId);

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: second.questionId,
				optionId: 'alpha'
			})
		).rejects.toThrow(/earliest pending/);

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: first.questionId,
				optionId: 'two',
				text: 'with detail'
			})
		).resolves.toMatchObject({
			question: {
				status: 'answered',
				answer: {
					optionId: 'two',
					optionLabel: 'Two',
					text: 'with detail'
				}
			}
		});

		expect(
			(
				await asUser.query(api.agentQuestions.headPendingForThread, {
					threadId
				})
			)?.questionId
		).toBe(second.questionId);

		const timed = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Will time out?',
			options: [{ id: 'x', label: 'X' }],
			timeoutMs: 1_000,
			executionSecret
		});

		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: second.questionId,
			text: 'custom only'
		});

		await t.finishAllScheduledFunctions(() => {
			vi.advanceTimersByTime(2_000);
		});

		const timedSnapshot = await t.query(api.agentQuestions.getForExecutor, {
			runId,
			questionId: timed.questionId,
			executionSecret
		});

		expect(timedSnapshot?.status).toBe('timedOut');

		vi.useRealTimers();
	});

	describe('createWithOptionalExpiry', () => {
		it.each([
			['omitted', {}],
			['null', { timeoutMs: null }]
		] as const)('creates a question with no expiry when timeoutMs is %s', async (_label, extra) => {
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');

			const { executionSecret, claimId, runId, jobId } = await startRun(
				t,
				threadId,
				'timeoutMs' in extra ? extra.timeoutMs : undefined
			);

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'No expiry?',
				options: [{ id: 'yes', label: 'Yes' }],
				...extra,
				executionSecret
			});

			expect(created).not.toHaveProperty('timeoutAt');

			const snapshot = await t.query(api.agentQuestions.getForExecutor, {
				runId,
				questionId: created.questionId,
				executionSecret
			});

			expect(snapshot?.status).toBe('pending');
			expect(snapshot).not.toHaveProperty('timeoutAt');

			await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });

			expect((await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.status).toBe(
				'pending'
			);

			await expect(
				asUser.mutation(api.agentQuestions.answer, {
					threadId,
					questionId: created.questionId,
					optionId: 'yes'
				})
			).resolves.toMatchObject({ question: { status: 'answered' } });
		});

		it('creates an already timed-out question atomically when timeoutMs is zero', async () => {
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Too late?',
				options: [{ id: 'yes', label: 'Yes' }],
				timeoutMs: 0,
				executionSecret
			});

			expect(created.timeoutAt).toBeTypeOf('number');

			const snapshot = await t.query(api.agentQuestions.getForExecutor, {
				runId,
				questionId: created.questionId,
				executionSecret
			});

			expect(snapshot?.status).toBe('timedOut');

			expect(await asUser.query(api.agentQuestions.headPendingForThread, { threadId })).toBeNull();

			await expect(
				asUser.mutation(api.agentQuestions.answer, {
					threadId,
					questionId: created.questionId,
					optionId: 'yes'
				})
			).rejects.toThrow(/no longer awaiting an answer/);
		});

		it('honors a sub-second lifetime without flooring it', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);
			tickPastLastCommit();

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Quick question?',
				options: [{ id: 'yes', label: 'Yes' }],
				timeoutMs: 250,
				executionSecret
			});

			expect(created.timeoutAt).toBe(Date.now() + 250);

			vi.setSystemTime(new Date('2026-08-01T10:00:00.300Z'));

			await expect(
				asUser.mutation(api.agentQuestions.answer, {
					threadId,
					questionId: created.questionId,
					optionId: 'yes'
				})
			).resolves.toMatchObject({ question: { status: 'answered' } });

			vi.useRealTimers();
		});

		it('honors a beyond-24h lifetime without capping it', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

			const timeoutMs = 48 * 60 * 60 * 1000;
			tickPastLastCommit();

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Slow question?',
				options: [{ id: 'yes', label: 'Yes' }],
				timeoutMs,
				executionSecret
			});

			expect(created.timeoutAt).toBe(Date.now() + timeoutMs);

			vi.setSystemTime(new Date('2026-08-02T11:00:00.000Z'));

			await expect(
				asUser.mutation(api.agentQuestions.answer, {
					threadId,
					questionId: created.questionId,
					optionId: 'yes'
				})
			).resolves.toMatchObject({ question: { status: 'answered' } });

			vi.useRealTimers();
		});

		it('rejects non-integer, negative, and non-finite lifetimes', async () => {
			const t = initConvexTest();
			const { threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

			for (const timeoutMs of [-1, 1.5, Number.POSITIVE_INFINITY, Number.NaN]) {
				await expect(
					t.mutation(api.agentQuestions.createWithOptionalExpiry, {
						jobId,
						runId,
						claimId,
						question: 'Bad timeout?',
						options: [{ id: 'yes', label: 'Yes' }],
						timeoutMs,
						executionSecret
					})
				).rejects.toThrow(/non-negative integer/);
			}
		});

		it('checkpoints distant deadlines without expiring early', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

			const timeoutMs = 400 * 24 * 60 * 60 * 1000;
			tickPastLastCommit();

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Far-future question?',
				options: [{ id: 'yes', label: 'Yes' }],
				timeoutMs,
				executionSecret
			});

			expect(created.timeoutAt).toBe(Date.now() + timeoutMs);

			const deadline = Date.now() + timeoutMs;
			let now = Date.now();

			while (deadline - now > QUESTION_TIMEOUT_CHECKPOINT_MS) {
				now += QUESTION_TIMEOUT_CHECKPOINT_MS;
				vi.setSystemTime(now);

				await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });

				expect(
					(await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.status
				).toBe('pending');
			}

			vi.setSystemTime(deadline - 1);
			await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });

			expect((await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.status).toBe(
				'pending'
			);

			await expect(
				asUser.mutation(api.agentQuestions.answer, {
					threadId,
					questionId: created.questionId,
					optionId: 'yes'
				})
			).resolves.toMatchObject({ question: { status: 'answered' } });

			vi.useRealTimers();
		});

		it('expires a checkpointed question once the deadline passes', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
			const t = initConvexTest();
			const { threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

			const timeoutMs = 400 * 24 * 60 * 60 * 1000;
			tickPastLastCommit();

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Far-future question?',
				options: [{ id: 'yes', label: 'Yes' }],
				timeoutMs,
				executionSecret
			});

			const deadline = Date.now() + timeoutMs;

			vi.setSystemTime(deadline - 1);
			await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });
			expect((await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.status).toBe(
				'pending'
			);

			vi.setSystemTime(deadline);
			await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });
			expect((await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.status).toBe(
				'timedOut'
			);

			vi.useRealTimers();
		});
		it('accepts a lifetime beyond the JavaScript date range', async () => {
			vi.useFakeTimers();
			const t = initConvexTest();
			const { threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);
			const timeoutMs = 2 ** 64;

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Long-lived question?',
				options: [{ id: 'yes', label: 'Yes' }],
				timeoutMs,
				executionSecret
			});

			expect(created.timeoutAt).toBeGreaterThanOrEqual(timeoutMs);
			await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });
			expect(
				await t.query(api.agentQuestions.getForExecutor, {
					runId,
					questionId: created.questionId,
					executionSecret
				})
			).toMatchObject({ status: 'pending', timeoutAt: created.timeoutAt });
			vi.useRealTimers();
		});
	});

	it('serves repeated executor reads of an answered question durably', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-08-01T10:00:00.000Z'));
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Durable answer?',
			options: [{ id: 'yes', label: 'Yes' }],
			timeoutMs: 60_000,
			executionSecret
		});

		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: created.questionId,
			optionId: 'yes',
			text: 'stored once'
		});

		let previous: unknown;

		for (let read = 0; read < 3; read += 1) {
			const snapshot = await t.query(api.agentQuestions.getForExecutor, {
				runId,
				questionId: created.questionId,
				executionSecret
			});

			expect(snapshot).toMatchObject({
				status: 'answered',
				answer: { optionId: 'yes', optionLabel: 'Yes', text: 'stored once' }
			});

			if (previous !== undefined) expect(snapshot).toEqual(previous);
			previous = snapshot;
		}

		await t.mutation(internal.agentQuestions.timeout, { questionId: created.questionId });

		expect((await t.run((ctx) => ctx.db.get('agentQuestions', created.questionId)))?.status).toBe(
			'answered'
		);

		vi.useRealTimers();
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

	it('cancels no-expiry questions when the run is cancelled', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Still open?',
			options: [{ id: 'yes', label: 'Yes' }],
			executionSecret
		});

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'cancelled',
			executionSecret
		});

		const snapshot = await t.query(api.agentQuestions.getForExecutor, {
			runId,
			questionId: created.questionId,
			executionSecret
		});

		expect(snapshot?.status).toBe('cancelled');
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

	it('gives a files-only answer a continuation prompt', async () => {
		const t = initConvexTest();
		const { asUser, subject, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);
		const fileId = await t.run((ctx) => insertDraftFile(ctx, subject));

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Send me the log',
			options: [{ id: 'later', label: 'Later' }],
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
				questionId: question.questionId,
				fileIds: [fileId]
			})
		).resolves.toMatchObject({
			continuation: {
				runId,
				prompt: 'See the attached files.',
				attachments: [expect.objectContaining({ fileId })]
			}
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

	it('skips questions and continues only with the answered ones', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const ask = (question: string) =>
			t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question,
				options: [{ id: 'yes', label: 'Yes' }],
				executionSecret
			});

		const skippedWhileRunning = await ask('Skip me while running?');
		const answered = await ask('Answer me?');
		const skippedAfterRun = await ask('Skip me after the run?');

		await expect(
			asUser.mutation(api.agentQuestions.skip, {
				threadId,
				questionId: skippedWhileRunning.questionId
			})
		).resolves.toEqual({});
		await expect(
			t.query(api.agentQuestions.getForExecutor, {
				runId,
				questionId: skippedWhileRunning.questionId,
				executionSecret
			})
		).resolves.toMatchObject({ status: 'skipped' });

		await asUser.mutation(api.agentRuntime.finalizeExecutorRun, {
			runId,
			status: 'completed',
			executionSecret
		});
		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: answered.questionId,
			optionId: 'yes'
		});

		await expect(
			asUser.mutation(api.agentQuestions.skip, {
				threadId,
				questionId: skippedAfterRun.questionId
			})
		).resolves.toEqual({ continuation: { runId, prompt: 'Yes' } });

		const retry = await asUser.mutation(api.agentQuestions.skip, {
			threadId,
			questionId: skippedAfterRun.questionId
		});

		expect(retry).toEqual({ continuation: { runId, prompt: 'Yes' } });
		await expect(
			asUser.query(api.agentQuestions.headPendingForThread, { threadId })
		).resolves.toBeNull();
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

	it('returns the committed answer instead of overwriting when already answered', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Choose?',
			options: [
				{ id: 'a', label: 'A' },
				{ id: 'b', label: 'B' }
			],
			executionSecret
		});

		await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: question.questionId,
			optionId: 'a'
		});

		const repeat = await asUser.mutation(api.agentQuestions.answer, {
			threadId,
			questionId: question.questionId,
			optionId: 'b'
		});

		expect(repeat.question.answer).toMatchObject({ optionId: 'a', optionLabel: 'A' });

		const stored = await t.run((ctx) => ctx.db.get('agentQuestions', question.questionId));
		expect(stored?.answer).toMatchObject({ optionId: 'a' });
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

	it('rejects answers once cancellation is requested, before terminal cleanup', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		const question = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
			jobId,
			runId,
			claimId,
			question: 'Still open?',
			options: [{ id: 'yes', label: 'Yes' }],
			executionSecret
		});

		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });

		await expect(
			asUser.mutation(api.agentQuestions.answer, {
				threadId,
				questionId: question.questionId,
				optionId: 'yes'
			})
		).rejects.toThrow(/no longer awaiting an answer/);

		expect(await asUser.query(api.agentQuestions.headPendingForThread, { threadId })).toBeNull();

		const stored = await t.run((ctx) => ctx.db.get('agentQuestions', question.questionId));
		expect(stored?.status).toBe('cancelled');
	});

	it('rejects creating a question in the gap between stop and terminal cleanup', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
		const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

		await asUser.mutation(api.agentRuntime.requestCancellation, { runId });

		await expect(
			t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Too late?',
				options: [{ id: 'yes', label: 'Yes' }],
				executionSecret
			})
		).rejects.toThrow(/cancelled/);
	});

	describe('detail', () => {
		it('requires a separate user choice for each approval on one service call', async () => {
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId } = await startRun(t, threadId);
			const run = { executionSecret, claimId, runId };

			const { jobId } = await t.mutation(api.agentRuntime.beginToolJob, {
				...run,
				...toolTranscriptAssignment(runId, claimId, 2),
				kind: 'service_call',
				payload: { path: 'mail/send', arguments: '{}' }
			});

			const options = Array.from({ length: 8 }, (_, i) => ({
				id: `choice${i}`,
				label: i === 7 ? 'Deny once' : `Account ${i}`
			}));

			const ask = (message: string) =>
				t.mutation(api.agentQuestions.createWithOptionalExpiry, {
					...run,
					jobId,
					question: 'Send mail?',
					options,
					detail: { type: 'serviceApproval', message }
				});

			const message = 'x'.repeat(32_768);
			await expect(ask(message + 'x')).rejects.toThrow(/32768/);
			const { questionId } = await ask(message);
			expect(
				await asUser.query(api.agentQuestions.headPendingForThread, { threadId })
			).toMatchObject({
				options,
				detail: { message }
			});

			const answer = (args: { optionId?: string; text?: string }) =>
				asUser.mutation(api.agentQuestions.answer, { threadId, questionId, ...args });

			await expect(answer({ text: 'yes' })).rejects.toThrow(/explicit option/);
			await expect(answer({ optionId: 'choice0', text: 'yes' })).rejects.toThrow(/explicit option/);
			await expect(answer({ optionId: AGENT_DECIDE_OPTION_ID })).rejects.toThrow(/Unknown option/);
			await expect(answer({ optionId: 'choice7' })).resolves.toMatchObject({
				question: { answer: { optionId: 'choice7', optionLabel: 'Deny once' } }
			});

			const next = await ask('Send a second email?');
			expect(next.questionId).not.toBe(questionId);
			await asUser.mutation(api.agentQuestions.skip, { threadId, questionId: next.questionId });
			expect(
				await t.query(api.agentQuestions.getForExecutor, {
					runId,
					executionSecret,
					questionId: next.questionId
				})
			).toMatchObject({ status: 'skipped' });
		});

		async function createWithDetail(detail: AgentQuestionDetail) {
			const t = initConvexTest();
			const { asUser, threadId } = await seedOwnedThread(t, 'user_alice');
			const { executionSecret, claimId, runId, jobId } = await startRun(t, threadId);

			const created = await t.mutation(api.agentQuestions.createWithOptionalExpiry, {
				jobId,
				runId,
				claimId,
				question: 'Needs the user',
				options: [],
				detail,
				executionSecret
			});

			const answer = (args: { optionId?: string }) =>
				asUser.mutation(api.agentQuestions.answer, {
					threadId,
					questionId: created.questionId,
					...args
				});

			return { t, asUser, threadId, runId, executionSecret, created, answer };
		}

		it.each([
			{
				detail: {
					type: 'approval',
					connector: 'linear',
					tool: 'create_issue',
					arguments: '{"title":"Bug"}'
				},
				optionIds: ['allow', 'always', 'deny']
			},
			{
				detail: {
					type: 'connector',
					connector: { type: 'known', id: 'github' }
				},
				optionIds: ['connected']
			}
		] satisfies { detail: AgentQuestionDetail; optionIds: string[] }[])(
			'gives $detail.type questions fixed options and returns the detail to the UI and agent',
			async ({ detail, optionIds }) => {
				const { t, asUser, threadId, runId, executionSecret, created, answer } =
					await createWithDetail(detail);

				expect(created.options.map((option) => option.id)).toEqual(optionIds);

				expect(
					await asUser.query(api.agentQuestions.headPendingForThread, { threadId })
				).toMatchObject({ detail });

				await expect(answer({ optionId: optionIds[0] })).resolves.toMatchObject({
					question: { status: 'answered', answer: { optionId: optionIds[0] } }
				});

				expect(
					await t.query(api.agentQuestions.getForExecutor, {
						runId,
						questionId: created.questionId,
						executionSecret
					})
				).toMatchObject({ detail, answer: { optionId: optionIds[0] } });
			}
		);
	});
});
