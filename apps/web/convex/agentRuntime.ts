import {
	action,
	internalMutation,
	mutation,
	query,
	type MutationCtx,
	type QueryCtx
} from '@convex/_generated/server';
import type { Doc } from '@convex/_generated/dataModel';
import { internal } from '@convex/_generated/api';
import { requestedServiceTier } from '@convex/lib/serviceTier';
import schema from '@convex/schema';
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { getOwnedRun, getOwnedThreadRecord } from '@convex/lib/access';
import { getExecutionRun, getExecutionRunRecord, getUserId } from '@convex/lib/auth';
import { latestRunForThread, patchRunExecution, type ExecutionRun } from '@convex/lib/runExecution';
import { GATEWAY_PROTOCOL_VERSION } from '@convex/lib/gatewayProtocol';
import { modelGatewayOrigin, modelGatewayTokenSecret } from '@convex/lib/gatewayFetch';
import { gatewayTokenExpiresAt, mintGatewayToken } from '@convex/lib/gatewayToken';
import { gatewayQuotaStatus } from '@convex/lib/quota';
import { vCompletionActor, vGetContextResult, vTranscriptMutationResult } from '@convex/lib/docs';
import {
	contextHandoffKey,
	existingContextSummaryPartCount,
	getProviderHandoff,
	stripReasoningThrough,
	throughPartNumberForHandoff,
	transcriptContext
} from '@convex/lib/contextHandoff';
import { getThreadContextTokens, setThreadContextTokens } from '@convex/lib/threadUsage';
import { recordModelCallUsage } from '@convex/lib/tokenUsage';
import {
	executorFinalizationResult,
	finalizeRunRecord,
	matchesFinalizeExpectations,
	vExecutorFinalizationResult
} from '@convex/lib/runFinalize';
import { requestRunCancellation, requestThreadTreeCancellation } from './runLifecycle';
import {
	recordCompletionTranscript,
	recordHiddenPrompts,
	recordPromptTranscript,
	recordToolTranscript
} from '@convex/lib/transcriptWrites';
import {
	PAYMENTS_MOVED_TO_AGENTCARD,
	agentError,
	toAgentToolConvexError
} from '@convex/lib/agentErrors';
import { setRunAndThreadStatus } from '@convex/lib/threadRunStatus';
import {
	createQueuedRunRecord,
	finalizeFailedQueuedStart,
	generateTitleAfterFirstPrompt,
	submissionReadiness,
	type ClientRunRequest
} from '@convex/lib/runCreate';
import { getUiPreferences } from '@convex/lib/uiPreferences';
import { enabledProviders, releasedClientProviders } from '@convex/lib/providerOrder';
import { beginExecutorJob } from '@convex/lib/toolJobs';
import { sectionOrder, workMembership } from '@convex/lib/workSections';
import { deriveLegacyCompletionWork } from '@convex/lib/legacyTranscriptWork';
import {
	getOrCreateTranscriptState,
	getPromptPart,
	hiddenPromptSourceKey,
	toolSourceKey
} from '@convex/lib/transcriptParts';
import { runHasBegun, runStartedAt } from '@convex/lib/runs';
import {
	assertRunAcceptsWork,
	canRegisterCompletionAttempt,
	canFinalizeAfterClaimFailure,
	canStartRunWithClaim,
	claimExpiresAt,
	isClaimedRunStatus,
	isCurrentCompletionAttempt,
	ownsActiveRunClaim,
	runAcceptsNewWork,
	RUN_CLAIM_LEASE_DURATION_MS
} from '@convex/lib/runLease';
import {
	isRunFinalStatus,
	retiredMandateToolKinds,
	vAnalyticsClient,
	vCurrentExecutorJobKind,
	vCurrentExecutorJobPayload,
	vCompletionProvider,
	vHiddenPrompt,
	vModelCallUsage,
	vReasoningEffort,
	vRunAnalyticsSummary,
	vRunFinalStatus,
	vRunStatus,
	vTranscriptCompletionItem,
	type HiddenPrompt,
	type TranscriptCompletionItem,
	type TranscriptPromptBody
} from '@convex/lib/validators';

type RunClaimPatch = {
	claimId: string;
	claimExpiresAt: number;
	completionAttemptSeq?: number;
};

const paymentToolJobKinds: ReadonlySet<string> = new Set([
	'card_checkout',
	'poll_checkout',
	'report_order'
]);

function isExpectedSectionKey(
	runId: Doc<'runs'>['_id'],
	claimId: string,
	attemptSeq: number,
	sectionKey: string,
	sectionOrdinal: number
) {
	const prefix = `agent:${runId}:${claimId}:`;
	const suffix = `:section:${sectionOrdinal}`;

	if (!sectionKey.startsWith(prefix) || !sectionKey.endsWith(suffix)) return false;
	const sectionAttempt = Number(sectionKey.slice(prefix.length, -suffix.length));

	return (
		Number.isSafeInteger(sectionAttempt) && sectionAttempt >= 0 && sectionAttempt <= attemptSeq
	);
}

const MAX_COMPLETION_ASSIGNMENTS = 256;

const vCreatedGatewayRun = v.object({
	created: v.boolean(),
	runId: v.id('runs'),
	threadId: v.id('threadRecords'),
	userId: v.string(),
	promptPart: v.optional(schema.doc('threadTranscriptParts'))
});

const vCreateGatewayRunResult = vCreatedGatewayRun.extend({
	gatewayUrl: v.string(),
	protocolVersion: v.number()
});

export const prepareSubmission = mutation({
	args: { threadId: v.id('threadRecords') },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const thread = await getOwnedThreadRecord(ctx.db, userId, args.threadId);

		return await submissionReadiness(ctx, thread._id);
	}
});

export const insertGatewayRun = internalMutation({
	args: {
		userId: v.string(),
		submissionId: v.string(),
		threadId: v.optional(v.id('threadRecords')),
		repositoryKey: v.optional(v.string()),
		prompt: v.string(),
		fileIds: v.array(v.id('files')),
		selectedModel: v.string(),
		completionProvider: vCompletionProvider,
		reasoningEffort: vReasoningEffort,
		serviceTier: v.optional(v.string()),
		fastMode: v.optional(v.boolean()),
		executionSecret: v.string(),
		agentVersion: v.optional(v.string()),
		client: v.optional(vAnalyticsClient),
		machineId: v.optional(v.string()),
		continuationOfRunId: v.optional(v.id('runs')),
		automaticRecovery: v.optional(v.boolean()),
		deferPrompt: v.optional(v.boolean())
	},
	returns: vCreatedGatewayRun,
	handler: async (ctx, args) => {
		return await createQueuedRunRecord(ctx, args);
	}
});

export const createGatewayRun = action({
	args: {
		submissionId: v.string(),
		threadId: v.optional(v.id('threadRecords')),
		repositoryKey: v.optional(v.string()),
		prompt: v.string(),
		fileIds: v.optional(v.array(v.id('files'))),
		storageIds: v.optional(v.array(v.string())),
		selectedModel: v.string(),
		completionProvider: vCompletionProvider,
		reasoningEffort: vReasoningEffort,
		serviceTier: v.optional(v.string()),
		fastMode: v.optional(v.boolean()),
		executionSecret: v.string(),
		agentVersion: v.optional(v.string()),
		client: v.optional(vAnalyticsClient),
		machineId: v.optional(v.string()),
		continuationOfRunId: v.optional(v.id('runs')),
		automaticRecovery: v.optional(v.boolean()),
		deferPrompt: v.optional(v.boolean())
	},
	returns: vCreateGatewayRunResult,
	handler: async (ctx, args): Promise<Infer<typeof vCreateGatewayRunResult>> => {
		const userId = await getUserId(ctx);

		if (args.storageIds?.length) throw new Error('File attachment was not found.');

		const gatewayUrl = modelGatewayOrigin();

		const request: ClientRunRequest = {
			userId,
			submissionId: args.submissionId,
			threadId: args.threadId,
			repositoryKey: args.repositoryKey,
			prompt: args.prompt,
			fileIds: args.fileIds ?? [],
			selectedModel: args.selectedModel,
			completionProvider: args.completionProvider,
			reasoningEffort: args.reasoningEffort,
			serviceTier: requestedServiceTier(args),
			executionSecret: args.executionSecret,
			agentVersion: args.agentVersion,
			client: args.client,
			machineId: args.machineId
		};

		if (args.deferPrompt) request.deferPrompt = true;

		if (args.continuationOfRunId) request.continuationOfRunId = args.continuationOfRunId;

		if (args.automaticRecovery) request.automaticRecovery = true;
		const created = await ctx.runMutation(internal.agentRuntime.insertGatewayRun, request);

		return {
			...created,
			gatewayUrl,
			protocolVersion: GATEWAY_PROTOCOL_VERSION
		};
	}
});

export const issueGatewayCredential = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string()
	},
	returns: v.object({
		token: v.string(),
		expiresAt: v.number()
	}),
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!runAcceptsNewWork(run, args.claimId, Date.now())) {
			throw agentError('RUN_NO_LONGER_ACTIVE');
		}

		if (
			(run.completionProvider ?? 'spikonado') !== 'spikonado' &&
			(await getProviderHandoff(ctx, run))?.completionProvider !== 'spikonado'
		) {
			throw new ConvexError('Run is not configured to use the Spikonado gateway.');
		}

		const quota = await gatewayQuotaStatus(ctx, run.userId);

		if (quota.exhausted) {
			throw new ConvexError({ code: 'USAGE_LIMIT_REACHED', message: quota.message });
		}

		const expiresAt = gatewayTokenExpiresAt();

		const token = await mintGatewayToken(modelGatewayTokenSecret(), {
			v: 1,
			userId: run.userId,
			exp: expiresAt
		});

		return { token, expiresAt };
	}
});

const startArgs = {
	claimId: v.string(),
	runId: v.id('runs'),
	executionSecret: v.string()
};

export async function startHandler(ctx: MutationCtx, args: ObjectType<typeof startArgs>) {
	const run = await getExecutionRun(ctx, args.runId, args.executionSecret);
	const now = Date.now();

	if (!canStartRunWithClaim(run, args.claimId, now)) {
		return { claimed: false, leaseDurationMs: RUN_CLAIM_LEASE_DURATION_MS };
	}

	// History is already prepared; future reads must not revive source reasoning.
	if (await getProviderHandoff(ctx, run)) {
		const reasoningCutoff = await throughPartNumberForHandoff(ctx, {
			threadId: run.threadId,
			runId: run._id,
			beforePrompt: true
		});

		const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);
		await stripReasoningThrough(ctx, thread, reasoningCutoff);
	}

	const isSameClaimRenewal = isClaimedRunStatus(run.status) && run.claimId === args.claimId;

	const claimPatch: RunClaimPatch = {
		claimId: args.claimId,
		claimExpiresAt: claimExpiresAt(now)
	};

	if (!isSameClaimRenewal) claimPatch.completionAttemptSeq = 0;
	await patchRunExecution(ctx, run._id, claimPatch);
	await setRunAndThreadStatus(ctx, run, 'running', { lastError: undefined });

	return { claimed: true, leaseDurationMs: RUN_CLAIM_LEASE_DURATION_MS };
}

export const start = mutation({
	args: startArgs,
	returns: v.object({
		claimed: v.boolean(),
		leaseDurationMs: v.number()
	}),
	handler: startHandler
});

const renewClaimArgs = {
	claimId: v.string(),
	runId: v.id('runs'),
	executionSecret: v.string()
};

export async function renewClaimHandler(ctx: MutationCtx, args: ObjectType<typeof renewClaimArgs>) {
	const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

	if (!ownsActiveRunClaim(run, args.claimId, Date.now())) {
		return { renewed: false, leaseDurationMs: RUN_CLAIM_LEASE_DURATION_MS };
	}

	await patchRunExecution(ctx, run._id, { claimExpiresAt: claimExpiresAt(Date.now()) });

	return { renewed: true, leaseDurationMs: RUN_CLAIM_LEASE_DURATION_MS };
}

export const renewClaim = mutation({
	args: renewClaimArgs,
	returns: v.object({
		renewed: v.boolean(),
		leaseDurationMs: v.number()
	}),
	handler: renewClaimHandler
});

function getContextResult(args: {
	run: Doc<'runs'>;
	thread: Doc<'threadRecords'>;
	prompt: string;
	pendingPrompt: TranscriptPromptBody | undefined;
	contextTokens: number | undefined;
	providerHandoff: Infer<typeof vGetContextResult>['providerHandoff'];
	providerPreferences: Infer<typeof vGetContextResult>['providerPreferences'];
	cwd: string | undefined;
	coAuthorCommits: boolean;
	restrictSubagentsToParentModel: boolean;
}): Infer<typeof vGetContextResult> {
	const result: Infer<typeof vGetContextResult> = {
		run: {
			_id: args.run._id,
			threadId: args.run.threadId,
			userId: args.run.userId,
			selectedModel: args.run.selectedModel,
			completionProvider: args.run.completionProvider,
			reasoningEffort: args.run.reasoningEffort,
			serviceTier: requestedServiceTier(args.run),
			fastMode: requestedServiceTier(args.run) === 'fast',
			startedAt: runStartedAt(args.run),
			continuationOfRunId: args.run.continuationOfRunId,
			parentThreadId: args.thread.parentThreadId,
			repositoryKey: args.thread.repositoryKey
		},
		providerPreferences: args.providerPreferences,
		prompt: args.prompt,
		coAuthorCommits: args.coAuthorCommits,
		restrictSubagentsToParentModel: args.restrictSubagentsToParentModel
	};

	if (args.contextTokens !== undefined) {
		result.contextTokens = args.contextTokens;
	}

	if (args.pendingPrompt !== undefined) result.pendingPrompt = args.pendingPrompt;

	if (args.providerHandoff !== undefined) result.providerHandoff = args.providerHandoff;

	if (args.cwd !== undefined) result.cwd = args.cwd;

	return result;
}

const getContextArgs = {
	runId: v.id('runs'),
	executionSecret: v.string(),
	knownProviders: v.optional(v.array(vCompletionProvider))
};

export async function getContextHandler(ctx: QueryCtx, args: ObjectType<typeof getContextArgs>) {
	const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);
	const contextTokens = await getThreadContextTokens(ctx, run.threadId);
	const promptPart = await getPromptPart(ctx, run.threadId, run._id);
	const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);
	const providerHandoff = await getProviderHandoff(ctx, run);
	const preferences = await getUiPreferences(ctx.db, run.userId);
	const knownProviders = args.knownProviders ?? releasedClientProviders;
	const providers = enabledProviders(preferences?.providerOrder, knownProviders);

	if (!promptPart?.prompt && !run.pendingPrompt && !run.continuationOfRunId) {
		throw new Error('Run does not contain a user prompt.');
	}

	return getContextResult({
		run,
		thread,
		prompt: promptPart?.prompt?.text ?? '',
		pendingPrompt: run.pendingPrompt,
		contextTokens,
		providerHandoff:
			providerHandoff && providers.includes(providerHandoff.completionProvider)
				? providerHandoff
				: undefined,
		providerPreferences: {
			enabledProviders: providers,
			restrictSubagentsToProvider: false
		},
		cwd: thread.cwd,
		coAuthorCommits: preferences?.coAuthorCommits ?? true,
		restrictSubagentsToParentModel: preferences?.restrictSubagentsToParentModel ?? false
	});
}

export const getContext = query({
	args: getContextArgs,
	returns: vGetContextResult,
	handler: getContextHandler
});

const isFinishedArgs = {
	runId: v.id('runs'),
	executionSecret: v.string()
};

export async function isFinishedHandler(ctx: QueryCtx, args: ObjectType<typeof isFinishedArgs>) {
	const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);

	return isRunFinalStatus(run.status) || run.cancellationRequestedAt !== undefined;
}

export const isFinished = query({
	args: isFinishedArgs,
	returns: v.boolean(),
	handler: isFinishedHandler
});

export const completionActor = query({
	args: {
		runId: v.id('runs'),
		executionSecret: v.string()
	},
	returns: vCompletionActor,
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);
		const userId = run.userId;

		const actor: Infer<typeof vCompletionActor> = {
			userId,
			threadId: run.threadId,
			status: run.status
		};

		if (run.claimId) actor.claimId = run.claimId;

		if (run.claimExpiresAt) actor.claimExpiresAt = run.claimExpiresAt;

		return actor;
	}
});

const vHandoffSummary = {
	summary: v.string(),
	completionAttemptSeq: v.number(),
	handoffCalls: v.optional(v.array(vModelCallUsage))
};

async function recordContextHandoff(
	ctx: MutationCtx,
	run: ExecutionRun,
	args: {
		claimId: string;
		summary: string;
		completionAttemptSeq: number;
		beforePrompt?: boolean;
		handoffCalls?: Infer<typeof vModelCallUsage>[];
		workspaceContext?: HiddenPrompt[];
	}
): Promise<Doc<'threadTranscriptParts'>[] | null> {
	if (!isCurrentCompletionAttempt(run, args.claimId, args.completionAttemptSeq)) {
		return null;
	}

	if (!args.summary.trim()) {
		throw new Error('Invalid context handoff.');
	}

	const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);
	const state = await getOrCreateTranscriptState(ctx, run.threadId);
	const context = transcriptContext(state, thread);

	const partCount =
		(await throughPartNumberForHandoff(ctx, {
			threadId: run.threadId,
			runId: run._id,
			beforePrompt: args.beforePrompt ?? false
		})) + 1;

	const handoffKey = contextHandoffKey(run._id, args.claimId, args.completionAttemptSeq);
	const existingPartCount = existingContextSummaryPartCount(context);

	if (existingPartCount !== undefined && partCount < existingPartCount) {
		throw new Error('Invalid context handoff cutoff.');
	}

	if (context.contextSummaryHandoffKey === handoffKey) {
		if (context.contextSummary !== args.summary) {
			throw new Error('Conflicting context handoff retry.');
		}

		return await recordHiddenPrompts(ctx, {
			threadId: thread._id,
			runId: run._id,
			idempotencyScope: handoffKey,
			prompts: args.workspaceContext ?? []
		});
	}

	await ctx.db.patch('threadTranscriptStates', state._id, {
		contextSummary: args.summary,
		contextSummaryPartCount: partCount,
		contextSummaryHandoffKey: handoffKey
	});

	const parts = await recordHiddenPrompts(ctx, {
		threadId: thread._id,
		runId: run._id,
		idempotencyScope: handoffKey,
		prompts: args.workspaceContext ?? []
	});

	for (const [index, call] of (args.handoffCalls ?? []).entries()) {
		await recordModelCallUsage(ctx, thread, {
			run,
			eventId: `handoff:${args.claimId}:${args.completionAttemptSeq}:${index}`,
			call
		});
	}

	await setThreadContextTokens(ctx, thread, undefined);

	return parts;
}

/** Persist the hidden handoff after all covered visible parts have been finalized. */
export const saveContextHandoff = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		...vHandoffSummary,
		beforePrompt: v.optional(v.boolean()),
		processedTokens: v.optional(v.number()),
		returnParts: v.optional(v.boolean()),
		/** Shown after the summary; parts before the cutoff no longer reach the model. */
		workspaceContext: v.optional(v.array(vHiddenPrompt))
	},
	returns: v.union(v.boolean(), vTranscriptMutationResult),
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!ownsActiveRunClaim(run, args.claimId, Date.now())) {
			return args.returnParts ? { accepted: false, parts: [] } : false;
		}

		const parts = await recordContextHandoff(ctx, run, args);

		return args.returnParts ? { accepted: parts !== null, parts: parts ?? [] } : parts !== null;
	}
});

/**
 * Writes what the model sees before the run's first call, in model order: an
 * optional handoff summary, the workspace context, then the run's prompt.
 */
export const beginRun = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		workspaceContext: v.array(vHiddenPrompt),
		handoff: v.optional(v.object(vHandoffSummary)),
		returnParts: v.optional(v.boolean())
	},
	returns: v.union(v.boolean(), vTranscriptMutationResult),
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!ownsActiveRunClaim(run, args.claimId, Date.now())) {
			return args.returnParts ? { accepted: false, parts: [] } : false;
		}

		const hiddenScope = args.handoff
			? contextHandoffKey(run._id, args.claimId, args.handoff.completionAttemptSeq)
			: `${run._id}:${args.claimId}`;

		if (run.cancellationRequestedAt !== undefined) {
			const prompt = runHasBegun(run) ? await getPromptPart(ctx, run.threadId, run._id) : null;
			const accepted = prompt !== null;

			if (!args.returnParts) return accepted;

			const hidden = await Promise.all(
				args.workspaceContext.map((entry) =>
					ctx.db
						.query('threadTranscriptParts')
						.withIndex('by_threadId_and_sourceKey', (query) =>
							query
								.eq('threadId', run.threadId)
								.eq('sourceKey', hiddenPromptSourceKey(hiddenScope, entry.kind))
						)
						.unique()
				)
			);

			return {
				accepted,
				parts: [...hidden.filter((part) => part !== null), ...(prompt ? [prompt] : [])]
			};
		}

		let parts: Doc<'threadTranscriptParts'>[];

		if (args.handoff) {
			const handoff = await recordContextHandoff(ctx, run, {
				...args.handoff,
				claimId: args.claimId,
				workspaceContext: args.workspaceContext
			});

			if (handoff === null) return args.returnParts ? { accepted: false, parts: [] } : false;
			parts = handoff;
		} else {
			parts = await recordHiddenPrompts(ctx, {
				threadId: run.threadId,
				runId: run._id,
				idempotencyScope: hiddenScope,
				prompts: args.workspaceContext
			});
		}

		if (run.pendingPrompt) {
			const promptPart = await recordPromptTranscript(ctx, {
				threadId: run.threadId,
				runId: run._id,
				prompt: run.pendingPrompt
			});

			await ctx.db.patch('runs', run._id, { pendingPrompt: undefined });
			const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);
			await generateTitleAfterFirstPrompt(ctx, thread, promptPart);
			parts.push(promptPart);
		} else {
			const prompt = await getPromptPart(ctx, run.threadId, run._id);

			if (prompt) parts.push(prompt);
		}

		return args.returnParts ? { accepted: true, parts } : true;
	}
});

export const omitReasoningReplay = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		beforePrompt: v.optional(v.boolean())
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!ownsActiveRunClaim(run, args.claimId, Date.now())) return false;

		const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);

		const throughPartNumber = await throughPartNumberForHandoff(ctx, {
			threadId: run.threadId,
			runId: run._id,
			beforePrompt: args.beforePrompt ?? false
		});

		await stripReasoningThrough(ctx, thread, throughPartNumber);

		return true;
	}
});

export const fallBackToProvider = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		executionSecret: v.string(),
		completionProvider: vCompletionProvider
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!runAcceptsNewWork(run, args.claimId, Date.now())) return false;

		const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);

		// The next provider cannot replay the failed provider's reasoning.
		const throughPartNumber = await throughPartNumberForHandoff(ctx, {
			threadId: run.threadId,
			runId: run._id,
			beforePrompt: false
		});

		await ctx.db.patch('runs', run._id, { completionProvider: args.completionProvider });
		await stripReasoningThrough(ctx, thread, throughPartNumber);

		return true;
	}
});

const registerCompletionAttemptArgs = {
	runId: v.id('runs'),
	claimId: v.string(),
	attemptSeq: v.number(),
	supersededStreamIds: v.optional(v.array(v.string())),
	executionSecret: v.string()
};

export async function registerCompletionAttemptHandler(
	ctx: MutationCtx,
	args: ObjectType<typeof registerCompletionAttemptArgs>
) {
	const run = await getExecutionRun(ctx, args.runId, args.executionSecret);
	assertRunAcceptsWork(run, args.claimId, Date.now());

	if (!canRegisterCompletionAttempt(run, args.claimId, args.attemptSeq)) {
		throw agentError('COMPLETION_STREAM_SUPERSEDED');
	}

	await patchRunExecution(ctx, run._id, { completionAttemptSeq: args.attemptSeq });
}

export const registerCompletionAttempt = mutation({
	args: registerCompletionAttemptArgs,
	returns: v.null(),
	handler: registerCompletionAttemptHandler
});

/** Counts every call the provider completed, including ones whose turn never reaches the transcript. */
export const recordModelCall = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		callSeq: v.number(),
		call: vModelCallUsage,
		executionSecret: v.string()
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const run = await getExecutionRunRecord(ctx, args.runId, args.executionSecret);
		const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);

		await recordModelCallUsage(ctx, thread, {
			run,
			eventId: `call:${args.claimId}:${args.callSeq}`,
			call: args.call
		});

		return null;
	}
});

function itemNeedsWorkRange(
	item: TranscriptCompletionItem,
	invocation: { sectionKey?: string } | undefined
): boolean {
	return item.type === 'reasoning' ? item.text.trim() !== '' : invocation?.sectionKey !== undefined;
}

function existingJobConflicts(
	job: Doc<'executorJobs'> | null,
	expected: {
		callId: string;
		sectionKey?: string;
		attemptSeq: number;
		streamId: string;
	}
): boolean {
	if (!job) return false;

	return (
		job.callId !== expected.callId ||
		job.sectionKey !== expected.sectionKey ||
		job.attemptSeq !== expected.attemptSeq ||
		job.streamId !== expected.streamId
	);
}

export const finalizeCompletionCall = mutation({
	args: {
		runId: v.id('runs'),
		claimId: v.string(),
		attemptSeq: v.number(),
		streamId: v.string(),
		items: v.array(vTranscriptCompletionItem),
		work: v.optional(workMembership),
		toolInvocations: v.optional(
			v.array(
				v.object({
					callId: v.string(),
					toolInvocationId: v.string(),
					sectionKey: v.optional(v.string())
				})
			)
		),
		sections: v.optional(v.array(sectionOrder)),
		returnParts: v.optional(v.boolean()),
		usage: v.optional(
			v.object({
				contextTokens: v.number(),
				processedTokens: v.optional(v.number()),
				call: v.optional(vModelCallUsage)
			})
		),
		executionSecret: v.string()
	},
	returns: v.union(
		schema.doc('threadTranscriptParts'),
		v.null(),
		v.object({
			completion: v.union(schema.doc('threadTranscriptParts'), v.null()),
			parts: v.array(schema.doc('threadTranscriptParts'))
		})
	),
	handler: async (ctx, input) => {
		const run = await getExecutionRun(ctx, input.runId, input.executionSecret);
		assertRunAcceptsWork(run, input.claimId, Date.now());

		if (!isCurrentCompletionAttempt(run, input.claimId, input.attemptSeq)) {
			return input.returnParts ? { completion: null, parts: [] } : null;
		}

		const assignments =
			input.work === undefined
				? await deriveLegacyCompletionWork(ctx, { ...input, threadId: run.threadId })
				: {
						work: input.work,
						toolInvocations: input.toolInvocations ?? []
					};

		const args = { ...input, ...assignments };

		if (
			args.work.ranges.length > MAX_COMPLETION_ASSIGNMENTS ||
			args.toolInvocations.length > MAX_COMPLETION_ASSIGNMENTS
		) {
			throw new Error('Too many completion assignments.');
		}

		const invocationIds = new Set<string>();
		const existingJobs: Doc<'executorJobs'>[] = [];

		for (const invocation of args.toolInvocations) {
			if (invocationIds.has(invocation.toolInvocationId)) {
				throw new Error('Duplicate tool invocation assignment.');
			}

			invocationIds.add(invocation.toolInvocationId);

			const job = await ctx.db
				.query('executorJobs')
				.withIndex('by_runId_and_toolInvocationId', (q) =>
					q.eq('runId', run._id).eq('toolInvocationId', invocation.toolInvocationId)
				)
				.unique();

			if (
				existingJobConflicts(job, {
					callId: invocation.callId,
					sectionKey: invocation.sectionKey,
					attemptSeq: args.attemptSeq,
					streamId: args.streamId
				})
			) {
				throw new Error('Invalid tool invocation assignment.');
			}

			if (job) existingJobs.push(job);
		}

		const completionToolCalls = args.items.flatMap((item) =>
			item.type === 'tool-call' ? [item] : []
		);

		if (
			completionToolCalls.length !== args.toolInvocations.length ||
			completionToolCalls.some(
				(item, index) =>
					item.callId !== args.toolInvocations[index]?.callId ||
					(item.toolInvocationId !== undefined &&
						item.toolInvocationId !== args.toolInvocations[index]?.toolInvocationId)
			)
		) {
			throw new Error('Incomplete tool invocation assignments.');
		}

		const invocationsByItem = new Map<number, (typeof args.toolInvocations)[number]>();
		let invocationIndex = 0;

		for (const [index, item] of args.items.entries()) {
			if (item.type === 'tool-call') {
				invocationsByItem.set(index, args.toolInvocations[invocationIndex++]);
			}
		}

		const assignedItems = new Set<number>();

		for (const range of args.work.ranges) {
			for (let index = range.start; index < range.end; index++) {
				const item = args.items[index];
				const invocation = invocationsByItem.get(index);

				if (!item || assignedItems.has(index) || !itemNeedsWorkRange(item, invocation)) {
					throw new Error('Invalid work assignment.');
				}

				if (item.type === 'tool-call' && invocation?.sectionKey !== range.sectionKey) {
					throw new Error('Tool call assigned to a different section.');
				}

				assignedItems.add(index);
			}
		}

		for (const [index, item] of args.items.entries()) {
			if (itemNeedsWorkRange(item, invocationsByItem.get(index)) && !assignedItems.has(index)) {
				throw new Error('Missing work assignment.');
			}
		}

		const completionResult = await recordCompletionTranscript(ctx, {
			threadId: run.threadId,
			runId: run._id,
			streamId: args.streamId,
			items: args.items,
			work: args.work,
			toolInvocations: args.toolInvocations
		});

		const part = completionResult?.part ?? null;
		const settledParts: Doc<'threadTranscriptParts'>[] = [];

		for (const job of existingJobs) {
			const settledPart = await recordToolTranscript(ctx, {
				threadId: run.threadId,
				runId: run._id,
				job,
				preserveExistingDisplay: true
			});

			if (settledPart) settledParts.push(settledPart);
		}

		if (part) {
			if (completionResult?.inserted) {
				const completionProvider = run.completionProvider ?? 'spikonado';

				if (run.lastCompletionProvider !== completionProvider) {
					await ctx.db.patch('runs', run._id, { lastCompletionProvider: completionProvider });
				}
			}

			if (args.usage) {
				const thread = await getOwnedThreadRecord(ctx.db, run.userId, run.threadId);
				await setThreadContextTokens(ctx, thread, args.usage.contextTokens);

				if (args.usage.call) {
					await recordModelCallUsage(ctx, thread, {
						run,
						eventId: `turn:${args.claimId}:${args.attemptSeq}`,
						call: args.usage.call
					});
				}
			}
		}

		return args.returnParts
			? { completion: part, parts: [...(part ? [part] : []), ...settledParts] }
			: part;
	}
});

export const requestCancellation = mutation({
	args: { runId: v.id('runs') },
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const run = await getOwnedRun(ctx.db, userId, args.runId);
		const thread = await getOwnedThreadRecord(ctx.db, userId, run.threadId);

		if (thread.parentThreadId !== undefined) {
			const latest = await latestRunForThread(ctx.db, thread._id);

			if (latest?._id === run._id || latest?.continuationOfRunId === run._id) {
				return (await requestThreadTreeCancellation(ctx, thread)).cancelled;
			}
		}

		return await requestRunCancellation(ctx, run);
	}
});

export const finalizeExecutorRun = mutation({
	args: {
		expectedStatus: v.optional(vRunStatus),
		expectedClaimId: v.optional(v.string()),
		runId: v.id('runs'),
		text: v.optional(v.string()),
		status: vRunFinalStatus,
		lastError: v.optional(v.string()),
		failureKind: v.optional(v.literal('usage_limit')),
		analyticsSummary: v.optional(vRunAnalyticsSummary),
		executionSecret: v.string()
	},
	returns: vExecutorFinalizationResult,
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!matchesFinalizeExpectations(run, args)) {
			return await executorFinalizationResult(ctx, run, false);
		}

		if (
			args.status === 'cancelled' &&
			!isRunFinalStatus(run.status) &&
			run.cancellationRequestedAt === undefined
		) {
			const thread = await ctx.db.get('threadRecords', run.threadId);

			if (thread?.parentThreadId !== undefined) {
				await requestThreadTreeCancellation(ctx, thread);
			}
		}

		const accepted = await finalizeRunRecord(ctx, run, {
			status: args.status,
			lastError: args.lastError,
			analyticsSummary: args.analyticsSummary
		});

		return executorFinalizationResult(ctx, run, accepted);
	}
});

export const finalizeFailedStart = mutation({
	args: {
		submissionId: v.string(),
		threadId: v.optional(v.id('threadRecords')),
		prompt: v.optional(v.string()),
		storageIds: v.optional(v.array(v.id('_storage'))),
		selectedModel: v.string(),
		completionProvider: vCompletionProvider,
		reasoningEffort: vReasoningEffort,
		serviceTier: v.optional(v.string()),
		fastMode: v.optional(v.boolean()),
		text: v.optional(v.string()),
		lastError: v.string(),
		executionSecret: v.string()
	},
	// `finalized`: the queued run was terminalized. `pending`: nothing is
	// visible for the capability, so createGatewayRun may still be in flight.
	// `standDown`: the run belongs to another executor or is past the queued
	// stage, so the caller stops without terminalizing it.
	returns: v.union(v.literal('finalized'), v.literal('pending'), v.literal('standDown')),
	handler: async (ctx, args) => {
		return await finalizeFailedQueuedStart(ctx, args);
	}
});

export const finalizeClaimFailure = mutation({
	args: {
		claimId: v.string(),
		runId: v.id('runs'),
		text: v.optional(v.string()),
		lastError: v.string(),
		executionSecret: v.string()
	},
	returns: vExecutorFinalizationResult,
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		const accepted =
			canFinalizeAfterClaimFailure(run, args.claimId) &&
			(await finalizeRunRecord(ctx, run, { status: 'failed', lastError: args.lastError }));

		return executorFinalizationResult(ctx, run, accepted);
	}
});

const beginToolJobArgs = {
	claimId: v.string(),
	runId: v.id('runs'),
	kind: vCurrentExecutorJobKind,
	callId: v.optional(v.string()),
	toolInvocationId: v.string(),
	sectionKey: v.optional(v.string()),
	sectionOrdinal: v.optional(v.number()),
	attemptSeq: v.number(),
	streamId: v.string(),
	payload: vCurrentExecutorJobPayload,
	executionSecret: v.string()
};

export async function beginToolJobHandler(
	ctx: MutationCtx,
	args: ObjectType<typeof beginToolJobArgs>
) {
	try {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);
		assertRunAcceptsWork(run, args.claimId, Date.now());

		if (!isCurrentCompletionAttempt(run, args.claimId, args.attemptSeq)) {
			throw agentError('COMPLETION_STREAM_SUPERSEDED');
		}

		if (retiredMandateToolKinds.has(args.kind)) {
			throw new Error(PAYMENTS_MOVED_TO_AGENTCARD);
		}

		if (paymentToolJobKinds.has(args.kind)) {
			const thread = await ctx.db.get('threadRecords', run.threadId);

			if (thread?.parentThreadId !== undefined) {
				throw new Error('Payment tools are not available to subagents.');
			}
		}

		if (
			(args.sectionKey !== undefined || args.sectionOrdinal !== undefined) &&
			(args.sectionKey === undefined ||
				args.sectionOrdinal === undefined ||
				!isExpectedSectionKey(
					run._id,
					args.claimId,
					args.attemptSeq,
					args.sectionKey,
					args.sectionOrdinal
				))
		) {
			throw new Error('Invalid section identity.');
		}

		const job = await beginExecutorJob(ctx, {
			run,
			claimId: args.claimId,
			kind: args.kind,
			payload: args.payload,
			callId: args.callId,
			toolInvocationId: args.toolInvocationId,
			sectionKey: args.sectionKey,
			sectionOrdinal: args.sectionOrdinal,
			attemptSeq: args.attemptSeq,
			streamId: args.streamId
		});

		const started = await ctx.db
			.query('threadTranscriptParts')
			.withIndex('by_threadId_and_sourceKey', (query) =>
				query
					.eq('threadId', run.threadId)
					.eq('sourceKey', toolSourceKey(args.toolInvocationId, 'started'))
			)
			.unique();

		return { ...job, parts: started ? [started] : [] };
	} catch (error) {
		throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
	}
}

export const beginToolJob = mutation({
	args: beginToolJobArgs,
	returns: v.object({
		jobId: v.id('executorJobs'),
		sequence: v.number(),
		/** The started part, so a local run caches every part it causes. */
		parts: v.array(schema.doc('threadTranscriptParts'))
	}),
	handler: beginToolJobHandler
});
