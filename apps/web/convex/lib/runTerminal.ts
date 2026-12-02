import { internal } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import type { MutationCtx } from '@convex/_generated/server';
import { cancelExecutorJobsForTerminalRun } from '@convex/lib/runs';
import { cancelWebSearchWork } from '@convex/lib/toolJobs';
import { recordToolTranscript } from '@convex/lib/transcriptWrites';
import { getRunExecutionState } from '@convex/lib/runExecution';
import { sumModelCalls } from '@convex/lib/tokenUsage';

const TERMINAL_CLEANUP_BATCH_SIZE = 16;

const USAGE_ROLLUP_BATCH_SIZE = 256;

const READ_RESERVE_BYTES = 6 * 1024 * 1024;

const WRITE_RESERVE_BYTES = 4 * 1024 * 1024;

export async function hasCleanupHeadroom(ctx: MutationCtx): Promise<boolean> {
	const metrics = await ctx.meta.getTransactionMetrics();

	return (
		metrics.bytesRead.remaining > READ_RESERVE_BYTES &&
		metrics.bytesWritten.remaining > WRITE_RESERVE_BYTES &&
		metrics.databaseQueries.remaining > 100 &&
		metrics.documentsRead.remaining > USAGE_ROLLUP_BATCH_SIZE + 100 &&
		metrics.documentsWritten.remaining > 100
	);
}

export async function reconcileTerminalRun(
	ctx: MutationCtx,
	run: Doc<'runs'>,
	args: { completedAt: number; jobCursor: number; questionCursor: number | null }
): Promise<void> {
	let { jobCursor, questionCursor } = args;
	let processed = 0;
	const state = await getRunExecutionState(ctx.db, run._id);

	if (state && state.terminalJobsReconciled === undefined) {
		await ctx.db.patch('runExecutionStates', state._id, { terminalJobsReconciled: false });
	}

	async function scheduleContinuation() {
		await ctx.scheduler.runAfter(0, internal.runCleanup.continueCleanup, {
			runId: run._id,
			completedAt: args.completedAt,
			jobCursor,
			questionCursor
		});
	}

	if (!(await hasCleanupHeadroom(ctx))) {
		await scheduleContinuation();

		return;
	}

	if (state?.terminalJobsReconciled !== true) {
		const jobs = ctx.db
			.query('executorJobs')
			.withIndex('by_runId_sequence', (query) =>
				query.eq('runId', run._id).gt('sequence', jobCursor)
			);

		for await (const job of jobs) {
			if (job.payload !== undefined) {
				await cancelWebSearchWork(ctx, job);

				const [finalizedJob] = cancelExecutorJobsForTerminalRun({
					jobs: [job],
					runStatus: run.status,
					lastError: run.lastError,
					completedAt: args.completedAt
				});

				await recordToolTranscript(ctx, {
					threadId: run.threadId,
					runId: run._id,
					job: finalizedJob,
					preserveExistingDisplay: finalizedJob === job
				});
				await ctx.db.patch('executorJobs', job._id, {
					status: finalizedJob.status,
					error: finalizedJob.error,
					completedAt: finalizedJob.completedAt,
					payload: undefined,
					result: undefined
				});
			}

			jobCursor = job.sequence;
			processed++;

			if (processed >= TERMINAL_CLEANUP_BATCH_SIZE || !(await hasCleanupHeadroom(ctx))) {
				await scheduleContinuation();

				return;
			}
		}

		if (state) {
			await ctx.db.patch('runExecutionStates', state._id, { terminalJobsReconciled: true });
		}
	}

	if (questionCursor !== null) {
		const afterQuestion = questionCursor;

		const questions = ctx.db
			.query('agentQuestions')
			.withIndex('by_runId_sequence', (query) =>
				query.eq('runId', run._id).gt('sequence', afterQuestion)
			);

		for await (const question of questions) {
			if (question.status === 'pending') {
				await ctx.db.patch(
					'agentQuestions',
					question._id,
					run.status === 'cancelled' ? { status: 'cancelled' } : { requiresContinuation: true }
				);
			}

			questionCursor = question.sequence;
			processed++;

			if (processed >= TERMINAL_CLEANUP_BATCH_SIZE || !(await hasCleanupHeadroom(ctx))) {
				await scheduleContinuation();

				return;
			}
		}

		questionCursor = null;
	}

	if (run.usageTotals === undefined) {
		if (!(await hasCleanupHeadroom(ctx))) {
			await scheduleContinuation();

			return;
		}

		const cursor = state?.usageRollup?.cursor;
		const existingTotals = state?.usageRollup?.totals ?? [];

		const calls = await ctx.db
			.query('modelCallUsage')
			.withIndex('by_runId_eventId', (query) =>
				cursor === undefined
					? query.eq('runId', run._id)
					: query.eq('runId', run._id).gt('eventId', cursor)
			)
			.take(USAGE_ROLLUP_BATCH_SIZE);

		const nextTotals = sumModelCalls(calls, existingTotals);

		if (calls.length < USAGE_ROLLUP_BATCH_SIZE) {
			await ctx.db.patch('runs', run._id, { usageTotals: nextTotals });

			if (state?.usageRollup !== undefined) {
				await ctx.db.patch('runExecutionStates', state._id, { usageRollup: undefined });
			}

			return;
		}

		if (!state) return;

		await ctx.db.patch('runExecutionStates', state._id, {
			usageRollup: {
				cursor: calls[calls.length - 1].eventId,
				totals: nextTotals
			}
		});
		await scheduleContinuation();
	}
}
