import type { Doc } from '@convex/_generated/dataModel';
import type { MutationCtx } from '@convex/_generated/server';
import { ownsActiveRunClaim } from '@convex/lib/runLease';
import { isJsonObject, isJsonString, type JsonValue } from '@convex/lib/json';
import { recordToolTranscript } from '@convex/lib/transcriptWrites';
import type { ExecutorJobResult, TranscriptBlob } from '@convex/lib/validators';
import { patchRunExecution, type ExecutionRun } from '@convex/lib/runExecution';
import { posthog } from '@convex/lib/analytics';

type ExecutorJobSettlement = {
	accepted: boolean;
	part: Doc<'threadTranscriptParts'> | null;
};

export async function applyExecutorJobSuccess(
	ctx: MutationCtx,
	args: {
		job: Doc<'executorJobs'>;
		run: ExecutionRun;
		result: ExecutorJobResult;
		resultBlob?: TranscriptBlob;
		claimId: string;
	}
): Promise<ExecutorJobSettlement> {
	if (args.job.status === 'cancelled' || args.job.status === 'failed') {
		return { accepted: false, part: null };
	}

	if (args.job.status === 'completed') {
		const part = await recordToolTranscript(ctx, {
			threadId: args.run.threadId,
			runId: args.run._id,
			job: { ...args.job, result: args.job.result ?? args.result },
			preserveExistingDisplay: true,
			blob: args.resultBlob
		});

		return { accepted: true, part };
	}

	if (!ownsActiveRunClaim(args.run, args.claimId, Date.now())) {
		return { accepted: false, part: null };
	}

	const settledJob = {
		...args.job,
		status: 'completed' as const,
		result: args.result
	};

	await ctx.db.patch('executorJobs', args.job._id, {
		status: settledJob.status,
		completedAt: Date.now()
	});

	if (args.run.activeJobId === args.job._id) {
		await patchRunExecution(ctx, args.run._id, { activeJobId: undefined });
	}

	const result: JsonValue = args.result;
	const cwd = isJsonObject(result) ? result.cwd : undefined;

	if (args.job.kind === 'set_cwd' && isJsonString(cwd)) {
		await ctx.db.patch('threadRecords', args.run.threadId, { cwd });
	}

	const skill =
		args.job.kind === 'read_skill' && args.job.payload && 'name' in args.job.payload
			? args.job.payload.name
			: undefined;

	if (isJsonString(skill)) {
		await posthog.capture(ctx, {
			distinctId: args.run.userId,
			event: 'skill_read',
			properties: { skill, run_id: args.run._id, thread_id: args.run.threadId }
		});
	}

	const part = await recordToolTranscript(ctx, {
		threadId: args.run.threadId,
		runId: args.run._id,
		job: settledJob,
		blob: args.resultBlob
	});

	return { accepted: true, part };
}

export async function applyExecutorJobFailure(
	ctx: MutationCtx,
	args: {
		job: Doc<'executorJobs'>;
		run: ExecutionRun;
		error: string;
		claimId: string;
	}
): Promise<ExecutorJobSettlement> {
	if (args.job.status === 'failed') {
		return { accepted: true, part: null };
	}

	if (args.job.status === 'cancelled' || args.job.status === 'completed') {
		return { accepted: false, part: null };
	}

	if (!ownsActiveRunClaim(args.run, args.claimId, Date.now())) {
		return { accepted: false, part: null };
	}

	const completedAt = Date.now();

	const settledJob = {
		...args.job,
		status: 'failed' as const,
		error: args.error
	};

	await ctx.db.patch('executorJobs', args.job._id, {
		status: settledJob.status,
		error: args.error,
		completedAt
	});

	if (args.run.activeJobId === args.job._id) {
		await patchRunExecution(ctx, args.run._id, { activeJobId: undefined });
	}

	const part = await recordToolTranscript(ctx, {
		threadId: args.run.threadId,
		runId: args.run._id,
		job: settledJob
	});

	return { accepted: true, part };
}
