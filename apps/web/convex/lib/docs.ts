import { v } from 'convex/values';
import schema from '@convex/schema';
import {
	vAgentQuestionDetail,
	vAgentQuestionStatus,
	vAskQuestionAnswer,
	vAskQuestionOption,
	vCompletionProvider,
	vRunStatus,
	vSubscriptionTier,
	vTranscriptPromptBody
} from '@convex/lib/validators';

export const vTranscriptStateResult = v.object({
	threadId: v.id('threadRecords'),
	totalParts: v.number(),
	historyFromNumber: v.number(),
	contextSummary: v.optional(v.string()),
	reasoningStrippedThroughPartNumber: v.optional(v.number())
});

export const vTranscriptPartsResult = v.object({
	threadId: v.id('threadRecords'),
	parts: v.array(schema.doc('threadTranscriptParts'))
});

export const vTranscriptMutationResult = v.object({
	accepted: v.boolean(),
	parts: v.array(schema.doc('threadTranscriptParts'))
});

export const vAgentQuestionSnapshot = v.object({
	threadId: v.id('threadRecords'),
	questionId: v.id('agentQuestions'),
	question: v.string(),
	options: v.array(vAskQuestionOption),
	detail: v.optional(vAgentQuestionDetail),
	status: vAgentQuestionStatus,
	answer: v.optional(vAskQuestionAnswer),
	sequence: v.number(),
	timeoutAt: v.optional(v.number())
});

export const vThreadRecord = schema
	.doc('threadRecords')
	.extend({ serviceTier: v.string(), fastMode: v.boolean() });

export const vProviderHandoff = schema.doc('runs').pick('selectedModel', 'reasoningEffort').extend({
	completionProvider: vCompletionProvider,
	serviceTier: v.string(),
	fastMode: v.boolean()
});

export const vGetContextResult = v.object({
	run: schema
		.doc('runs')
		.pick(
			'_id',
			'threadId',
			'userId',
			'selectedModel',
			'completionProvider',
			'reasoningEffort',
			'continuationOfRunId'
		)
		.extend({
			startedAt: v.number(),
			serviceTier: v.string(),
			fastMode: v.boolean(),
			parentThreadId: v.optional(v.id('threadRecords')),
			repositoryKey: v.string()
		}),
	providerPreferences: v.object({
		enabledProviders: v.array(vCompletionProvider),
		restrictSubagentsToProvider: v.boolean()
	}),
	prompt: v.string(),
	/** Set until the run begins; the agent sends it to the model as the run's prompt. */
	pendingPrompt: v.optional(vTranscriptPromptBody),
	contextTokens: v.optional(v.number()),
	providerHandoff: v.optional(vProviderHandoff),
	cwd: v.optional(v.string()),
	coAuthorCommits: v.boolean(),
	restrictSubagentsToParentModel: v.boolean()
});

export const vCompletionActor = v.object({
	userId: v.string(),
	threadId: v.id('threadRecords'),
	status: vRunStatus,
	claimId: v.optional(v.string()),
	claimExpiresAt: v.optional(v.number())
});

export {
	vSelectedThreadLifecycle,
	vSelectedThreadLifecyclePhase,
	vSelectedThreadLifecycleRun
} from '@convex/lib/runCancellation';

export const vMyUsage = v.object({
	tier: vSubscriptionTier,
	tierLabel: v.string(),
	exhausted: v.boolean(),
	resetsAt: v.union(v.number(), v.null()),
	meters: v.array(
		v.object({
			id: v.literal('modelUsage'),
			label: v.string(),
			used: v.number(),
			limit: v.number(),
			resetsAt: v.union(v.number(), v.null())
		})
	),
	credits: v.optional(
		v.object({ remaining: v.number(), nextExpiresAt: v.number(), nextExpiringAmount: v.number() })
	)
});
