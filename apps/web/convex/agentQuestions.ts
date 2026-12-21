import type { Doc, Id } from '@convex/_generated/dataModel';
import { internal } from '@convex/_generated/api';
import {
	internalMutation,
	mutation,
	query,
	type MutationCtx,
	type QueryCtx
} from '@convex/_generated/server';
import { v, type Infer } from 'convex/values';
import { getOwnedThreadRecord } from '@convex/lib/access';
import { posthog } from '@convex/lib/analytics';
import {
	type AgentQuestionDetail,
	finalizeQuestionOptions,
	headActionablePendingQuestion,
	isPendingQuestionActionable,
	formatQuestionContinuationPrompt,
	normalizeQuestionAnswer,
	QUESTION_TIMEOUT_CHECKPOINT_MS,
	validateQuestionTimeoutMs,
	validateQuestionText
} from '@convex/lib/agentQuestions';
import { getExecutionRun, getExecutionRunRecord, getUserId } from '@convex/lib/auth';
import { toAgentToolConvexError } from '@convex/lib/agentErrors';
import { vAgentQuestionSnapshot } from '@convex/lib/docs';
import { attachFiles, attachmentMeta, getOwnedFiles } from '@convex/lib/files';
import { assertRunAcceptsWork } from '@convex/lib/runLease';
import { isSettledExecutorJobStatus } from '@convex/lib/runs';
import {
	isRunFinalStatus,
	vAgentQuestionDetail,
	vAskQuestionOption,
	vQuestionContinuation
} from '@convex/lib/validators';
import { changeThreadActivity } from '@convex/lib/threadHierarchy';

export type AgentQuestionSnapshot = Infer<typeof vAgentQuestionSnapshot>;

export function toAgentQuestionSnapshot(question: Doc<'agentQuestions'>): AgentQuestionSnapshot {
	const snapshot: AgentQuestionSnapshot = {
		threadId: question.threadId,
		questionId: question._id,
		question: question.question,
		options: question.options,
		status: question.status,
		sequence: question.sequence
	};

	if (question.detail) snapshot.detail = question.detail;

	if (question.timeoutAt !== undefined) snapshot.timeoutAt = question.timeoutAt;

	if (question.answer) snapshot.answer = question.answer;

	return snapshot;
}

async function nextThreadSequence(
	ctx: MutationCtx,
	threadId: Id<'threadRecords'>
): Promise<number> {
	const latest = await ctx.db
		.query('agentQuestions')
		.withIndex('by_threadId_sequence', (query) => query.eq('threadId', threadId))
		.order('desc')
		.first();

	return (latest?.sequence ?? 0) + 1;
}

type CreateQuestionArgs = {
	runId: Id<'runs'>;
	claimId: string;
	jobId: Id<'executorJobs'>;
	question: string;
	options: Infer<typeof vAskQuestionOption>[];
	detail?: AgentQuestionDetail;
	timeoutMs?: number | null;
	executionSecret: string;
};

type CreatedQuestion = {
	questionId: Id<'agentQuestions'>;
	question: string;
	options: Infer<typeof vAskQuestionOption>[];
	timeoutAt?: number;
	sequence: number;
};

async function createQuestion(
	ctx: MutationCtx,
	args: CreateQuestionArgs
): Promise<CreatedQuestion> {
	const run = await getExecutionRun(ctx, args.runId, args.executionSecret);
	assertRunAcceptsWork(run, args.claimId, Date.now());
	const job = await ctx.db.get('executorJobs', args.jobId);

	if (!job || job.runId !== run._id || isSettledExecutorJobStatus(job.status)) {
		throw new Error('Ask question requires an active tool job.');
	}

	const question = validateQuestionText(args.question);
	const options = finalizeQuestionOptions(args.options, args.detail);

	const timeoutMs = validateQuestionTimeoutMs(args.timeoutMs);
	const now = Date.now();
	const timeoutAt = timeoutMs === undefined ? undefined : now + timeoutMs;
	const sequence = await nextThreadSequence(ctx, run.threadId);

	const questionId = await changeThreadActivity(ctx, run.threadId, () =>
		ctx.db.insert('agentQuestions', {
			threadId: run.threadId,
			runId: run._id,
			jobId: job._id,
			question,
			options,
			detail: args.detail,
			status: timeoutMs === 0 ? 'timedOut' : 'pending',
			timeoutAt,
			sequence
		})
	);

	if (timeoutAt !== undefined && timeoutMs !== 0) {
		await scheduleDeadlineCheck(ctx, questionId, now, timeoutAt);
	}

	return {
		questionId,
		question,
		options,
		timeoutAt,
		sequence
	};
}

async function scheduleDeadlineCheck(
	ctx: MutationCtx,
	questionId: Id<'agentQuestions'>,
	now: number,
	timeoutAt: number
): Promise<void> {
	const remaining = timeoutAt - now;
	// Convex caps scheduled timestamps about five years out.
	const delay = Math.min(Math.max(remaining, 0), QUESTION_TIMEOUT_CHECKPOINT_MS);

	await ctx.scheduler.runAfter(delay, internal.agentQuestions.timeout, { questionId });
}

const vCreatedQuestion = v.object({
	questionId: v.id('agentQuestions'),
	question: v.string(),
	options: v.array(vAskQuestionOption),
	timeoutAt: v.optional(v.number()),
	sequence: v.number()
});

const vCreateQuestionArgs = {
	runId: v.id('runs'),
	claimId: v.string(),
	jobId: v.id('executorJobs'),
	question: v.string(),
	options: v.array(vAskQuestionOption),
	detail: v.optional(vAgentQuestionDetail),
	executionSecret: v.string()
};

export const createWithOptionalExpiry = mutation({
	args: {
		...vCreateQuestionArgs,
		timeoutMs: v.optional(v.union(v.number(), v.null()))
	},
	returns: vCreatedQuestion,
	handler: async (ctx, args) => {
		try {
			return await createQuestion(ctx, args);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const answer = mutation({
	args: {
		threadId: v.id('threadRecords'),
		questionId: v.id('agentQuestions'),
		optionId: v.optional(v.string()),
		text: v.optional(v.string()),
		fileIds: v.optional(v.array(v.id('files')))
	},
	returns: v.object({
		question: vAgentQuestionSnapshot,
		continuation: v.optional(vQuestionContinuation)
	}),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		await getOwnedThreadRecord(ctx.db, userId, args.threadId);

		const result = await answerPendingQuestion(ctx, {
			threadId: args.threadId,
			questionId: args.questionId,
			optionId: args.optionId,
			text: args.text,
			files: await getOwnedFiles(ctx, userId, args.fileIds ?? [])
		});

		const { question } = result;

		return {
			question: toAgentQuestionSnapshot(question),
			continuation:
				result.kind === 'answered'
					? result.continuation
					: question.continuationClaim
						? undefined
						: await questionContinuation(ctx, question)
		};
	}
});

type QuestionAnswerResult = {
	question: Doc<'agentQuestions'>;
} & (
	| { kind: 'answered'; continuation?: Awaited<ReturnType<typeof questionContinuation>> }
	| { kind: 'alreadyAnswered' }
);

export async function answerPendingQuestion(
	ctx: MutationCtx,
	args: {
		threadId: Id<'threadRecords'>;
		questionId: Id<'agentQuestions'>;
		optionId?: string;
		text?: string;
		files?: Doc<'files'>[];
	}
): Promise<QuestionAnswerResult> {
	const question = await ctx.db.get('agentQuestions', args.questionId);

	if (!question || question.threadId !== args.threadId) {
		throw new Error('Question not found.');
	}

	if (question.status === 'answered') {
		if (!question.answer) {
			throw new Error('Question is no longer awaiting an answer.');
		}

		return {
			kind: 'alreadyAnswered',
			question
		};
	}

	await assertHeadPendingQuestion(ctx, question);

	const files = args.files ?? [];

	if (
		question.detail?.type === 'serviceApproval' &&
		(args.text !== undefined || files.length > 0)
	) {
		throw new Error('Service approvals require an explicit option without free text or files.');
	}

	const answer = normalizeQuestionAnswer({
		options: question.options,
		optionId: args.optionId,
		text: args.text,
		attachments: files.map(attachmentMeta)
	});

	const run = await ctx.db.get('runs', question.runId);

	const questionPatch = {
		status: 'answered',
		answer,
		requiresContinuation:
			question.requiresContinuation || (run !== null && isRunFinalStatus(run.status))
	} as const;

	await changeThreadActivity(ctx, args.threadId, () =>
		ctx.db.patch('agentQuestions', question._id, questionPatch)
	);

	await attachFiles(ctx, files, args.threadId);

	if (run) {
		await posthog.capture(ctx, {
			distinctId: run.userId,
			event: 'agent_question_resolved',
			properties: {
				thread_id: args.threadId,
				run_id: question.runId,
				outcome: 'answered'
			}
		});
	}

	return {
		kind: 'answered',
		question: { ...question, ...questionPatch },
		continuation: await questionContinuation(ctx, question, run)
	};
}

async function assertHeadPendingQuestion(ctx: MutationCtx, question: Doc<'agentQuestions'>) {
	if (!(await isPendingQuestionActionable(ctx.db, question))) {
		throw new Error('Question is no longer awaiting an answer.');
	}

	const head = await headActionablePendingQuestion(ctx.db, question.threadId);

	if (!head || head._id !== question._id) {
		throw new Error('Answer the earliest pending question first.');
	}
}

export const skip = mutation({
	args: {
		threadId: v.id('threadRecords'),
		questionId: v.id('agentQuestions')
	},
	returns: v.object({
		continuation: v.optional(vQuestionContinuation)
	}),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		await getOwnedThreadRecord(ctx.db, userId, args.threadId);
		const question = await ctx.db.get('agentQuestions', args.questionId);

		if (!question || question.threadId !== args.threadId) {
			throw new Error('Question not found.');
		}

		if (question.status === 'skipped') {
			return { continuation: await questionContinuation(ctx, question) };
		}

		await assertHeadPendingQuestion(ctx, question);
		await changeThreadActivity(ctx, args.threadId, () =>
			ctx.db.patch('agentQuestions', question._id, { status: 'skipped' })
		);

		await posthog.capture(ctx, {
			distinctId: userId,
			event: 'agent_question_resolved',
			properties: {
				thread_id: args.threadId,
				run_id: question.runId,
				outcome: 'skipped'
			}
		});

		return { continuation: await questionContinuation(ctx, question) };
	}
});

export async function questionContinuation(
	ctx: QueryCtx | MutationCtx,
	question: Pick<Doc<'agentQuestions'>, 'threadId' | 'runId'>,
	knownRun?: Doc<'runs'> | null
) {
	const [nextQuestion, run, latestRun] = await Promise.all([
		headActionablePendingQuestion(ctx.db, question.threadId),
		knownRun !== undefined ? Promise.resolve(knownRun) : ctx.db.get('runs', question.runId),
		ctx.db
			.query('runs')
			.withIndex('by_threadId', (query) => query.eq('threadId', question.threadId))
			.order('desc')
			.first()
	]);

	const continuationOfRunId =
		nextQuestion === null &&
		run !== null &&
		latestRun?._id === run._id &&
		isRunFinalStatus(run.status) &&
		run.status !== 'cancelled' &&
		run.cancellationRequestedAt === undefined
			? run._id
			: undefined;

	if (!continuationOfRunId) return undefined;

	const runQuestions = await ctx.db
		.query('agentQuestions')
		.withIndex('by_runId_sequence', (query) => query.eq('runId', continuationOfRunId))
		.order('asc')
		.collect();

	const answered = runQuestions.flatMap((entry) =>
		entry.requiresContinuation && entry.answer
			? [{ question: entry.question, answer: entry.answer }]
			: []
	);

	if (answered.length === 0) return undefined;

	const continuation: Infer<typeof vQuestionContinuation> = {
		runId: continuationOfRunId,
		prompt: formatQuestionContinuationPrompt(answered)
	};

	const attachments = [
		...new Map(
			answered.flatMap(({ answer }) => answer.attachments ?? []).map((file) => [file.fileId, file])
		).values()
	];

	if (attachments.length > 0) continuation.attachments = attachments;

	return continuation;
}

async function rootQuestionWaitsForUser(
	ctx: MutationCtx,
	question: Doc<'agentQuestions'>,
	run: Doc<'runs'> | null
): Promise<boolean> {
	if (run === null || !isRunFinalStatus(run.status)) return false;

	const thread = await ctx.db.get('threadRecords', question.threadId);

	return thread?.parentThreadId === undefined;
}

export const timeout = internalMutation({
	args: {
		questionId: v.id('agentQuestions')
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const question = await ctx.db.get('agentQuestions', args.questionId);

		if (!question || question.status !== 'pending') {
			return null;
		}

		const run = await ctx.db.get('runs', question.runId);
		const now = Date.now();

		if (run?.status === 'cancelled') {
			await changeThreadActivity(ctx, question.threadId, () =>
				ctx.db.patch('agentQuestions', question._id, { status: 'cancelled' })
			);

			return null;
		}

		if (question.timeoutAt === undefined) {
			return null;
		}

		if (question.timeoutAt > now) {
			await scheduleDeadlineCheck(ctx, question._id, now, question.timeoutAt);

			return null;
		}

		if (await rootQuestionWaitsForUser(ctx, question, run)) return null;

		await changeThreadActivity(ctx, question.threadId, () =>
			ctx.db.patch('agentQuestions', question._id, { status: 'timedOut' })
		);

		return null;
	}
});

export const getForExecutor = query({
	args: {
		runId: v.id('runs'),
		questionId: v.id('agentQuestions'),
		executionSecret: v.string()
	},
	returns: v.union(vAgentQuestionSnapshot, v.null()),
	handler: async (ctx, args) => {
		try {
			const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);
			const question = await ctx.db.get('agentQuestions', args.questionId);

			if (!question || question.threadId !== run.threadId) {
				return null;
			}

			return toAgentQuestionSnapshot(question);
		} catch (error) {
			throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
		}
	}
});

export const headPendingForThread = query({
	args: {
		threadId: v.id('threadRecords')
	},
	returns: v.union(vAgentQuestionSnapshot, v.null()),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		await getOwnedThreadRecord(ctx.db, userId, args.threadId);
		const head = await headActionablePendingQuestion(ctx.db, args.threadId);

		return head ? toAgentQuestionSnapshot(head) : null;
	}
});

export async function cancelPendingQuestionsForThread(
	ctx: MutationCtx,
	threadId: Id<'threadRecords'>
): Promise<boolean> {
	let cancelledAny = false;

	const latest = await ctx.db
		.query('runs')
		.withIndex('by_threadId', (query) => query.eq('threadId', threadId))
		.order('desc')
		.first();

	if (latest) {
		for await (const question of ctx.db
			.query('agentQuestions')
			.withIndex('by_runId_sequence', (query) => query.eq('runId', latest._id))) {
			if (question.continuationClaim) {
				await ctx.db.patch('agentQuestions', question._id, { continuationClaim: undefined });
				cancelledAny = true;
			}
		}
	}

	await changeThreadActivity(ctx, threadId, async () => {
		for await (const question of ctx.db
			.query('agentQuestions')
			.withIndex('by_threadId_status_sequence', (query) =>
				query.eq('threadId', threadId).eq('status', 'pending')
			)) {
			await ctx.db.patch('agentQuestions', question._id, { status: 'cancelled' });
			cancelledAny = true;
		}
	});

	return cancelledAny;
}
