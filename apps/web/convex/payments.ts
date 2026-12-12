import { v, type Infer } from 'convex/values';
import { z } from 'zod';
import {
	action,
	internalAction,
	internalMutation,
	internalQuery,
	query,
	type ActionCtx
} from '@convex/_generated/server';
import { internal } from '@convex/_generated/api';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { getExecutionRun, getUserId } from '@convex/lib/auth';
import { vCompletionActor } from '@convex/lib/docs';
import { isRunClaimLeaseActive } from '@convex/lib/runLease';
import { changeThreadActivity } from '@convex/lib/threadHierarchy';
import { agentError, toAgentToolConvexError } from '@convex/lib/agentErrors';
import {
	purchaseStatuses,
	vListedPurchaseStatus,
	vOrderOutcome,
	vPurchaseStatus,
	vReportOrderResult,
	type ListedPurchaseStatus,
	type PurchaseStatus
} from '@convex/lib/validators';
import {
	AgentcardError,
	agentcardCredentials,
	agentcardAuthorization,
	agentcardRequest,
	createdVaultSession,
	exchangeAgentcardToken,
	isCheckoutOrigin,
	recognizers,
	recognizes,
	vaultCards,
	vaultSession,
	type AgentcardAuthorization,
	type Recognizer
} from '@convex/lib/payments/agentcard';

function isUnknownAgentcardUser<Caught>(error: Caught) {
	return error instanceof AgentcardError && error.code === 'connection_not_found';
}

const runAuth = { runId: v.id('runs'), claimId: v.string(), executionSecret: v.string() };

const DEFAULT_POLL_INTERVAL_MS = 2000;

const vPurchase = v.object({
	_id: v.id('purchases'),
	threadId: v.id('threadRecords'),
	merchant: v.string(),
	amount: v.number(),
	currency: v.string(),
	status: vListedPurchaseStatus,
	orderNumber: v.optional(v.string()),
	orderLink: v.optional(v.string()),
	trackingLink: v.optional(v.string()),
	createdAt: v.number()
});

const vPendingApproval = v.object({ ...vPurchase.fields, approvalUrl: v.string() });

type ListedPurchase = Doc<'purchases'> & { status: ListedPurchaseStatus };

function isListed(purchase: Doc<'purchases'>): purchase is ListedPurchase {
	return purchase.status !== 'failed';
}

function purchaseView(purchase: ListedPurchase): Infer<typeof vPurchase> {
	return {
		_id: purchase._id,
		threadId: purchase.threadId,
		merchant: purchase.merchant,
		amount: purchase.amount,
		currency: purchase.currency,
		status: purchase.status,
		orderNumber: purchase.orderNumber,
		orderLink: purchase.orderLink,
		trackingLink: purchase.trackingLink,
		createdAt: purchase._creationTime
	};
}

const statusesAfterApprovalRequest = purchaseStatuses.filter(
	(status) => status !== 'awaiting_approval'
);

const purchaseTransitions: Record<PurchaseStatus, readonly PurchaseStatus[]> = {
	awaiting_approval: statusesAfterApprovalRequest,
	approved: statusesAfterApprovalRequest,
	submitted_on_device: statusesAfterApprovalRequest,
	declined: statusesAfterApprovalRequest,
	expired: statusesAfterApprovalRequest,
	failed: ['settled'],
	settled: [],
	cancelled: []
};

function nextPurchaseStatus(current: PurchaseStatus, incoming: PurchaseStatus): PurchaseStatus {
	return purchaseTransitions[current].includes(incoming) ? incoming : current;
}

export const paymentActor = internalQuery({
	args: { ...runAuth, allowEndedRun: v.optional(v.boolean()) },
	returns: vCompletionActor,
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);
		const leaseActive = args.allowEndedRun || isRunClaimLeaseActive(run, Date.now());

		if (run.claimId !== args.claimId || !leaseActive) {
			throw agentError('RUN_NO_LONGER_ACTIVE');
		}

		const thread = await ctx.db.get('threadRecords', run.threadId);

		if (!thread) throw new Error('Thread not found.');

		if (thread.parentThreadId) throw new Error('Payment tools are unavailable to subagents.');

		return {
			userId: run.userId,
			threadId: run.threadId,
			status: run.status,
			claimId: run.claimId,
			claimExpiresAt: run.claimExpiresAt
		};
	}
});

export const cachedToken = internalQuery({
	args: { clientId: v.string() },
	returns: v.union(v.object({ accessToken: v.string(), expiresAt: v.number() }), v.null()),
	handler: async (ctx, args) => {
		const token = await ctx.db.query('agentcardTokens').first();

		return token?.clientId === args.clientId
			? { accessToken: token.accessToken, expiresAt: token.expiresAt }
			: null;
	}
});

export const saveToken = internalMutation({
	args: { clientId: v.string(), accessToken: v.string(), expiresAt: v.number() },
	returns: v.null(),
	handler: async (ctx, args) => {
		for (const token of await ctx.db.query('agentcardTokens').collect()) {
			await ctx.db.delete('agentcardTokens', token._id);
		}

		await ctx.db.insert('agentcardTokens', args);

		return null;
	}
});

export const agentcardUserId = internalQuery({
	args: { userId: v.string() },
	returns: v.union(v.string(), v.null()),
	handler: async (ctx, args) => {
		const row = await ctx.db
			.query('agentcardUsers')
			.withIndex('by_userId', (query) => query.eq('userId', args.userId))
			.unique();

		return row?.agentcardUserId ?? null;
	}
});

export const insertPurchase = internalMutation({
	args: {
		userId: v.string(),
		threadId: v.id('threadRecords'),
		runId: v.id('runs'),
		attemptId: v.string(),
		authorizationId: v.string(),
		merchant: v.string(),
		amount: v.number(),
		currency: v.string(),
		status: vPurchaseStatus,
		approvalUrl: v.optional(v.string())
	},
	returns: v.id('purchases'),
	handler: async (ctx, args) =>
		await changeThreadActivity(ctx, args.threadId, () => ctx.db.insert('purchases', args))
});

export const attemptPurchaseId = internalQuery({
	args: { userId: v.string(), attemptId: v.string() },
	returns: v.union(v.id('purchases'), v.null()),
	handler: async (ctx, args) => {
		const purchase = await ctx.db
			.query('purchases')
			.withIndex('by_attemptId', (query) => query.eq('attemptId', args.attemptId))
			.unique();

		return purchase?.userId === args.userId ? purchase._id : null;
	}
});

const vOwnedPurchase = v.object({
	authorizationId: v.string(),
	status: vPurchaseStatus,
	merchant: v.string()
});

export const ownedPurchase = internalQuery({
	args: { purchaseId: v.string(), userId: v.string() },
	returns: v.union(vOwnedPurchase, v.null()),
	handler: async (ctx, args) => {
		const purchaseId = ctx.db.normalizeId('purchases', args.purchaseId);
		const purchase = purchaseId ? await ctx.db.get('purchases', purchaseId) : null;

		if (purchase?.userId !== args.userId) return null;

		return {
			authorizationId: purchase.authorizationId,
			status: purchase.status,
			merchant: purchase.merchant
		};
	}
});

export const updatePurchase = internalMutation({
	args: {
		authorizationId: v.string(),
		status: v.optional(vPurchaseStatus),
		approvalUrl: v.optional(v.string()),
		orderNumber: v.optional(v.string()),
		orderLink: v.optional(v.string()),
		trackingLink: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, { authorizationId, status: incoming, approvalUrl, ...order }) => {
		const purchase = await ctx.db
			.query('purchases')
			.withIndex('by_authorizationId', (query) => query.eq('authorizationId', authorizationId))
			.unique();

		if (!purchase) return null;

		const status = incoming ? nextPurchaseStatus(purchase.status, incoming) : purchase.status;
		const changes: Partial<Doc<'purchases'>> = { ...order };

		if (status !== purchase.status) changes.status = status;

		if (approvalUrl && approvalUrl !== purchase.approvalUrl) changes.approvalUrl = approvalUrl;

		if (Object.keys(changes).length > 0) {
			await changeThreadActivity(ctx, purchase.threadId, () =>
				ctx.db.patch('purchases', purchase._id, changes)
			);
		}

		return null;
	}
});

export const saveAgentcardUser = internalMutation({
	args: { userId: v.string(), agentcardUserId: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const existing = await ctx.db
			.query('agentcardUsers')
			.withIndex('by_userId', (query) => query.eq('userId', args.userId))
			.unique();

		if (!existing) {
			await ctx.db.insert('agentcardUsers', args);
		} else if (existing.agentcardUserId !== args.agentcardUserId) {
			await ctx.db.patch('agentcardUsers', existing._id, { agentcardUserId: args.agentcardUserId });
		}

		return null;
	}
});

export const linkVaultSession = internalAction({
	args: { vaultSessionId: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const session = await agentcardRequest(
			await agentcardToken(ctx),
			`/api/v2/vault_sessions/${encodeURIComponent(args.vaultSessionId)}`,
			vaultSession
		);

		if (session.status === 'linked' && session.user_id && session.external_user_id) {
			await ctx.runMutation(internal.payments.saveAgentcardUser, {
				userId: session.external_user_id,
				agentcardUserId: session.user_id
			});
		}

		return null;
	}
});

export const deleteRetiredMandates = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const mandates = await ctx.db.query('mandates').take(100);
		const charges = await ctx.db.query('mandateCharges').take(100);

		for (const row of mandates) await ctx.db.delete('mandates', row._id);

		for (const row of charges) await ctx.db.delete('mandateCharges', row._id);

		if (mandates.length === 100 || charges.length === 100) {
			await ctx.scheduler.runAfter(0, internal.payments.deleteRetiredMandates, {});
		}

		return null;
	}
});

async function agentcardToken(ctx: ActionCtx): Promise<string> {
	const credentials = agentcardCredentials();

	const cached = await ctx.runQuery(internal.payments.cachedToken, {
		clientId: credentials.clientId
	});

	if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.accessToken;

	const token = await exchangeAgentcardToken(credentials);
	await ctx.runMutation(internal.payments.saveToken, {
		clientId: credentials.clientId,
		...token
	});

	return token.accessToken;
}

async function listRecognizers(token: string): Promise<Recognizer[]> {
	return await agentcardRequest(token, '/api/v2/checkout/recognizers?modes=token', recognizers);
}

async function withAgentToolErrors<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		throw toAgentToolConvexError(error instanceof Error ? error : new Error(String(error)));
	}
}

async function activeActor(
	ctx: ActionCtx,
	args: { runId: Id<'runs'>; claimId: string; executionSecret: string },
	allowEndedRun = false
): Promise<Infer<typeof vCompletionActor>> {
	return await ctx.runQuery(internal.payments.paymentActor, {
		runId: args.runId,
		claimId: args.claimId,
		executionSecret: args.executionSecret,
		allowEndedRun
	});
}

async function requirePurchase(
	ctx: ActionCtx,
	purchaseId: string,
	userId: string
): Promise<Infer<typeof vOwnedPurchase>> {
	const purchase: Infer<typeof vOwnedPurchase> | null = await ctx.runQuery(
		internal.payments.ownedPurchase,
		{ purchaseId, userId }
	);

	if (!purchase) throw new Error('Purchase not found.');

	return purchase;
}

async function readAuthorization(
	ctx: ActionCtx,
	authorizationId: string
): Promise<AgentcardAuthorization> {
	return await agentcardRequest(
		await agentcardToken(ctx),
		`/api/v2/checkout/authorizations/${encodeURIComponent(authorizationId)}`,
		agentcardAuthorization
	);
}

/** Agentcard can expire an authorization after the user's device sent the
 * card, and that charge can still settle, so retrying could pay twice. */
function expiredOutcome(authorization: AgentcardAuthorization): 'expired' | 'outcome_unknown' {
	return authorization.replay_attempted ? 'outcome_unknown' : 'expired';
}

export const checkoutRecognizers = action({
	args: runAuth,
	returns: v.array(v.object({ psp: v.string(), hosts: v.array(v.string()), match: v.string() })),
	handler: async (ctx, args) =>
		await withAgentToolErrors(async () => {
			await activeActor(ctx, args);

			return await listRecognizers(await agentcardToken(ctx));
		})
});

const vCheckoutCreateResult = v.union(
	v.object({ status: v.literal('card_required') }),
	v.object({
		status: v.literal('awaiting_approval'),
		purchaseId: v.id('purchases'),
		pollIntervalMs: v.number()
	})
);

export const checkoutCreate = action({
	args: {
		...runAuth,
		attemptId: v.string(),
		checkoutOrigin: v.string(),
		amount: v.string(),
		currency: v.string(),
		psp: v.string(),
		request: v.object({
			url: v.string(),
			method: v.string(),
			headers: v.record(v.string(), v.string()),
			body: v.optional(v.string())
		})
	},
	returns: vCheckoutCreateResult,
	handler: async (ctx, args): Promise<Infer<typeof vCheckoutCreateResult>> =>
		await withAgentToolErrors(async () => {
			const actor = await activeActor(ctx, args);

			const existingPurchaseId = await ctx.runQuery(internal.payments.attemptPurchaseId, {
				userId: actor.userId,
				attemptId: args.attemptId
			});

			if (existingPurchaseId) {
				return {
					status: 'awaiting_approval' as const,
					purchaseId: existingPurchaseId,
					pollIntervalMs: DEFAULT_POLL_INTERVAL_MS
				};
			}

			if (!isCheckoutOrigin(args.checkoutOrigin)) {
				throw new Error('The checkout page must be an https origin.');
			}

			const amount = args.amount.trim();
			const currency = args.currency.trim().toLowerCase();

			if (!/^\d+(\.\d+)?$/.test(amount)) {
				throw new Error('Amount must be a decimal string such as "23.06".');
			}

			const token = await agentcardToken(ctx);
			const requestUrl = new URL(args.request.url);

			const recognized = (await listRecognizers(token)).some(
				(recognizer) => recognizer.psp === args.psp && recognizes(recognizer, requestUrl)
			);

			if (!recognized) throw new Error('That request is not a recognized payment request.');

			const user: string | null = await ctx.runQuery(internal.payments.agentcardUserId, {
				userId: actor.userId
			});

			if (!user) return { status: 'card_required' as const };

			const merchant = new URL(args.checkoutOrigin).hostname;
			let authorization: AgentcardAuthorization;

			try {
				authorization = await agentcardRequest(
					token,
					'/api/v2/checkout/authorizations',
					agentcardAuthorization,
					{
						method: 'POST',
						body: {
							user,
							merchant,
							checkout_origin: args.checkoutOrigin,
							amount,
							currency,
							psp: args.psp,
							request: args.request
						}
					}
				);
			} catch (error) {
				if (
					(error instanceof AgentcardError && error.code === 'card_not_found') ||
					isUnknownAgentcardUser(error)
				) {
					return { status: 'card_required' as const };
				}

				throw error;
			}

			// From here on, an error makes the agent retry the create, which starts a
			// second authorization that Agentcard may pay without asking.
			const purchaseId: Id<'purchases'> = await ctx.runMutation(internal.payments.insertPurchase, {
				userId: actor.userId,
				threadId: actor.threadId,
				runId: args.runId,
				attemptId: args.attemptId,
				authorizationId: authorization.id,
				merchant,
				amount: authorization.amount ?? 0,
				currency: authorization.currency ?? currency,
				status: authorization.status,
				approvalUrl: authorization.approvalUrl
			});

			// Agents poll every new purchase until it ends, even one Agentcard already paid.
			return {
				status: 'awaiting_approval' as const,
				purchaseId,
				pollIntervalMs: authorization.poll_interval_ms ?? DEFAULT_POLL_INTERVAL_MS
			};
		})
});

const vCheckoutPollResult = v.object({
	status: v.union(
		v.literal('awaiting_approval'),
		v.literal('approved'),
		v.literal('submitted_on_device'),
		v.literal('declined'),
		v.literal('expired'),
		v.literal('outcome_unknown')
	),
	pollIntervalMs: v.number(),
	reason: v.optional(v.string()),
	response: v.optional(
		v.object({
			status: v.number(),
			headers: v.record(v.string(), v.string()),
			body: v.string()
		})
	)
});

export const checkoutPoll = action({
	args: { ...runAuth, purchaseId: v.string() },
	returns: vCheckoutPollResult,
	handler: async (ctx, args) =>
		await withAgentToolErrors(async () => {
			const actor = await activeActor(ctx, args);
			const { authorizationId } = await requirePurchase(ctx, args.purchaseId, actor.userId);
			let authorization: AgentcardAuthorization;

			try {
				authorization = await readAuthorization(ctx, authorizationId);
			} catch (error) {
				if (error instanceof AgentcardError && error.code === 'slow_down') {
					return { status: 'awaiting_approval' as const, pollIntervalMs: DEFAULT_POLL_INTERVAL_MS };
				}

				throw error;
			}

			await ctx.runMutation(internal.payments.updatePurchase, {
				authorizationId,
				status: authorization.settlement?.status === 'settled' ? 'settled' : authorization.status,
				approvalUrl: authorization.approvalUrl
			});

			const result: Infer<typeof vCheckoutPollResult> = {
				status:
					authorization.status === 'expired' ? expiredOutcome(authorization) : authorization.status,
				pollIntervalMs: authorization.poll_interval_ms ?? DEFAULT_POLL_INTERVAL_MS
			};

			if (authorization.reason) result.reason = authorization.reason;

			if (authorization.status === 'approved' && authorization.response) {
				result.response = authorization.response;
			}

			return result;
		})
});

const vCheckoutCancelResult = v.object({
	status: v.union(
		v.literal('approved'),
		v.literal('submitted_on_device'),
		v.literal('declined'),
		v.literal('expired'),
		v.literal('cancelled'),
		v.literal('failed'),
		v.literal('outcome_unknown')
	)
});

/** Idempotent: a purchase that already left approval keeps its status, so a
 * later run can still learn how it ended. */
export const checkoutCancel = action({
	args: { ...runAuth, purchaseId: v.string() },
	returns: vCheckoutCancelResult,
	handler: async (ctx, args): Promise<Infer<typeof vCheckoutCancelResult>> =>
		await withAgentToolErrors(async () => {
			const actor = await activeActor(ctx, args, true);
			const purchase = await requirePurchase(ctx, args.purchaseId, actor.userId);

			switch (purchase.status) {
				case 'awaiting_approval':
					break;
				case 'settled':
					return { status: 'approved' as const };
				case 'expired':
					return { status: expiredOutcome(await readAuthorization(ctx, purchase.authorizationId)) };
				default:
					return { status: purchase.status };
			}

			try {
				await agentcardRequest(
					await agentcardToken(ctx),
					`/api/v2/checkout/authorizations/${encodeURIComponent(purchase.authorizationId)}/cancel`,
					z.unknown(),
					{ method: 'POST', body: {} }
				);
			} catch (error) {
				if (error instanceof AgentcardError && error.code === 'outcome_unknown') {
					return { status: 'outcome_unknown' as const };
				}

				throw error;
			}

			await ctx.runMutation(internal.payments.updatePurchase, {
				authorizationId: purchase.authorizationId,
				status: 'cancelled'
			});

			return { status: 'cancelled' as const };
		})
});

function httpsLink(link: string | undefined, name: string): string | undefined {
	if (link === undefined) return undefined;

	const trimmed = link.trim();
	let protocol: string | undefined;

	try {
		protocol = new URL(trimmed).protocol;
	} catch {
		protocol = undefined;
	}

	if (protocol !== 'https:') throw new Error(`${name} must be an https URL.`);

	return trimmed;
}

export const reportOrder = action({
	args: {
		...runAuth,
		purchaseId: v.string(),
		outcome: v.optional(vOrderOutcome),
		orderNumber: v.optional(v.string()),
		orderLink: v.optional(v.string()),
		trackingLink: v.optional(v.string())
	},
	returns: vReportOrderResult,
	handler: async (ctx, args) =>
		await withAgentToolErrors(async () => {
			const actor = await activeActor(ctx, args);
			const { authorizationId } = await requirePurchase(ctx, args.purchaseId, actor.userId);

			if (args.outcome === 'failed') {
				await ctx.runMutation(internal.payments.updatePurchase, {
					authorizationId,
					status: 'failed'
				});

				return {};
			}

			const orderNumber = args.orderNumber?.trim();

			if (!orderNumber) throw new Error('Order number is required.');

			await ctx.runMutation(internal.payments.updatePurchase, {
				authorizationId,
				orderNumber,
				orderLink: httpsLink(args.orderLink, 'orderLink'),
				trackingLink: httpsLink(args.trackingLink, 'trackingLink')
			});

			return {};
		})
});

const vSavedCards = v.array(
	v.object({
		id: v.string(),
		brand: v.string(),
		last4: v.string(),
		expiryMonth: v.number(),
		expiryYear: v.number()
	})
);

export const listMyCards = action({
	args: {},
	returns: vSavedCards,
	handler: async (ctx): Promise<Infer<typeof vSavedCards>> => {
		const user: string | null = await ctx.runQuery(internal.payments.agentcardUserId, {
			userId: await getUserId(ctx)
		});

		if (!user) return [];

		let cards: z.infer<typeof vaultCards>;

		try {
			cards = await agentcardRequest(
				await agentcardToken(ctx),
				`/api/v2/vault_cards?user_id=${encodeURIComponent(user)}`,
				vaultCards
			);
		} catch (error) {
			if (isUnknownAgentcardUser(error)) return [];

			throw error;
		}

		return cards.data.map((card) => ({
			id: card.id,
			brand: card.brand,
			last4: card.last4,
			expiryMonth: card.expiry_month,
			expiryYear: card.expiry_year
		}));
	}
});

export const createCardLink = action({
	args: {},
	returns: v.object({ url: v.string() }),
	handler: async (ctx): Promise<{ url: string }> => {
		const userId = await getUserId(ctx);

		const linked: string | null = await ctx.runQuery(internal.payments.agentcardUserId, {
			userId
		});

		const session = await agentcardRequest(
			await agentcardToken(ctx),
			'/api/v2/vault_sessions',
			createdVaultSession,
			{
				method: 'POST',
				body: linked
					? { external_user_id: userId, approval_mode: 'customer', steps: ['card'] }
					: { external_user_id: userId, approval_mode: 'customer' }
			}
		);

		return { url: session.url };
	}
});

export const listMyPurchases = query({
	args: {},
	returns: v.array(vPurchase),
	handler: async (ctx) => {
		const userId = await getUserId(ctx);

		const purchases = await ctx.db
			.query('purchases')
			.withIndex('by_userId', (query) => query.eq('userId', userId))
			.order('desc')
			.take(100);

		return purchases.filter(isListed).map(purchaseView);
	}
});

export const pendingThreadApprovals = query({
	args: { threadId: v.id('threadRecords') },
	returns: v.array(vPendingApproval),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const thread = await ctx.db.get('threadRecords', args.threadId);

		if (thread?.userId !== userId) return [];

		const purchases = await ctx.db
			.query('purchases')
			.withIndex('by_threadId_status', (query) =>
				query.eq('threadId', args.threadId).eq('status', 'awaiting_approval')
			)
			.filter((query) => query.neq(query.field('approvalUrl'), undefined))
			.take(20);

		return purchases.flatMap((purchase) =>
			isListed(purchase) && purchase.approvalUrl
				? [{ ...purchaseView(purchase), approvalUrl: purchase.approvalUrl }]
				: []
		);
	}
});
