import { vWorkId } from '@convex-dev/workpool';
import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { vPrice } from '@convex/lib/pricingValidators';
import { workMembership } from '@convex/lib/workSections';
import { vProviderOrderEntry } from '@convex/lib/providerOrder';
import { vInbox } from '@convex/lib/inboxState';
import { vThreadTitleModel } from '@convex/lib/uiPreferences';
import { vRetentionPeriod } from '@convex/lib/threadRetention';
import {
	vAgentQuestionDetail,
	vAgentQuestionStatus,
	vAnalyticsClient,
	vAskQuestionAnswer,
	vAskQuestionOption,
	vCompletionProvider,
	vStoredExecutorJobKind,
	vExecutorJobPayload,
	vStoredExecutorJobResult,
	vExecutorJobStatus,
	vLinkedPullRequest,
	vMcpServerAuth,
	vMcpServerStatus,
	vMcpToolPolicy,
	vModelCallUsage,
	vPaymentOutcome,
	vPurchaseStatus,
	vReasoningEffort,
	vRunFailureKind,
	vRunStatus,
	vTokenUsageTotals,
	vSubscriptionStatus,
	vTokenEndpointAuthMethod,
	vTranscriptCompletionBody,
	vTranscriptPartKind,
	vTranscriptPromptBody,
	vTranscriptToolBody,
	vTranscriptBlob
} from '@convex/lib/validators';

const transcriptContextFields = {
	contextSummary: v.optional(v.string()),
	contextSummaryPartCount: v.optional(v.number()),
	contextSummaryHandoffKey: v.optional(v.string()),
	reasoningStrippedThroughPartNumber: v.optional(v.number())
};

export default defineSchema({
	signupHandoffs: defineTable({
		tokenHash: v.bytes(),
		userId: v.string(),
		client: vAnalyticsClient,
		acquisitionId: v.optional(v.string())
	})
		.index('by_tokenHash', ['tokenHash'])
		.index('by_acquisitionId', ['acquisitionId']),
	users: defineTable({
		subject: v.string(),
		tokenIdentifier: v.string(),
		email: v.string(),
		dodoCustomerId: v.optional(v.string()),
		grantedTier: v.optional(v.string())
	})
		.index('by_subject', ['subject'])
		.index('by_dodoCustomerId', ['dodoCustomerId']),
	machines: defineTable({
		userId: v.string(),
		machineId: v.string(),
		friendlyName: v.string(),
		platform: v.string(),
		platformVersion: v.string(),
		architecture: v.string(),
		hostname: v.string(),
		appVersion: v.string(),
		processId: v.string(),
		lastSeenAt: v.optional(v.number()),
		runIds: v.array(v.id('runs')),
		updatedAt: v.number()
	}).index('by_userId_and_machineId', ['userId', 'machineId']),
	mcpServers: defineTable({
		userId: v.string(),
		// `built-in:<catalog id>` or `custom:<id>`.
		integrationId: v.string(),
		// Custom servers only; built-in names come from the catalog.
		name: v.optional(v.string()),
		url: v.string(),
		// Rows from before `migrations:prefixMcpServerIds`.
		catalogId: v.optional(v.string()),
		auth: vMcpServerAuth,
		headerNames: v.array(v.string()),
		status: vMcpServerStatus
	}).index('by_userId_and_integrationId', ['userId', 'integrationId']),
	integrationPreferences: defineTable({
		userId: v.string(),
		id: v.string(),
		enabled: v.boolean()
	}).index('by_userId_and_id', ['userId', 'id']),
	mcpToolPolicies: defineTable({
		userId: v.string(),
		integrationId: v.string(),
		tool: v.string(),
		policy: vMcpToolPolicy
	}).index('by_userId_and_integrationId_and_tool', ['userId', 'integrationId', 'tool']),
	// Dynamically registered clients, shared by every user of an authorization server.
	mcpOAuthClients: defineTable({
		issuer: v.string(),
		customOrigin: v.optional(v.string()),
		clientId: v.string(),
		clientVaultName: v.optional(v.string()),
		tokenEndpointAuthMethod: vTokenEndpointAuthMethod
	}).index('by_issuer_and_customOrigin', ['issuer', 'customOrigin']),
	mcpOAuthStates: defineTable({
		customOrigin: v.optional(v.string()),
		state: v.string(),
		userId: v.string(),
		integrationId: v.string(),
		codeVerifier: v.string(),
		clientId: v.string(),
		clientVaultName: v.optional(v.string()),
		tokenEndpointAuthMethod: vTokenEndpointAuthMethod,
		issuer: v.string(),
		issuerParameterRequired: v.boolean(),
		tokenEndpoint: v.string(),
		resource: v.string(),
		expiresAt: v.number()
	}).index('by_state', ['state']),
	tiers: defineTable({
		tierId: v.string(),
		label: v.string(),
		monthly: v.number(),
		description: v.optional(v.string()),
		features: v.optional(v.array(v.string())),
		displayOrder: v.optional(v.number()),
		highlighted: v.optional(v.boolean()),
		monthlyProductId: v.optional(v.string()),
		annualProductId: v.optional(v.string()),
		monthlyPrice: v.optional(vPrice),
		annualPrice: v.optional(vPrice),
		storageBytes: v.optional(v.number())
	})
		.index('by_tierId', ['tierId'])
		.index('by_monthlyProductId', ['monthlyProductId'])
		.index('by_annualProductId', ['annualProductId']),
	subscriptions: defineTable({
		userId: v.string(),
		dodoSubscriptionId: v.string(),
		dodoProductId: v.optional(v.string()),
		status: vSubscriptionStatus,
		billingPeriodStart: v.optional(v.number()),
		billingPeriodEnd: v.optional(v.number()),
		cancelAtNextBillingDate: v.optional(v.boolean()),
		syncedAt: v.number()
	})
		.index('by_userId', ['userId'])
		.index('by_dodoSubscriptionId', ['dodoSubscriptionId'])
		.index('by_status_and_billingPeriodEnd', ['status', 'billingPeriodEnd']),
	usage: defineTable({
		userId: v.string(),
		windowStart: v.number(),
		used: v.number()
	}).index('by_userId_and_windowStart', ['userId', 'windowStart']),
	usageDebts: defineTable({
		userId: v.string(),
		units: v.number()
	}).index('by_userId', ['userId']),
	gatewayDebits: defineTable({
		userId: v.string(),
		requestId: v.string()
	}).index('by_userId_and_requestId', ['userId', 'requestId']),
	apiKeys: defineTable({
		userId: v.string(),
		name: v.string(),
		hash: v.string(),
		displayPrefix: v.string(),
		revokedAt: v.optional(v.number())
	})
		.index('by_userId_and_revokedAt', ['userId', 'revokedAt'])
		.index('by_hash', ['hash']),
	creditPacks: defineTable(v.any()),
	creditGrants: defineTable({
		userId: v.string(),
		paymentId: v.string(),
		productId: v.optional(v.string()),
		units: v.number(),
		used: v.number(),
		expiresAt: v.number(),
		revokedAt: v.optional(v.number())
	})
		.index('by_paymentId', ['paymentId'])
		.index('by_userId_and_expiresAt', ['userId', 'expiresAt']),
	// Dodo's on-demand subscriptions authorize charges but never grant a plan.
	creditMandates: defineTable({
		userId: v.string(),
		dodoSubscriptionId: v.string(),
		usable: v.boolean(),
		syncedAt: v.number()
	})
		.index('by_userId_and_usable', ['userId', 'usable'])
		.index('by_dodoSubscriptionId', ['dodoSubscriptionId']),
	// Charges to a mandate. A pending row without a `paymentId` has an unknown outcome and is never
	// failed automatically, because Dodo may still record the payment.
	topUps: defineTable({
		userId: v.string(),
		attemptId: v.string(),
		creditCents: v.number(),
		dodoSubscriptionId: v.string(),
		status: vPaymentOutcome,
		paymentId: v.optional(v.string())
	})
		.index('by_userId_and_attemptId', ['userId', 'attemptId'])
		.index('by_userId_and_status', ['userId', 'status']),
	dodoWebhookEvents: defineTable({
		seq: v.number(),
		environment: v.string(),
		webhookId: v.string(),
		eventType: v.string(),
		eventAt: v.optional(v.number()),
		receivedAt: v.number(),
		subscriptionId: v.optional(v.string()),
		productId: v.optional(v.string()),
		customerId: v.optional(v.string()),
		payload: v.optional(v.string()),
		attempts: v.number(),
		duplicateCount: v.optional(v.number()),
		nextAttemptAt: v.optional(v.number()),
		outcome: v.union(
			v.literal('pending'),
			v.literal('applied'),
			v.literal('stale'),
			v.literal('noop'),
			v.literal('unsupported'),
			v.literal('unresolved'),
			v.literal('competing'),
			v.literal('failed')
		),
		outcomeDetail: v.optional(v.string()),
		processedAt: v.optional(v.number()),
		workId: v.optional(vWorkId)
	}).index('by_outcome_and_nextAttemptAt', ['outcome', 'nextAttemptAt']),
	uiPreferences: defineTable({
		userId: v.string(),
		theme: v.union(v.literal('light'), v.literal('dark')),
		automaticThreadTitles: v.optional(v.boolean()),
		threadTitleModel: v.optional(vThreadTitleModel),
		automaticAgentContinuation: v.optional(v.boolean()),
		settleMergedThreads: v.optional(v.boolean()),
		providerOrder: v.optional(v.array(vProviderOrderEntry)),
		restrictSubagentsToProvider: v.optional(v.boolean()),
		restrictSubagentsToParentModel: v.optional(v.boolean()),
		shareConversationContent: v.optional(v.boolean()),
		coAuthorCommits: v.optional(v.boolean()),
		autoPullCheckouts: v.optional(v.boolean()),
		cloudThreadRetention: v.optional(vRetentionPeriod),
		localThreadRetention: v.optional(vRetentionPeriod)
	}).index('by_userId', ['userId']),
	migrationSchedules: defineTable({
		name: v.string(),
		notBefore: v.number(),
		startedAt: v.optional(v.number()),
		completedAt: v.optional(v.number())
	}),
	threadRecords: defineTable({
		userId: v.string(),
		parentThreadId: v.optional(v.id('threadRecords')),
		status: vRunStatus,
		repositoryKey: v.string(),
		title: v.optional(v.string()),
		titleRenameKey: v.optional(v.string()),
		selectedModel: v.string(),
		completionProvider: vCompletionProvider,
		reasoningEffort: vReasoningEffort,
		serviceTier: v.optional(v.string()),
		fastMode: v.optional(v.boolean()),
		cwd: v.optional(v.string()),
		pullRequests: v.optional(v.array(vLinkedPullRequest)),
		lastMessageAt: v.number(),
		archivedAt: v.optional(v.number()),
		inbox: v.optional(vInbox)
	})
		// oxlint-disable-next-line @convex-dev/no-duplicate-indexes -- Tree cancellation needs stable cursors while lastMessageAt changes.
		.index('by_userId_parentThreadId', ['userId', 'parentThreadId'])
		.index('by_userId_and_repositoryKey', ['userId', 'repositoryKey'])
		.index('by_userId_and_parentThreadId_and_lastMessageAt', [
			'userId',
			'parentThreadId',
			'lastMessageAt'
		])
		// Only snoozed roots set `inbox.wakeAt` and only settled roots set `inbox.settledAt`,
		// so each state sorts by its own field, then `lastMessageAt`.
		.index('by_userId_parentThreadId_inbox', [
			'userId',
			'parentThreadId',
			'inbox.state',
			'inbox.wakeAt',
			'inbox.settledAt',
			'lastMessageAt'
		])
		.index('by_userId_parentThreadId_repositoryKey_inbox', [
			'userId',
			'parentThreadId',
			'repositoryKey',
			'inbox.state',
			'inbox.wakeAt',
			'inbox.settledAt',
			'lastMessageAt'
		])
		.searchIndex('search_title', {
			searchField: 'title',
			filterFields: ['userId', 'repositoryKey', 'parentThreadId']
		}),
	// Root threads the user deleted, so machines drop their copies instead of keeping them like threads that expired.
	deletedThreads: defineTable({
		userId: v.string(),
		threadId: v.id('threadRecords')
	}).index('by_userId_and_threadId', ['userId', 'threadId']),
	threadTitleRequests: defineTable({
		userId: v.string(),
		threadId: v.id('threadRecords'),
		secretHash: v.string(),
		renameKey: v.string(),
		source: v.union(
			v.object({ kind: v.literal('automatic') }),
			v.object({ kind: v.literal('regeneration'), throughNumber: v.number() })
		),
		expiresAt: v.number()
	}),
	threadHierarchyStates: defineTable({
		threadId: v.id('threadRecords'),
		workingDescendantCount: v.number(),
		descendantCount: v.number(),
		activeDescendantCount: v.number(),
		// Descendants with a question the user can answer.
		waitingDescendantCount: v.number(),
		// When this thread or a descendant last became active or idle. Retention reads it because replies and subagent prompts leave the root's `lastMessageAt` alone.
		lastActivityAt: v.optional(v.number())
	}).index('by_threadId', ['threadId']),

	threadUsage: defineTable({
		threadId: v.id('threadRecords'),
		userId: v.string(),
		contextTokens: v.optional(v.number())
	}).index('by_threadId', ['threadId']),
	modelCallUsage: defineTable({
		userId: v.string(),
		runId: v.id('runs'),
		eventId: v.string(),
		...vModelCallUsage.fields
	}).index('by_runId_eventId', ['runId', 'eventId']),
	threadTokenUsage: defineTable({
		threadId: v.id('threadRecords'),
		userId: v.string(),
		...vTokenUsageTotals.fields
	}).index('by_threadId_model', ['threadId', 'provider', 'model', 'serviceTier', 'cacheWriteTtl']),
	userTokenUsage: defineTable({
		userId: v.string(),
		granularity: v.union(v.literal('hour'), v.literal('day')),
		bucketStart: v.number(),
		...vTokenUsageTotals.fields
	})
		.index('by_userId_bucket', [
			'userId',
			'granularity',
			'bucketStart',
			'provider',
			'model',
			'serviceTier',
			'cacheWriteTtl'
		])
		.index('by_granularity_bucket', ['granularity', 'bucketStart']),
	runs: defineTable({
		threadId: v.id('threadRecords'),
		userId: v.string(),
		submissionId: v.string(),
		status: vRunStatus,
		executionSecretHash: v.string(),
		machineId: v.optional(v.string()),
		continuationOfRunId: v.optional(v.id('runs')),
		selectedModel: v.string(),
		completionProvider: vCompletionProvider,
		lastCompletionProvider: v.optional(vCompletionProvider),
		reasoningEffort: vReasoningEffort,
		serviceTier: v.optional(v.string()),
		fastMode: v.optional(v.boolean()),
		pendingPrompt: v.optional(vTranscriptPromptBody),
		agentVersion: v.optional(v.string()),
		client: v.optional(vAnalyticsClient),
		completedAt: v.optional(v.number()),
		lastError: v.optional(v.string()),
		failureKind: v.optional(vRunFailureKind),
		taskDeadlineAt: v.optional(v.number()),
		cancellationRequestedAt: v.optional(v.number()),
		usageTotals: v.optional(v.array(vTokenUsageTotals))
	})
		.index('by_threadId', ['threadId'])
		.index('by_executionSecretHash', ['executionSecretHash'])
		.index('by_userId_submissionId', ['userId', 'submissionId']),
	runExecutionStates: defineTable({
		runId: v.id('runs'),
		claimId: v.optional(v.string()),
		claimExpiresAt: v.optional(v.number()),
		completionAttemptSeq: v.number(),
		activeJobId: v.optional(v.id('executorJobs')),
		lifecycleCheckId: v.optional(v.id('_scheduled_functions')),
		lifecycleGeneration: v.optional(v.number()),
		terminalJobsReconciled: v.optional(v.boolean()),
		usageRollup: v.optional(
			v.object({
				cursor: v.string(),
				totals: v.array(vTokenUsageTotals)
			})
		)
	}).index('by_runId', ['runId']),
	// Kept off threadRecords so appends don't invalidate thread list subscriptions.
	threadTranscriptStates: defineTable({
		threadId: v.id('threadRecords'),
		totalParts: v.number(),
		...transcriptContextFields
	}).index('by_threadId', ['threadId']),
	threadTranscriptParts: defineTable({
		threadId: v.id('threadRecords'),
		number: v.number(),
		sourceKey: v.string(),
		kind: vTranscriptPartKind,
		runId: v.id('runs'),
		prompt: v.optional(vTranscriptPromptBody),
		completion: v.optional(vTranscriptCompletionBody),
		tool: v.optional(vTranscriptToolBody),
		blob: v.optional(vTranscriptBlob),
		work: workMembership
	})
		.index('by_threadId_and_number', ['threadId', 'number'])
		.index('by_threadId_kind_number', ['threadId', 'kind', 'number'])
		.index('by_threadId_and_sourceKey', ['threadId', 'sourceKey'])
		.index('by_threadId_and_runId_and_number', ['threadId', 'runId', 'number']),
	imageUploads: defineTable({
		userId: v.string(),
		storageId: v.id('_storage'),
		name: v.string(),
		mediaType: v.string(),
		size: v.number(),
		attached: v.boolean(),
		threadId: v.optional(v.id('threadRecords')),
		storageDeletedAt: v.optional(v.number()),
		sha256: v.optional(v.string())
	})
		.index('by_storageId', ['storageId'])
		.index('by_threadId_and_sha256_and_storageDeletedAt', [
			'threadId',
			'sha256',
			'storageDeletedAt'
		]),
	files: defineTable({
		userId: v.string(),
		// Unset while the file is a composer draft.
		threadId: v.optional(v.id('threadRecords')),
		sha256: v.string(),
		// Shared by files with the same bytes. A re-upload after the last one is deleted gets a
		// new ID, so a delayed delete of the old object can't remove it.
		blobId: v.string(),
		name: v.string(),
		mediaType: v.string(),
		size: v.number()
	})
		.index('by_userId_and_sha256_and_threadId', ['userId', 'sha256', 'threadId'])
		.index('by_threadId', ['threadId']),
	storageUsage: defineTable({
		userId: v.string(),
		bytes: v.number()
	}).index('by_userId', ['userId']),
	executorJobs: defineTable({
		threadId: v.id('threadRecords'),
		runId: v.id('runs'),
		kind: vStoredExecutorJobKind,
		callId: v.optional(v.string()),
		toolInvocationId: v.string(),
		sectionKey: v.optional(v.string()),
		sectionOrdinal: v.optional(v.number()),
		attemptSeq: v.optional(v.number()),
		streamId: v.optional(v.string()),
		// Cleared with `result` once the terminal run's reconciliation has written the tool's transcript part.
		payload: v.optional(vExecutorJobPayload),
		hidden: v.optional(v.boolean()),
		status: vExecutorJobStatus,
		enqueuedAt: v.number(),
		claimedAt: v.optional(v.number()),
		completedAt: v.optional(v.number()),
		result: v.optional(vStoredExecutorJobResult),
		error: v.optional(v.string()),
		sequence: v.number(),
		cloudWorkId: v.optional(vWorkId)
	})
		.index('by_threadId_sequence', ['threadId', 'sequence'])
		.index('by_runId_sequence', ['runId', 'sequence'])
		.index('by_runId_and_toolInvocationId', ['runId', 'toolInvocationId']),
	agentQuestions: defineTable({
		threadId: v.id('threadRecords'),
		runId: v.id('runs'),
		jobId: v.id('executorJobs'),
		question: v.string(),
		options: v.array(vAskQuestionOption),
		detail: v.optional(vAgentQuestionDetail),
		status: vAgentQuestionStatus,
		answer: v.optional(vAskQuestionAnswer),
		requiresContinuation: v.optional(v.boolean()),
		continuationClaim: v.optional(
			v.object({
				toolJobId: v.id('executorJobs'),
				claimId: v.string()
			})
		),
		timeoutAt: v.optional(v.number()),
		sequence: v.number()
	})
		.index('by_runId_sequence', ['runId', 'sequence'])
		.index('by_threadId_sequence', ['threadId', 'sequence'])
		.index('by_threadId_status_sequence', ['threadId', 'status', 'sequence']),
	artifactRegistries: defineTable({
		userId: v.string(),
		repositoryKey: v.string(),
		revision: v.number()
	}).index('by_userId_and_repositoryKey', ['userId', 'repositoryKey']),
	artifacts: defineTable({
		userId: v.string(),
		// Kept so the scope-suffixed index can serve user/repository prefix queries.
		scope: v.optional(v.literal('project')),
		repositoryKey: v.string(),
		registrationId: v.string(),
		title: v.string(),
		revision: v.number(),
		updatedAt: v.number()
	})
		.index('by_userId_and_registrationId', ['userId', 'registrationId'])
		.index('by_userId_and_repositoryKey_and_scope', ['userId', 'repositoryKey', 'scope']),
	artifactContents: defineTable({
		artifactId: v.id('artifacts'),
		content: v.string()
	}).index('by_artifactId', ['artifactId']),
	agentcardUsers: defineTable({
		userId: v.string(),
		agentcardUserId: v.string()
	}).index('by_userId', ['userId']),
	// One cached platform token; Agentcard rate-limits token exchanges per IP.
	agentcardTokens: defineTable({
		clientId: v.string(),
		accessToken: v.string(),
		expiresAt: v.number()
	}),
	purchases: defineTable({
		userId: v.string(),
		threadId: v.id('threadRecords'),
		// Unset on purchases from before runs owned them.
		runId: v.optional(v.id('runs')),
		attemptId: v.string(),
		authorizationId: v.string(),
		merchant: v.string(),
		// Smallest currency unit, as Agentcard reports it.
		amount: v.number(),
		currency: v.string(),
		status: vPurchaseStatus,
		// Absent while Agentcard pays without asking, under a user's auto-approval.
		approvalUrl: v.optional(v.string()),
		orderNumber: v.optional(v.string()),
		orderLink: v.optional(v.string()),
		trackingLink: v.optional(v.string())
	})
		.index('by_userId', ['userId'])
		.index('by_threadId_status', ['threadId', 'status'])
		.index('by_authorizationId', ['authorizationId'])
		.index('by_attemptId', ['attemptId'])
});
