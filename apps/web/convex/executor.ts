import { mutation, query, type MutationCtx, type QueryCtx } from '@convex/_generated/server';
import { v, type Infer, type ObjectType } from 'convex/values';
import { getExecutionRun, getExecutionRunRecord } from '@convex/lib/auth';
import { applyExecutorJobFailure, applyExecutorJobSuccess } from '@convex/lib/executorJobs';
import { vJsonValue, type JsonValue } from '@convex/lib/json';
import { vExecutorJobResult, vExecutorJobStatus, vTranscriptBlob } from '@convex/lib/validators';
import { toAgentToolConvexError } from '@convex/lib/agentErrors';
import { isSettledExecutorJobStatus } from '@convex/lib/runs';
import { toolSourceKey } from '@convex/lib/transcriptParts';
import { vTranscriptMutationResult } from '@convex/lib/docs';
import schema from '@convex/schema';
import type { Doc, Id } from '@convex/_generated/dataModel';

type ExecutorJobSnapshot = {
	jobId: Id<'executorJobs'>;
	status: Infer<typeof vExecutorJobStatus>;
	result?: JsonValue;
	error?: string;
	part: Doc<'threadTranscriptParts'> | null;
};

const settlementResult = v.union(v.boolean(), vTranscriptMutationResult);

async function getJobPart(ctx: QueryCtx | MutationCtx, job: Doc<'executorJobs'>) {
	return await ctx.db
		.query('threadTranscriptParts')
		.withIndex('by_threadId_and_sourceKey', (query) =>
			query
				.eq('threadId', job.threadId)
				.eq('sourceKey', toolSourceKey(job.toolInvocationId, 'finished'))
		)
		.unique();
}

const completeArgs = {
	jobId: v.id('executorJobs'),
	result: vExecutorJobResult,
	/** The uploaded `{ output: result }`, stored in place of the inline result. */
	resultBlob: v.optional(vTranscriptBlob),
	runId: v.id('runs'),
	claimId: v.string(),
	executionSecret: v.string(),
	returnParts: v.optional(v.boolean())
};

export async function completeHandler(ctx: MutationCtx, args: ObjectType<typeof completeArgs>) {
	try {
		const job = await ctx.db.get('executorJobs', args.jobId);

		if (!job || job.runId !== args.runId) throw new Error('Executor job not found.');
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		const { accepted, part } = await applyExecutorJobSuccess(ctx, {
			job,
			run,
			result: args.result,
			resultBlob: args.resultBlob,
			claimId: args.claimId
		});

		if (!args.returnParts) return accepted;
		const resolvedPart = part ?? (await getJobPart(ctx, job));

		return { accepted, parts: resolvedPart ? [resolvedPart] : [] };
	} catch (error) {
		throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
	}
}

export const complete = mutation({
	args: completeArgs,
	returns: settlementResult,
	handler: completeHandler
});

const failArgs = {
	jobId: v.id('executorJobs'),
	error: v.string(),
	runId: v.id('runs'),
	claimId: v.string(),
	executionSecret: v.string(),
	returnParts: v.optional(v.boolean())
};

export async function failHandler(ctx: MutationCtx, args: ObjectType<typeof failArgs>) {
	try {
		const job = await ctx.db.get('executorJobs', args.jobId);

		if (!job || job.runId !== args.runId) throw new Error('Executor job not found.');
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		const { accepted, part } = await applyExecutorJobFailure(ctx, {
			job,
			run,
			error: args.error,
			claimId: args.claimId
		});

		if (!args.returnParts) return accepted;
		const resolvedPart = part ?? (await getJobPart(ctx, job));

		return { accepted, parts: resolvedPart ? [resolvedPart] : [] };
	} catch (error) {
		throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
	}
}

export const fail = mutation({
	args: failArgs,
	returns: settlementResult,
	handler: failHandler
});

const getJobArgs = {
	jobId: v.id('executorJobs'),
	runId: v.id('runs'),
	executionSecret: v.string()
};

export async function getJobHandler(ctx: QueryCtx, args: ObjectType<typeof getJobArgs>) {
	const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);
	const job = await ctx.db.get('executorJobs', args.jobId);

	if (!job || job.runId !== run._id) {
		return null;
	}

	const part = isSettledExecutorJobStatus(job.status) ? await getJobPart(ctx, job) : null;

	const snapshot: ExecutorJobSnapshot = {
		jobId: job._id,
		status: job.status,
		part
	};

	const result: JsonValue | undefined =
		job.result ?? (job.status === 'completed' ? part?.tool?.output : undefined);

	if (result !== undefined) snapshot.result = result;

	if (job.error !== undefined) snapshot.error = job.error;

	return snapshot;
}

export const getJob = query({
	args: getJobArgs,
	returns: v.union(
		v.null(),
		v.object({
			jobId: v.id('executorJobs'),
			status: vExecutorJobStatus,
			result: v.optional(vJsonValue),
			error: v.optional(v.string()),
			part: v.union(schema.doc('threadTranscriptParts'), v.null())
		})
	),
	handler: getJobHandler
});
