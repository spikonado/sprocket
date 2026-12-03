import type { Doc } from '@convex/_generated/dataModel';
import { requestedServiceTier } from '@convex/lib/serviceTier';
import type { MutationCtx } from '@convex/_generated/server';
import { v, type Infer } from 'convex/values';
import {
	isRunFinalStatus,
	vRunFinalStatus,
	type RunAnalyticsSummary,
	type RunFailureKind,
	type vRunStatus
} from '@convex/lib/validators';
import { reconcileTerminalRun } from '@convex/lib/runTerminal';
import { isClaimedRunStatus, isRunClaimLeaseActive } from '@convex/lib/runLease';
import { resolveRequestedFinalizeStatus } from '@convex/lib/runCancellation';
import { setRunAndThreadStatus } from '@convex/lib/threadRunStatus';
import { detachRunFromMachine } from '@convex/lib/machineRuns';
import {
	getRunWithExecution,
	patchRunExecution,
	type ExecutionRun
} from '@convex/lib/runExecution';
import { cancelRunLifecycleCheck } from '@convex/lib/runLifecycleSchedule';
import { RUN_ABANDONED_BY_MACHINE } from '@convex/lib/agentErrors';
import { posthog } from '@convex/lib/analytics';
import { runStartedAt } from '@convex/lib/runs';
import { getTranscriptState } from '@convex/lib/transcriptParts';
import { settleRoot } from '@convex/lib/threadHierarchy';

type FinalizeRunArgs = {
	status: Infer<typeof vRunFinalStatus>;
	lastError?: string;
	failureKind?: RunFailureKind;
	analyticsSummary?: RunAnalyticsSummary;
};

export const vExecutorFinalizationResult = v.object({
	accepted: v.boolean(),
	outcome: v.union(
		v.null(),
		v.object({ status: vRunFinalStatus, error: v.union(v.null(), v.string()) })
	)
});

export async function executorFinalizationResult(
	ctx: MutationCtx,
	run: ExecutionRun,
	accepted: boolean
) {
	const finalized = accepted ? await ctx.db.get('runs', run._id) : run;

	return {
		accepted,
		outcome:
			finalized && isRunFinalStatus(finalized.status)
				? { status: finalized.status, error: finalized.lastError ?? null }
				: null
	};
}

type FinalizeExpectationArgs = {
	expectedStatus?: Infer<typeof vRunStatus>;
	expectedClaimId?: string;
};

export function matchesFinalizeExpectations(
	run: ExecutionRun,
	args: FinalizeExpectationArgs
): boolean {
	if (
		args.expectedStatus &&
		run.status !== args.expectedStatus &&
		!(isClaimedRunStatus(run.status) && isClaimedRunStatus(args.expectedStatus))
	) {
		return false;
	}

	if (
		args.expectedClaimId &&
		(run.claimId !== args.expectedClaimId || !isRunClaimLeaseActive(run, Date.now()))
	) {
		return false;
	}

	return true;
}

export async function finalizeRunRecord(
	ctx: MutationCtx,
	run: ExecutionRun,
	args: FinalizeRunArgs
): Promise<boolean> {
	const alreadyFinal = isRunFinalStatus(run.status);
	const finalStatus = alreadyFinal ? run.status : resolveRequestedFinalizeStatus(run, args.status);
	const completedAt = run.completedAt ?? Date.now();
	const lastError = alreadyFinal ? run.lastError : args.lastError;
	await cancelRunLifecycleCheck(ctx, run._id);
	await detachRunFromMachine(ctx, run);

	if (alreadyFinal) {
		await reconcileTerminalRun(
			ctx,
			{ ...run, status: finalStatus, lastError, completedAt },
			{
				completedAt,
				jobCursor: -1,
				questionCursor: -1
			}
		);

		if (run.activeJobId) {
			await patchRunExecution(ctx, run._id, { activeJobId: undefined });
		}

		return true;
	}

	await patchRunExecution(ctx, run._id, {
		claimExpiresAt: undefined,
		activeJobId: undefined
	});
	await setRunAndThreadStatus(ctx, run, finalStatus, {
		lastError: args.lastError,
		failureKind: finalStatus === 'failed' ? args.failureKind : undefined,
		completedAt
	});
	const latest = await getRunWithExecution(ctx.db, run._id);

	if (!latest) {
		return true;
	}

	await reconcileTerminalRun(ctx, latest, {
		completedAt,
		jobCursor: -1,
		questionCursor: -1
	});

	const thread = await ctx.db.get('threadRecords', run.threadId);
	await settleEmptyRootThread(ctx, thread);

	const baseProperties = {
		run_id: run._id,
		thread_id: run.threadId,
		is_subagent: thread?.parentThreadId !== undefined,
		status: finalStatus,
		failure_kind: finalStatus === 'failed' ? (args.failureKind ?? null) : null,
		duration_ms: completedAt - runStartedAt(run),
		model: run.selectedModel,
		provider: run.completionProvider ?? 'spikonado',
		reasoning_effort: run.reasoningEffort,
		requested_service_tier: requestedServiceTier(run),
		client: run.client ?? null,
		app_version: run.agentVersion ?? null
	};

	const properties = args.analyticsSummary
		? {
				...baseProperties,
				turns: args.analyticsSummary.turns,
				tool_calls: args.analyticsSummary.toolCalls,
				cost_usd: args.analyticsSummary.costUsd ?? null,
				input_tokens: args.analyticsSummary.inputTokens,
				output_tokens: args.analyticsSummary.outputTokens,
				cache_read_tokens: args.analyticsSummary.cacheReadTokens
			}
		: baseProperties;

	await posthog.capture(ctx, {
		distinctId: run.userId,
		event: 'run_finished',
		properties
	});

	return true;
}

async function settleEmptyRootThread(ctx: MutationCtx, thread: Doc<'threadRecords'> | null) {
	if (!thread || thread.parentThreadId !== undefined) return;

	if (((await getTranscriptState(ctx, thread._id))?.totalParts ?? 0) > 0) return;

	await settleRoot(ctx, thread);
}

export async function abandonRunRecord(ctx: MutationCtx, run: ExecutionRun): Promise<boolean> {
	return await finalizeRunRecord(ctx, run, {
		status: 'failed',
		lastError: RUN_ABANDONED_BY_MACHINE,
		failureKind: 'abandoned'
	});
}
