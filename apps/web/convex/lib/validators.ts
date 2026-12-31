import { v, type GenericValidator, type Infer, type VObject } from 'convex/values';
import { vJsonValue } from '@convex/lib/json';
import { reasoningEffortIds } from '@convex/lib/models';
import { vWiringIssue } from '@convex/lib/wiring';

function literals<const TValue extends string>(values: readonly TValue[]) {
	return values.map((value) => v.literal(value));
}

/** One entry per polled target, in input order. */
function vPollEntries<
	Target extends Record<string, GenericValidator>,
	Type,
	Fields extends Record<string, GenericValidator>
>(target: Target, result: VObject<Type, Fields>) {
	return v.array(v.union(result.extend(target), v.object({ ...target, error: v.string() })));
}

export const vReasoningEffort = v.union(...literals(reasoningEffortIds));

export const completionProviderIds = [
	'spikonado',
	'openai',
	'chatgpt',
	'grok',
	'claude',
	'opencode-go',
	'muse',
	'anthropic',
	'vercel',
	'openrouter',
	'opencode',
	'morph',
	'google',
	'xai',
	'vertex',
	'azure',
	'neon'
] as const;

export type CompletionProvider = (typeof completionProviderIds)[number];

export const vCompletionProvider = v.union(...literals(completionProviderIds));

export const vServiceTier = v.string();

/** Provider-reported tokens. Cache counts are part of `inputTokens`; reasoning is part of `outputTokens`. */
export const vTokenCounts = v.object({
	inputTokens: v.number(),
	cacheReadTokens: v.number(),
	cacheWriteTokens: v.number(),
	outputTokens: v.number(),
	reasoningTokens: v.number()
});

export type TokenCounts = Infer<typeof vTokenCounts>;

const usageKeyFields = {
	provider: vCompletionProvider,
	model: v.string(),
	serviceTier: vServiceTier,
	cacheWriteTtl: v.union(v.string(), v.null())
};

/**
 * One completion call as the agent saw it. `longContext` means the call crossed the model's direct-API long-context price threshold.
 */
export const vModelCallUsage = v.object({
	...usageKeyFields,
	longContext: v.boolean(),
	...vTokenCounts.fields
});

export type ModelCallUsage = Infer<typeof vModelCallUsage>;

export const vTokenUsageTotals = v.object({
	...usageKeyFields,
	calls: v.number(),
	standard: vTokenCounts,
	longContext: vTokenCounts
});

export type TokenUsageTotals = Infer<typeof vTokenUsageTotals>;

export const vSubscriptionTier = v.string();

export const vBillingInterval = v.union(v.literal('monthly'), v.literal('annual'));

export const vDodoMode = v.union(v.literal('test'), v.literal('live'));

export const vSubscriptionStatus = v.union(
	v.literal('pending'),
	v.literal('active'),
	v.literal('on_hold'),
	v.literal('past_due'),
	v.literal('paused'),
	v.literal('cancelled'),
	v.literal('expired'),
	v.literal('failed')
);

export const vCheckoutAttemptStatus = v.union(
	v.literal('awaiting_payment'),
	v.literal('pending'),
	v.literal('succeeded'),
	v.literal('failed'),
	v.literal('expired'),
	v.literal('unknown')
);

export const vWorkspaceInstruction = v.object({
	path: v.string(),
	directory: v.string(),
	contents: v.string(),
	truncated: v.boolean()
});

export const vApplyPatchPayload = v.object({
	patch: v.string()
});

export const vExecCommandPayload = v.object({
	title: v.optional(v.string()),
	cmd: v.string(),
	workdir: v.optional(v.string()),
	shell: v.optional(v.string()),
	timeoutMs: v.optional(v.number()),
	yieldTimeMs: v.optional(v.number()),
	maxOutputChars: v.optional(v.number())
});

/** Released agents may still send `query`; scrapes ignore it. */
export const vScrapeUrlPayload = v.object({
	url: v.string(),
	query: v.optional(v.string())
});

export const vScreenshotUrlPayload = vScrapeUrlPayload.pick('url');

/** Released agents may still send `numResults`; search ignores it. */
export const vWebSearchPayload = v.object({
	query: v.string(),
	numResults: v.optional(v.number())
});

export const vLookupPartsPayload = v.object({
	parts: v.array(v.object({ part: v.string(), quantity: v.optional(v.number()) }))
});

export const vWriteStdinPayload = v.object({
	sessionId: v.string(),
	chars: v.optional(v.string()),
	terminate: v.optional(v.boolean()),
	yieldTimeMs: v.optional(v.number())
});

export const vControlCommandPayload = v.object({
	sessionId: v.string(),
	action: v.union(v.literal('write'), v.literal('terminate')),
	chars: v.optional(v.string()),
	yieldTimeMs: v.optional(v.number())
});

export const vPollCommandPayload = vWriteStdinPayload.pick('sessionId', 'yieldTimeMs');

export const vPollCommandsPayload = vPollCommandPayload.omit('sessionId').extend({
	sessionIds: v.array(v.string())
});

export const vLegacyArtifactType = v.union(
	v.literal('markdown'),
	v.literal('html'),
	v.literal('react')
);

export const vArtifactScope = v.union(v.literal('thread'), v.literal('project'));

export const vBindArtifactPayload = v.object({
	artifactId: v.optional(v.string()),
	scope: v.optional(vArtifactScope)
});

export const vArtifactIdPayload = v.object({
	artifactId: v.string()
});

export const vCreateArtifactPayload = v.object({
	title: v.string(),
	contentType: vLegacyArtifactType,
	content: v.string()
});

export const vUpdateArtifactPayload = v.object({
	artifactId: v.string(),
	content: v.string()
});

export const vReadSkillPayload = v.object({
	name: v.string()
});

export const vSetCwdPayload = v.object({
	path: v.string()
});

export const vLinkPrsPayload = v.object({
	pullRequests: v.array(v.object({ repository: v.string(), number: v.number() }))
});

export const vPollPrPayload = v.object({
	repository: v.string(),
	number: v.number(),
	cursor: v.optional(v.string()),
	yieldTimeMs: v.optional(v.number())
});

export const vPollPrsPayload = vPollPrPayload.pick('yieldTimeMs').extend({
	pullRequests: v.array(vPollPrPayload.omit('yieldTimeMs'))
});

export const vPullRequestState = v.union(
	v.literal('open'),
	v.literal('closed'),
	v.literal('merged')
);

const vPollPrCheck = v.object({
	name: v.string(),
	url: v.optional(v.string()),
	required: v.optional(v.boolean())
});

export const vPollPrResult = v.object({
	changes: v.array(
		v.union(
			v.literal('merged'),
			v.literal('closed'),
			v.literal('checksFailed'),
			v.literal('checksFinished'),
			v.literal('requiredChecksPassed'),
			v.literal('conflicting'),
			v.literal('newComments')
		)
	),
	cursor: v.string(),
	state: vPullRequestState,
	headSha: v.optional(v.string()),
	conflicting: v.optional(v.union(v.boolean(), v.null())),
	checks: v.object({
		passed: v.number(),
		pending: v.optional(v.array(vPollPrCheck)),
		failed: v.optional(v.array(vPollPrCheck))
	}),
	newComments: v.optional(
		v.array(
			v.object({
				author: v.string(),
				path: v.optional(v.string()),
				body: v.string(),
				url: v.string()
			})
		)
	),
	moreNewComments: v.optional(v.number())
});

export const vPollPrsResult = vPollEntries(
	vPollPrPayload.pick('repository', 'number').fields,
	vPollPrResult
);

export const vLinkedPullRequest = v.object({
	repository: v.string(),
	number: v.number(),
	state: vPullRequestState,
	title: v.string()
});

export type LinkedPullRequest = Infer<typeof vLinkedPullRequest>;

const vHistoricalBrowserActPayload = v.object({
	instruction: v.optional(v.string()),
	action: v.optional(
		v.object({
			selector: v.string(),
			description: v.string(),
			method: v.optional(v.string()),
			arguments: v.optional(v.array(v.string()))
		})
	),
	startUrl: v.optional(v.string())
});

const vBrowserInteractPayload = v.object({
	command: v.string(),
	enforce_saving: v.optional(v.boolean())
});

const vMandateFrequency = v.union(
	...literals(['one_time', 'weekly', 'monthly', 'yearly'] as const)
);

const vMandateScope = v.union(v.literal('listed'), v.literal('any'));

const vMandateReportOutcome = v.union(v.literal('approved'), v.literal('declined'));

const vMandateSetupPayload = v.object({
	merchantName: v.optional(v.string()),
	merchantUrl: v.optional(v.string()),
	countryCode: v.optional(v.string()),
	amountCap: v.string(),
	currency: v.string(),
	frequency: vMandateFrequency,
	scope: vMandateScope,
	description: v.string(),
	maxCharges: v.optional(v.number()),
	validUntil: v.optional(v.string())
});

const vMandateIdPayload = v.object({
	mandateId: v.string()
});

const vMandateChargePayload = v.object({
	mandateId: v.string(),
	amount: v.string(),
	currency: v.string(),
	description: v.string(),
	reference: v.optional(v.string())
});

const vMandateReportPayload = v.object({
	chargeId: v.string(),
	outcome: vMandateReportOutcome,
	amountPaid: v.optional(v.string())
});

export const vCardCheckoutPayload = v.object({
	amount: v.string(),
	currency: v.string(),
	payButton: v.string(),
	yieldTimeMs: v.optional(v.number())
});

export const vPollCheckoutPayload = v.object({
	purchaseId: v.string(),
	yieldTimeMs: v.optional(v.number())
});

export const vOrderOutcome = v.union(v.literal('ordered'), v.literal('failed'));

export const vReportOrderPayload = v.object({
	purchaseId: v.string(),
	outcome: vOrderOutcome,
	orderNumber: v.optional(v.string()),
	orderLink: v.optional(v.string()),
	trackingLink: v.optional(v.string())
});

const vHistoricalReportOrderPayload = vReportOrderPayload.extend({
	outcome: v.optional(vOrderOutcome)
});

export const purchaseStatuses = [
	'awaiting_approval',
	'approved',
	'submitted_on_device',
	'declined',
	'expired',
	'cancelled',
	'settled',
	'failed'
] as const;

export type PurchaseStatus = (typeof purchaseStatuses)[number];

export const vPurchaseStatus = v.union(...literals(purchaseStatuses));

export type ListedPurchaseStatus = Exclude<PurchaseStatus, 'failed'>;

export const vListedPurchaseStatus = v.union(
	...literals(
		purchaseStatuses.filter((status): status is ListedPurchaseStatus => status !== 'failed')
	)
);

export const vAskQuestionOption = v.object({
	id: v.string(),
	label: v.string()
});

export const vAskQuestionPayload = v.object({
	question: v.string(),
	options: v.array(vAskQuestionOption),
	yieldTimeMs: v.optional(v.number()),
	timeoutMs: v.optional(v.union(v.number(), v.null()))
});

export const vAwaitQuestionPayload = v.object({
	questionId: v.id('agentQuestions'),
	yieldTimeMs: v.optional(v.number())
});

const vStdioConnector = v.object({
	type: v.literal('stdio'),
	name: v.string(),
	command: v.string(),
	args: v.array(v.string()),
	env: v.array(v.string())
});

const vHttpConnector = v.object({
	type: v.literal('http'),
	name: v.string(),
	url: v.string(),
	headers: v.array(v.string())
});

const vCustomConnector = v.union(vStdioConnector, vHttpConnector);

export const vAgentQuestionDetail = v.union(
	v.object({ type: v.literal('serviceApproval'), message: v.string() }),
	v.object({
		type: v.literal('approval'),
		connector: v.string(),
		tool: v.string(),
		arguments: v.string()
	}),
	v.object({
		type: v.literal('connector'),
		connector: v.union(
			v.object({ type: v.literal('known'), id: v.string() }),
			vStdioConnector,
			vHttpConnector
		)
	})
);

export const vSearchIntegrationsPayload = v.object({
	query: v.string()
});

const vSearchConnectorsPayload = v.object({
	query: v.string(),
	limit: v.optional(v.number())
});

export const vServiceDescribePayload = v.object({
	server: v.string()
});

// Also the payload of `service_describe` jobs stored before it took a server ID.
export const vServiceToolDescribePayload = v.object({
	paths: v.array(v.string())
});

// MCP arguments, schemas and content are JSON strings because Convex rejects object keys that
// start with `$` or `_`, such as `$schema` and `_meta`.
export const vServiceCallPayload = v.object({
	path: v.string(),
	arguments: v.string()
});

export const vRequestIntegrationPayload = v.object({
	integration: v.union(v.string(), vCustomConnector),
	yieldTimeMs: v.optional(v.number()),
	timeoutMs: v.optional(v.union(v.number(), v.null()))
});

const vRequestConnectorPayload = v.object({
	connector: v.union(v.string(), vCustomConnector),
	yieldTimeMs: v.optional(v.number()),
	timeoutMs: v.optional(v.union(v.number(), v.null()))
});

export const vParseFilePayload = v.union(
	v.object({ path: v.string() }),
	v.object({ url: v.string() })
);

export const vSubagentPayload = v.object({
	threadId: v.optional(v.id('threadRecords')),
	prompt: v.string(),
	model: v.optional(v.string()),
	reasoning: v.optional(v.string()),
	serviceTier: v.optional(v.string()),
	fast: v.optional(v.boolean()),
	yieldTimeMs: v.optional(v.number()),
	timeoutMs: v.optional(v.number())
});

export const vControlSubagentPayload = vSubagentPayload.partial().extend({
	threadId: v.id('threadRecords'),
	action: v.union(v.literal('send'), v.literal('stop'), v.literal('answer_question')),
	questionId: v.optional(v.id('agentQuestions')),
	optionId: v.optional(v.string()),
	text: v.optional(v.string())
});

export const vPollSubagentPayload = v.object({
	threadId: v.id('threadRecords'),
	cursor: v.optional(v.string()),
	yieldTimeMs: v.optional(v.number())
});

const vPolledSubagentTarget = { threadId: v.string() };

export const vPollSubagentsPayload = vPollSubagentPayload.pick('yieldTimeMs').extend({
	threads: v.array(vPollSubagentPayload.pick('cursor').extend(vPolledSubagentTarget))
});

const vPolledCommandTarget = { sessionId: v.string() };

const vPolledQuestionTarget = { questionId: v.string() };

const vPolledCheckoutTarget = { purchaseId: v.string() };

export const vPollPayload = v.object({
	commands: v.optional(v.array(v.object(vPolledCommandTarget))),
	subagents: v.optional(vPollSubagentsPayload.fields.threads),
	pullRequests: v.optional(vPollPrsPayload.fields.pullRequests),
	questions: v.optional(v.array(v.object(vPolledQuestionTarget))),
	checkouts: v.optional(v.array(v.object(vPolledCheckoutTarget))),
	yieldTimeMs: v.optional(v.number())
});

export const vListSubagentsPayload = v.object({
	parentThreadId: v.optional(v.id('threadRecords')),
	cursor: v.optional(v.string())
});

export const vRepositoryScope = v.union(v.literal('all'), v.array(v.string()));

export type RepositoryScope = Infer<typeof vRepositoryScope>;

export const vListThreadsPayload = v.object({
	query: v.optional(v.string()),
	parentThreadId: v.optional(v.string()),
	repositoryKeys: v.optional(vRepositoryScope),
	includeSettled: v.optional(v.boolean()),
	cursor: v.optional(v.string())
});

export const vDownloadThreadsPayload = v.object({
	threadIds: v.array(v.string()),
	includeDescendants: v.optional(v.boolean())
});

export const vCurrentExecutorJobPayload = v.union(
	v.object({}),
	vParseFilePayload,
	vSubagentPayload,
	vControlSubagentPayload,
	vPollSubagentPayload,
	vPollSubagentsPayload,
	vPollPayload,
	vListSubagentsPayload,
	vListThreadsPayload,
	vDownloadThreadsPayload,
	vApplyPatchPayload,
	vAskQuestionPayload,
	vAwaitQuestionPayload,
	vRequestIntegrationPayload,
	vSearchIntegrationsPayload,
	vServiceDescribePayload,
	vServiceToolDescribePayload,
	vServiceCallPayload,
	vExecCommandPayload,
	vReadSkillPayload,
	vSetCwdPayload,
	vLinkPrsPayload,
	vPollPrPayload,
	vPollPrsPayload,
	vScrapeUrlPayload,
	vScreenshotUrlPayload,
	vWebSearchPayload,
	vLookupPartsPayload,
	vWriteStdinPayload,
	vControlCommandPayload,
	vPollCommandPayload,
	vPollCommandsPayload,
	vBindArtifactPayload,
	vArtifactIdPayload,
	vCreateArtifactPayload,
	vUpdateArtifactPayload,
	vCardCheckoutPayload,
	vPollCheckoutPayload,
	vReportOrderPayload
);

export const vExecutorJobPayload = v.union(
	vCurrentExecutorJobPayload,
	vHistoricalBrowserActPayload,
	vBrowserInteractPayload,
	vRequestConnectorPayload,
	vSearchConnectorsPayload,
	vMandateSetupPayload,
	vMandateIdPayload,
	vMandateChargePayload,
	vMandateReportPayload,
	vHistoricalReportOrderPayload
);

const wiringCheckFields = {
	wiringIssues: v.optional(v.array(vWiringIssue)),
	wiringCheckError: v.optional(v.string())
};

export const vApplyPatchResult = v.object({
	changes: v.array(
		v.object({
			path: v.string(),
			source: v.optional(v.string()),
			...wiringCheckFields,
			operation: v.union(
				v.literal('created'),
				v.literal('updated'),
				v.literal('deleted'),
				v.literal('renamed'),
				v.literal('copied')
			)
		})
	)
});

const vLegacyCommandResult = v.object({
	command: v.string(),
	cwd: v.string(),
	output: v.string(),
	sessionId: v.optional(v.string()),
	exitCode: v.optional(v.number()),
	success: v.boolean(),
	running: v.boolean(),
	timedOut: v.boolean(),
	truncated: v.boolean(),
	error: v.optional(v.string())
});

const vCommandOutput = v.object({
	output: v.optional(v.string()),
	exitCode: v.optional(v.number()),
	success: v.optional(v.boolean()),
	running: v.boolean(),
	timedOut: v.optional(v.boolean()),
	completeLogPath: v.string(),
	eventsPath: v.optional(v.string()),
	error: v.optional(v.string()),
	nextOffset: v.optional(v.number())
});

export const vCommandExecResult = vCommandOutput.extend({
	sessionId: v.optional(v.string())
});

export const vCommandStdinResult = vCommandOutput.extend({
	command: v.string(),
	title: v.optional(v.string()),
	workdir: v.string()
});

export const vPollCommandsResult = vPollEntries(vPolledCommandTarget, vCommandStdinResult);

export const vPageOutline = v.object({
	title: v.optional(v.string()),
	description: v.optional(v.string()),
	headings: v.array(v.object({ level: v.number(), text: v.string() }))
});

export const vScrapeUrlResult = v.object({
	url: v.string(),
	markdown: v.optional(v.string()),
	savedTo: v.optional(v.string()),
	summary: v.optional(v.string()),
	outline: v.optional(vPageOutline),
	highlights: v.optional(v.array(v.string())),
	images: v.optional(v.array(v.string()))
});

export const vWebImageResult = v.object({
	outputType: v.literal('image'),
	url: v.string(),
	path: v.string(),
	mediaType: v.string(),
	byteSize: v.number(),
	width: v.number(),
	height: v.number()
});

export const vWebSearchResult = v.object({
	results: v.array(
		v.object({
			title: v.optional(v.string()),
			url: v.string(),
			publishedDate: v.optional(v.string()),
			author: v.optional(v.string()),
			text: v.optional(v.string())
		})
	)
});

const vPartOffer = {
	stock: v.number(),
	price: v.optional(v.number()),
	priceBreaks: v.array(v.object({ quantity: v.number(), price: v.number() })),
	moq: v.optional(v.number())
};

/** Keyed by the requested part; oversized results are saved to a local file instead. */
const vLookupPartsResult = v.union(
	v.object({ savedTo: v.string() }),
	v.record(
		v.string(),
		v.object({
			matches: v.array(
				v.object({
					code: v.string(),
					mpn: v.string(),
					manufacturer: v.optional(v.string()),
					package: v.optional(v.string()),
					description: v.optional(v.string()),
					datasheet: v.optional(v.string()),
					jlcpcb: v.optional(
						v.object({
							...vPartOffer,
							library: v.union(v.literal('basic'), v.literal('extended'), v.literal('preferred')),
							assemblyMin: v.optional(v.number())
						})
					),
					lcsc: v.optional(v.object({ ...vPartOffer, multiple: v.optional(v.number()) }))
				})
			),
			errors: v.optional(v.object({ jlcpcb: v.optional(v.string()), lcsc: v.optional(v.string()) }))
		})
	)
);

const vMandateSetupResult = v.object({
	mandateId: v.string(),
	approvalUrl: v.string(),
	expiresAt: v.string()
});

const vMandateStatusResult = v.object({
	mandateId: v.string(),
	pravaMandateId: v.optional(v.string()),
	status: v.string(),
	description: v.optional(v.string()),
	merchantName: v.optional(v.string()),
	amountCap: v.string(),
	remaining: v.optional(v.string()),
	currency: v.string(),
	frequency: v.string(),
	scope: v.string(),
	approvalUrl: v.optional(v.string()),
	validUntil: v.optional(v.string()),
	renewsAt: v.optional(v.string())
});

const vMandateListResult = v.object({
	mandates: v.array(
		v.object({
			mandateId: v.optional(v.string()),
			pravaMandateId: v.string(),
			status: v.string(),
			description: v.optional(v.string()),
			merchantName: v.optional(v.string()),
			approvedAmount: v.string(),
			remaining: v.optional(v.string()),
			currency: v.string(),
			validUntil: v.optional(v.string()),
			renewsAt: v.optional(v.string())
		})
	)
});

const vMandateChargeResult = v.object({
	chargeId: v.string(),
	transactionId: v.string(),
	token: v.optional(v.string()),
	dynamicCvv: v.optional(v.string()),
	expiryMonth: v.optional(v.string()),
	expiryYear: v.optional(v.string())
});

const vMandateReportResult = v.object({
	reported: v.boolean(),
	alreadyReported: v.optional(v.boolean()),
	inFlight: v.optional(v.boolean())
});

export const vCardCheckoutResult = v.object({
	status: v.union(
		v.literal('awaiting_approval'),
		v.literal('approved'),
		v.literal('submitted_on_device'),
		v.literal('declined'),
		v.literal('expired'),
		v.literal('cancelled'),
		v.literal('card_required'),
		v.literal('no_payment_request'),
		v.literal('outcome_unknown')
	),
	purchaseId: v.optional(v.string()),
	merchant: v.optional(v.string()),
	reason: v.optional(v.string())
});

export const vReportOrderResult = v.record(v.string(), v.null());

const vHistoricalReportOrderResult = v.object({ recorded: v.literal(true) });

export const vPollCheckoutResult = v.object({
	status: v.union(
		v.literal('awaiting_approval'),
		v.literal('approved'),
		v.literal('submitted_on_device'),
		v.literal('declined'),
		v.literal('expired'),
		v.literal('cancelled'),
		v.literal('outcome_unknown')
	),
	reason: v.optional(v.string())
});

export const vBrowserTaskResult = v.object({
	text: v.string(),
	truncated: v.boolean()
});

export const vBrowserScreenshotResult = v.object({
	mediaType: v.literal('image/png'),
	dataBase64: v.string(),
	byteLength: v.number(),
	truncated: v.boolean(),
	url: v.optional(v.string())
});

const vCachedBrowserScreenshotResult = vWebImageResult.omit('url').extend({
	mediaType: v.literal('image/png')
});

const vHistoricalBrowserObservedAction = v.object({
	selector: v.string(),
	description: v.string(),
	method: v.optional(v.string()),
	arguments: v.optional(v.array(v.string()))
});

const vHistoricalBrowserObserveResult = v.object({
	actions: v.array(vHistoricalBrowserObservedAction),
	text: v.string(),
	truncated: v.boolean()
});

export const vReadSkillResult = v.object({
	name: v.optional(v.string()),
	description: v.optional(v.string()),
	content: v.string(),
	dir: v.optional(v.string()),
	truncated: v.optional(v.boolean())
});

export const vSetCwdResult = v.object({
	cwd: v.string()
});

const attachmentFields = { name: v.string(), mediaType: v.string(), size: v.number() };

// Released clients require `storageId`, so file attachments repeat their ID there.
const vFileAttachmentMeta = v.object({
	...attachmentFields,
	fileId: v.id('files'),
	storageId: v.id('files')
});

export const vAskQuestionAnswer = v.object({
	optionId: v.optional(v.string()),
	optionLabel: v.optional(v.string()),
	text: v.optional(v.string()),
	attachments: v.optional(v.array(vFileAttachmentMeta))
});

export const vQuestionContinuation = v.object({
	runId: v.id('runs'),
	prompt: v.string(),
	attachments: v.optional(v.array(vFileAttachmentMeta))
});

const vQuestionResultFields = {
	access: v.optional(
		v.object({
			clis: v.array(v.object({ command: v.string() })),
			mcpServers: v.array(v.string())
		})
	),
	skills: v.optional(v.array(v.object({ name: v.string(), description: v.string() }))),
	status: v.union(
		v.literal('pending'),
		v.literal('answered'),
		v.literal('skipped'),
		v.literal('timedOut')
	),
	answer: v.optional(v.object({ optionId: v.optional(v.string()), text: v.optional(v.string()) }))
};

export const vPollQuestionResult = v.object(vQuestionResultFields);

const vAskQuestionResult = v.object({
	...vQuestionResultFields,
	questionId: v.id('agentQuestions')
});

const vLegacyQuestionResultFields = {
	pending: v.boolean(),
	timedOut: v.boolean(),
	skipped: v.optional(v.boolean()),
	answer: v.optional(vAskQuestionAnswer)
};

const vLegacyPollQuestionResult = v.object(vLegacyQuestionResultFields);

const vLegacyAskQuestionResult = v.object({
	...vLegacyQuestionResultFields,
	questionId: v.id('agentQuestions'),
	question: v.optional(v.string()),
	options: v.optional(v.array(vAskQuestionOption))
});

export const vRunStatus = v.union(
	v.literal('queued'),
	v.literal('running'),
	v.literal('completed'),
	v.literal('failed'),
	v.literal('cancelled')
);

export const vRunFailureKind = v.literal('abandoned');

export type RunFailureKind = Infer<typeof vRunFailureKind>;

export const vSubagentSettings = v.object({
	model: v.string(),
	reasoning: vReasoningEffort,
	serviceTier: v.optional(v.string()),
	fast: v.boolean(),
	completionProvider: vCompletionProvider
});

const vSubagentPendingQuestion = v.object({
	questionId: v.id('agentQuestions'),
	question: v.string(),
	options: v.array(vAskQuestionOption),
	detail: v.optional(vAgentQuestionDetail)
});

const vSubagentMonitorEntry = v.union(
	v.object({ type: v.literal('prompt'), id: v.string(), text: v.string() }),
	v.object({ type: v.literal('text'), id: v.string(), text: v.string() }),
	v.object({
		type: v.literal('patch'),
		id: v.string(),
		ok: v.boolean(),
		changes: v.array(
			v.object({ operation: v.string(), path: v.string(), sourcePath: v.optional(v.string()) })
		)
	})
);

export const vSubagentActionResult = v.object({
	status: vRunStatus,
	title: v.optional(v.string()),
	lastError: v.optional(v.union(v.string(), v.null())),
	pendingQuestions: v.optional(v.array(vSubagentPendingQuestion))
});

export const vSubagentSnapshotResult = vSubagentActionResult.extend({
	entries: v.array(vSubagentMonitorEntry),
	nextCursor: v.string(),
	hasMore: v.boolean()
});

export const vPollSubagentsResult = vPollEntries(vPolledSubagentTarget, vSubagentSnapshotResult);

export const vPollResult = v.object({
	commands: v.optional(vPollCommandsResult),
	subagents: v.optional(vPollSubagentsResult),
	pullRequests: v.optional(vPollPrsResult),
	questions: v.optional(vPollEntries(vPolledQuestionTarget, vPollQuestionResult)),
	checkouts: v.optional(vPollEntries(vPolledCheckoutTarget, vPollCheckoutResult))
});

const vSubagentResultSettings = v.object({
	model: v.string(),
	reasoning: vReasoningEffort,
	serviceTier: v.optional(v.string()),
	fast: v.optional(v.boolean()),
	completionProvider: v.optional(vCompletionProvider)
});

const vSpawnSubagentFields = {
	threadId: v.id('threadRecords'),
	settings: vSubagentResultSettings
};

export const vSpawnSubagentResult = v.union(
	vSubagentActionResult.extend(vSpawnSubagentFields),
	vSubagentSnapshotResult.extend(vSpawnSubagentFields)
);

const vControlSubagentFields = {
	answer: v.optional(vAskQuestionAnswer),
	alreadyAnswered: v.optional(v.literal(true))
};

export const vControlSubagentResult = v.union(
	vSpawnSubagentResult,
	vSubagentActionResult.extend(vControlSubagentFields),
	vSubagentSnapshotResult.extend(vControlSubagentFields)
);

export const vListSubagentsResult = v.object({
	children: v.array(
		v.object({
			threadId: v.id('threadRecords'),
			parentThreadId: v.id('threadRecords'),
			title: v.optional(v.union(v.string(), v.null())),
			status: vRunStatus,
			lastError: v.optional(v.union(v.string(), v.null())),
			settings: vSubagentResultSettings
		})
	),
	nextCursor: v.union(v.string(), v.null()),
	hasMore: v.optional(v.boolean())
});

export const vListThreadsResult = v.object({
	threads: v.array(
		v.object({
			threadId: v.id('threadRecords'),
			title: v.optional(v.string()),
			status: vRunStatus,
			lastError: v.optional(v.string()),
			parentThreadId: v.optional(v.id('threadRecords')),
			repositoryKey: v.string(),
			lastMessageAt: v.string(),
			settled: v.boolean(),
			descendantCount: v.number(),
			settings: vSubagentSettings,
			pullRequests: v.optional(v.array(vLinkedPullRequest))
		})
	),
	nextCursor: v.union(v.string(), v.null())
});

export const vListModelsResult = v.object({
	defaultModelId: v.optional(v.string()),
	defaultFast: v.optional(v.boolean()),
	models: v.array(
		v.object({
			id: v.string(),
			label: v.optional(v.string()),
			vendor: v.optional(v.string()),
			reasoningEfforts: v.array(v.string()),
			defaultReasoningEffort: v.string(),
			serviceTiers: v.array(v.string()),
			supportsImages: v.optional(v.boolean())
		})
	)
});

export const vArtifactResult = v.object({
	...wiringCheckFields,
	artifactId: v.string(),
	path: v.optional(v.string()),
	revision: v.optional(v.number()),
	scope: v.optional(vArtifactScope),
	title: v.optional(v.string()),
	contentType: v.optional(vLegacyArtifactType),
	version: v.optional(v.number())
});

export const vListArtifactsResult = v.object({
	artifacts: v.array(
		v.object({
			artifactId: v.string(),
			path: v.optional(v.string()),
			scope: v.optional(vArtifactScope),
			repositoryKey: v.optional(v.string()),
			threadId: v.optional(v.id('threadRecords')),
			type: v.optional(vLegacyArtifactType),
			title: v.string(),
			revision: v.optional(v.number()),
			createdAt: v.optional(v.number()),
			updatedAt: v.optional(v.number())
		})
	)
});

const vListConnectorsResult = v.object({
	connectors: v.array(v.object({ name: v.string(), version: v.string() }))
});

const vSearchIntegrationsResult = v.object({
	results: v.array(
		v.object({
			integration: v.string(),
			status: v.union(v.literal('connected'), v.literal('not_connected')),
			description: v.string()
		})
	),
	unavailable: v.optional(v.array(v.string()))
});

export const vMcpToolPolicy = v.union(
	v.literal('enabled'),
	v.literal('ask'),
	v.literal('disabled')
);

const vSearchConnectorsResult = v.object({
	results: v.array(
		v.union(
			v.object({
				path: v.string(),
				connector: v.string(),
				description: v.optional(v.string()),
				policy: vMcpToolPolicy
			}),
			v.object({
				status: v.literal('cli'),
				connector: v.string(),
				connectorId: v.string(),
				command: v.string(),
				description: v.string()
			}),
			v.object({
				connector: v.string(),
				connectorId: v.string(),
				status: v.literal('not_connected')
			})
		)
	),
	unavailable: v.optional(v.array(v.object({ connector: v.string(), error: v.string() })))
});

const vServiceDescribeResult = v.object({
	tools: v.array(v.object({ path: v.string(), policy: vMcpToolPolicy }))
});

// Also the result of `service_describe` jobs stored before it took a server ID.
const vServiceToolDescribeResult = v.object({
	tools: v.array(
		v.object({
			path: v.string(),
			description: v.optional(v.string()),
			inputSchema: v.string(),
			outputSchema: v.optional(v.string()),
			annotations: v.optional(v.any()),
			policy: vMcpToolPolicy
		})
	),
	missing: v.optional(v.array(v.string()))
});

const vServiceCallResult = v.object({
	content: v.string(),
	structuredContent: v.optional(v.string()),
	isError: v.optional(v.boolean())
});

const vParsedFileSource = v.union(
	v.object({ type: v.literal('path'), path: v.string() }),
	v.object({ type: v.literal('url'), url: v.string() })
);

export const vParsedFileResult = v.union(
	v.object({
		outputType: v.literal('image'),
		mediaType: v.string(),
		path: v.string(),
		source: vParsedFileSource,
		byteSize: v.number(),
		width: v.number(),
		height: v.number()
	}),
	v.object({
		outputType: v.literal('text'),
		path: v.string(),
		source: vParsedFileSource,
		format: v.string(),
		charCount: v.number(),
		preview: v.string(),
		truncated: v.boolean()
	})
);

export const vExecutorJobResult = v.union(
	v.object({}),
	v.string(),
	vParsedFileResult,
	v.array(vWorkspaceInstruction),
	vApplyPatchResult,
	vAskQuestionResult,
	vPollQuestionResult,
	vSpawnSubagentResult,
	vControlSubagentResult,
	vSubagentSnapshotResult,
	vPollSubagentsResult,
	vPollResult,
	vListSubagentsResult,
	vListThreadsResult,
	vListModelsResult,
	vCommandExecResult,
	vCommandStdinResult,
	vPollCommandsResult,
	vLegacyCommandResult,
	vReadSkillResult,
	vSetCwdResult,
	vScrapeUrlResult,
	vWebImageResult,
	vWebSearchResult,
	vLookupPartsResult,
	vArtifactResult,
	vListArtifactsResult,
	vListConnectorsResult,
	vSearchIntegrationsResult,
	vSearchConnectorsResult,
	vServiceDescribeResult,
	vServiceToolDescribeResult,
	vServiceCallResult,
	vPollPrResult,
	vPollPrsResult,
	vBrowserTaskResult,
	vBrowserScreenshotResult,
	vCachedBrowserScreenshotResult,
	vHistoricalBrowserObserveResult,
	vMandateSetupResult,
	vMandateStatusResult,
	vMandateListResult,
	vMandateChargeResult,
	vMandateReportResult,
	vCardCheckoutResult,
	vPollCheckoutResult,
	vReportOrderResult,
	vHistoricalReportOrderResult
);

export const vStoredExecutorJobResult = v.union(
	vExecutorJobResult,
	vLegacyAskQuestionResult,
	vLegacyPollQuestionResult
);

export const runFinalStatus = ['cancelled', 'completed', 'failed'] as const;

export const vRunFinalStatus = v.union(...literals(runFinalStatus));

export function isRunFinalStatus(
	status: Infer<typeof vRunStatus>
): status is Infer<typeof vRunFinalStatus> {
	return runFinalStatus.some((allowed) => allowed === status);
}

export const vCurrentExecutorJobKind = v.union(
	v.literal('apply_patch'),
	v.literal('ask_question'),
	v.literal('poll_question'),
	v.literal('request_integration'),
	v.literal('search_integrations'),
	v.literal('service_describe'),
	v.literal('service_tool_describe'),
	v.literal('service_call'),
	v.literal('exec_cmd'),
	v.literal('get_workspace_instructions'),
	v.literal('card_checkout'),
	v.literal('poll_checkout'),
	v.literal('report_order'),
	v.literal('read_skill'),
	v.literal('set_cwd'),
	v.literal('link_prs'),
	v.literal('poll_pr'),
	v.literal('parse_file'),
	v.literal('scrape_url'),
	v.literal('screenshot_url'),
	v.literal('web_search'),
	v.literal('lookup_parts'),
	v.literal('control_cmd'),
	v.literal('poll_cmd'),
	v.literal('bind_artifact'),
	v.literal('list_artifacts'),
	v.literal('list_subagent_models'),
	v.literal('list_subagents'),
	v.literal('list_threads'),
	v.literal('download_threads'),
	v.literal('delete_artifact'),
	v.literal('save_artifact'),
	v.literal('spawn_subagent'),
	v.literal('control_subagent'),
	v.literal('poll_subagent'),
	v.literal('poll')
);

export const vExecutorJobKind = v.union(
	vCurrentExecutorJobKind,
	v.literal('await_question'),
	v.literal('exec_command'),
	v.literal('write_stdin'),
	v.literal('control_command'),
	v.literal('poll_command'),
	v.literal('browser_interact'),
	v.literal('browser_screenshot'),
	v.literal('browser_observe'),
	v.literal('browser_act'),
	v.literal('browser_extract'),
	v.literal('list_connectors'),
	v.literal('service_search'),
	v.literal('search_connectors'),
	v.literal('request_connector'),
	v.literal('mandate_setup'),
	v.literal('mandate_status'),
	v.literal('mandate_list'),
	v.literal('mandate_charge'),
	v.literal('mandate_report')
);

export const vStoredExecutorJobKind = v.union(
	vExecutorJobKind,
	v.literal('create_artifact'),
	v.literal('update_artifact'),
	v.literal('add_artifact'),
	v.literal('edit_artifact')
);

export const vAgentQuestionStatus = v.union(
	v.literal('pending'),
	v.literal('answered'),
	v.literal('timedOut'),
	v.literal('cancelled'),
	v.literal('skipped')
);

export const vExecutorJobStatus = v.union(
	v.literal('pending'),
	v.literal('claimed'),
	v.literal('completed'),
	v.literal('failed'),
	v.literal('cancelled')
);

export const MAX_FILE_NAME_LENGTH = 255;

export function registeredFileUploadError(name: string): string | null {
	const trimmed = name.trim();

	if (!trimmed || trimmed.length > MAX_FILE_NAME_LENGTH) {
		return 'Filename must be between 1 and 255 characters.';
	}

	return null;
}

const vAssistantTimestamp = v.optional(v.union(v.number(), v.null()));

export const vAssistantTextPart = v.object({
	type: v.literal('text'),
	id: v.string(),
	text: v.string(),
	startedAt: vAssistantTimestamp,
	completedAt: vAssistantTimestamp,
	turnId: v.optional(v.string()),
	providerMetadata: v.optional(vJsonValue)
});

export const vAssistantReasoningPart = v.object({
	type: v.literal('reasoning'),
	id: v.string(),
	text: v.string(),
	startedAt: vAssistantTimestamp,
	completedAt: vAssistantTimestamp,
	turnId: v.optional(v.string()),
	providerMetadata: v.optional(vJsonValue)
});

export const vAssistantToolCallPart = v.object({
	type: v.literal('tool-call'),
	partId: v.optional(v.string()),
	callId: v.string(),
	name: v.string(),
	input: vJsonValue,
	turnId: v.optional(v.string()),
	startedAt: vAssistantTimestamp,
	completedAt: vAssistantTimestamp,
	providerMetadata: v.optional(vJsonValue)
});

export const assistantToolResultErrorStatuses = ['cancelled', 'failed'] as const;

export const vAssistantToolResultErrorStatus = v.union(
	...literals(assistantToolResultErrorStatuses)
);

export const vAssistantToolResultErrorOutput = v.object({
	error: v.string(),
	status: vAssistantToolResultErrorStatus
});

export const vAssistantToolResultPart = v.object({
	type: v.literal('tool-result'),
	callId: v.string(),
	name: v.optional(v.string()),
	completedAt: vAssistantTimestamp,
	output: vJsonValue
});

export const vAssistantMessagePart = v.union(
	vAssistantTextPart,
	vAssistantReasoningPart,
	vAssistantToolCallPart,
	vAssistantToolResultPart
);

export type AssistantTextPart = Infer<typeof vAssistantTextPart>;

export type AssistantReasoningPart = Infer<typeof vAssistantReasoningPart>;

export type AssistantToolCallPart = Infer<typeof vAssistantToolCallPart>;

export type AssistantToolResultPart = Infer<typeof vAssistantToolResultPart>;

export type AssistantMessagePart = Infer<typeof vAssistantMessagePart>;

export const vTranscriptPartKind = v.union(
	v.literal('prompt'),
	v.literal('completion'),
	v.literal('tool')
);

export const vTranscriptAttachmentMeta = v.union(
	vFileAttachmentMeta,
	v.object({ ...attachmentFields, storageId: v.id('_storage'), url: v.optional(v.string()) })
);

export const vTranscriptCompletionItem = v.union(
	vAssistantTextPart,
	vAssistantReasoningPart,
	vAssistantToolCallPart.extend({ toolInvocationId: v.optional(v.string()) })
);

export const vHiddenPromptKind = v.union(
	v.literal('instructions'),
	v.literal('environment'),
	v.literal('continuation')
);

export const vHiddenPrompt = v.object({ kind: vHiddenPromptKind, text: v.string() });

export type HiddenPrompt = Infer<typeof vHiddenPrompt>;

export const vTranscriptPromptBody = v.object({
	text: v.string(),
	imageUploads: v.array(vTranscriptAttachmentMeta),
	hidden: v.optional(vHiddenPromptKind)
});

export const vTranscriptCompletionBody = v.object({
	streamId: v.optional(v.string()),
	items: v.array(vTranscriptCompletionItem)
});

/**
 * A body in R2 that the reader merges into the part: `{ items }` for a completion, whose
 * `completion` is then absent, or `{ output }` for a tool result, whose `tool` has no `output`.
 */
export const vTranscriptBlob = v.object({ sha256: v.string(), size: v.number() });

export const vTranscriptToolStatus = v.union(
	v.literal('started'),
	v.literal('completed'),
	v.literal('failed'),
	v.literal('cancelled')
);

export const vTranscriptToolBody = v.object({
	toolInvocationId: v.string(),
	callId: v.optional(v.string()),
	name: v.optional(v.string()),
	input: v.optional(vJsonValue),
	output: v.optional(vJsonValue),
	status: vTranscriptToolStatus
});

export type TranscriptCompletionItem = Infer<typeof vTranscriptCompletionItem>;

export type TranscriptPromptBody = Infer<typeof vTranscriptPromptBody>;

export type TranscriptCompletionBody = Infer<typeof vTranscriptCompletionBody>;

export type TranscriptToolBody = Infer<typeof vTranscriptToolBody>;

export type TranscriptBlob = Infer<typeof vTranscriptBlob>;

export type ExecutorJobPayload = Infer<typeof vExecutorJobPayload>;

export type ExecutorJobResult = Infer<typeof vExecutorJobResult>;

export type AssistantToolResultErrorStatus = Infer<typeof vAssistantToolResultErrorStatus>;

export type AssistantToolResultErrorOutput = Infer<typeof vAssistantToolResultErrorOutput>;

export type WorkspaceInstruction = Infer<typeof vWorkspaceInstruction>;

export type ArtifactScope = Infer<typeof vArtifactScope>;

export const vMcpServerAuth = v.union(v.literal('oauth'), v.literal('headers'), v.literal('none'));

export const vMcpServerStatus = v.union(v.literal('needs_auth'), v.literal('connected'));

export const tokenEndpointAuthMethods = [
	'none',
	'client_secret_basic',
	'client_secret_post'
] as const;

export type TokenEndpointAuthMethod = (typeof tokenEndpointAuthMethods)[number];

export const vTokenEndpointAuthMethod = v.union(...literals(tokenEndpointAuthMethods));

export const analyticsClients = ['desktop', 'web', 'cli'] as const;

export type AnalyticsClient = (typeof analyticsClients)[number];

export const vAnalyticsClient = v.union(...literals(analyticsClients));

export const vRunAnalyticsSummary = v.object({
	turns: v.number(),
	toolCalls: v.number(),
	costUsd: v.optional(v.number()),
	inputTokens: v.number(),
	outputTokens: v.number(),
	cacheReadTokens: v.number()
});

export type RunAnalyticsSummary = Infer<typeof vRunAnalyticsSummary>;
