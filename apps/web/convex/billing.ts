import { ConvexError, v, type Infer } from 'convex/values';
import { api, internal } from '@convex/_generated/api';
import {
	action,
	env,
	internalQuery,
	mutation,
	query,
	type ActionCtx
} from '@convex/_generated/server';
import type { UserIdentity } from 'convex/server';
import { vSignup } from '@convex/acquisition';
import { ensureCurrentUser, getUserBySubject, getUserId, requireIdentity } from '@convex/lib/auth';
import { grantForPayment } from '@convex/lib/credits';
import { readDodoEnvironment, topUpProductId } from '@convex/lib/dodoProducts';
import type { CheckoutPurchase } from '@convex/lib/pricingValidators';
import { resolvePlan } from '@convex/lib/tiers';
import { isTopUpAmount, MIN_TOP_UP_CENTS, PENDING_TOP_UP_ERROR } from '@convex/lib/topUps';
import {
	vBillingInterval,
	vCheckoutAttemptStatus,
	vDodoMode,
	vSubscriptionTier,
	vTopUpStatus
} from '@convex/lib/validators';
import { usableMandate } from '@convex/topUps';

type DodoMode = Infer<typeof vDodoMode>;

type CheckoutStatus = Infer<typeof vCheckoutAttemptStatus>;

const vCheckoutStart = v.object({
	checkout_url: v.string(),
	mode: vDodoMode,
	attemptId: v.string()
});

type CheckoutStart = Infer<typeof vCheckoutStart>;

type TopUpStatus = Infer<typeof vTopUpStatus>;

function paymentsMode(): DodoMode {
	const environment = readDodoEnvironment(env);

	if (!env.DODO_PAYMENTS_API_KEY?.trim()) throw new ConvexError('Payments are not configured.');

	return environment === 'live_mode' ? 'live' : 'test';
}

function requireTopUp(creditCents: number): string {
	const productId = topUpProductId(env);

	if (!productId) throw new ConvexError('Credits are not available right now.');

	if (!isTopUpAmount(creditCents)) {
		throw new ConvexError(`Add at least $${(MIN_TOP_UP_CENTS / 100).toFixed(2)} of credits.`);
	}

	return productId;
}

async function reconcilePendingTopUp(ctx: ActionCtx, userId: string): Promise<void> {
	const pending = await ctx.runQuery(internal.topUps.getPending, { userId });

	if (pending) await ctx.runAction(internal.dodo.reconcileTopUp, pending);
}

function pricingPageUrls(params: Record<string, string>) {
	const origin = env.SPROCKET_MARKETING_ORIGIN?.trim().replace(/\/$/, '');

	if (!origin) throw new Error('SPROCKET_MARKETING_ORIGIN must be configured for billing.');
	const query = new URLSearchParams(params).toString();

	return {
		returnUrl: `${origin}/pricing?checkout=return&${query}`,
		cancelUrl: `${origin}/pricing?checkout=cancel&${query}`
	};
}

async function startCheckout(
	ctx: ActionCtx,
	identity: UserIdentity,
	{
		productId,
		purchase,
		pageParams
	}: {
		productId: string;
		purchase: CheckoutPurchase;
		pageParams: Record<string, string>;
	}
): Promise<CheckoutStart> {
	const mode = paymentsMode();

	if (!env.DODO_PAYMENTS_WEBHOOK_SECRET?.trim()) {
		throw new ConvexError('Payments are not configured.');
	}

	await ctx.runMutation(api.billing.ensureMySubscription, {});

	const session = await ctx.runAction(internal.dodo.createCheckout, {
		userId: identity.subject,
		email: identity.email,
		name: identity.name ?? identity.nickname ?? identity.email ?? identity.subject,
		productId,
		purchase,
		...pricingPageUrls(pageParams)
	});

	return {
		checkout_url: session.checkoutUrl,
		mode,
		attemptId: session.sessionId
	};
}

export const getMySubscription = query({
	args: {},
	returns: v.object({
		tier: vSubscriptionTier,
		tierLabel: v.string(),
		billingManaged: v.boolean(),
		hasSavedPaymentMethod: v.boolean(),
		accessPhase: v.optional(
			v.union(
				v.literal('active'),
				v.literal('scheduled_cancel'),
				v.literal('ended'),
				v.literal('none')
			)
		)
	}),
	handler: async (ctx) => {
		const userId = await getUserId(ctx);
		const plan = await resolvePlan(ctx, userId, Date.now());
		const user = await getUserBySubject(ctx.db, userId);

		let accessPhase: 'none' | 'scheduled_cancel' | 'active' = 'active';

		if (plan.tier === 'free') accessPhase = 'none';
		else if (plan.subscription?.cancelAtNextBillingDate) accessPhase = 'scheduled_cancel';

		return {
			tier: plan.tier,
			tierLabel: plan.label,
			billingManaged: user?.dodoCustomerId !== undefined,
			hasSavedPaymentMethod: (await usableMandate(ctx, userId)) !== null,
			accessPhase
		};
	}
});

export const ensureMySubscription = mutation({
	args: { expectedSubject: v.optional(v.string()), signup: v.optional(vSignup) },
	returns: v.null(),
	handler: async (ctx, args) => {
		await ensureCurrentUser(ctx, args);

		return null;
	}
});

export const checkout = action({
	args: {
		tier: v.string(),
		interval: vBillingInterval
	},
	returns: vCheckoutStart,
	handler: async (ctx, { tier, interval }): Promise<CheckoutStart> => {
		const identity = await requireIdentity(ctx);

		if (tier === 'free') throw new ConvexError('The Free tier does not use checkout.');

		const productId: string | null = await ctx.runQuery(internal.pricing.getTierProduct, {
			tierId: tier,
			interval
		});

		if (!productId) {
			throw new ConvexError(`No ${interval} checkout product is configured for tier "${tier}".`);
		}

		return await startCheckout(ctx, identity, {
			productId,
			purchase: { kind: 'subscription' },
			pageParams: { tier }
		});
	}
});

export const checkoutTopUp = action({
	args: { creditCents: v.number() },
	returns: vCheckoutStart,
	handler: async (ctx, { creditCents }): Promise<CheckoutStart> => {
		const identity = await requireIdentity(ctx);
		const productId = requireTopUp(creditCents);

		// A second purchase could double charge while a saved-method charge is unresolved.
		await reconcilePendingTopUp(ctx, identity.subject);

		if (await ctx.runQuery(internal.topUps.getPending, { userId: identity.subject })) {
			throw new ConvexError(PENDING_TOP_UP_ERROR);
		}

		return await startCheckout(ctx, identity, {
			productId,
			purchase: { kind: 'topUp', creditCents },
			pageParams: { credits: String(creditCents / 100) }
		});
	}
});

/** Calls with the same `attemptId` charge once, so the client can repeat one whose response it lost. */
export const chargeTopUp = action({
	args: { creditCents: v.number(), attemptId: v.string() },
	returns: v.null(),
	handler: async (ctx, { creditCents, attemptId }): Promise<null> => {
		const { subject: userId } = await requireIdentity(ctx);
		paymentsMode();
		requireTopUp(creditCents);

		await reconcilePendingTopUp(ctx, userId);

		const topUp = await ctx.runMutation(internal.topUps.begin, { userId, attemptId, creditCents });

		if (topUp) await ctx.runAction(internal.dodo.chargeTopUp, { userId, creditCents, ...topUp });

		return null;
	}
});

export const getTopUpStatus = action({
	args: { attemptId: v.string() },
	returns: v.union(vTopUpStatus, v.null()),
	handler: async (ctx, { attemptId }): Promise<TopUpStatus | null> => {
		const { subject: userId } = await requireIdentity(ctx);
		const read = () => ctx.runQuery(internal.topUps.getForAttempt, { userId, attemptId });
		let topUp = await read();

		if (topUp?.pending) {
			await ctx.runAction(internal.dodo.reconcileTopUp, topUp.pending);
			topUp = await read();
		}

		return topUp && { status: topUp.status, creditsAdded: topUp.creditsAdded };
	}
});

export const getCheckoutStatus = action({
	args: { attemptId: v.string() },
	returns: v.object({
		attemptId: v.string(),
		status: vCheckoutAttemptStatus,
		mode: vDodoMode,
		activated: v.optional(v.boolean()),
		creditsAdded: v.optional(v.boolean())
	}),
	handler: async (
		ctx,
		{ attemptId }
	): Promise<{
		attemptId: string;
		status: CheckoutStatus;
		mode: DodoMode;
		activated?: boolean;
		creditsAdded?: boolean;
	}> => {
		const identity = await requireIdentity(ctx);
		const mode = paymentsMode();

		const { status, paymentId }: { status: CheckoutStatus; paymentId: string | null } =
			await ctx.runAction(internal.dodo.getCheckoutStatus, { sessionId: attemptId });

		if (status !== 'succeeded' || !paymentId) return { attemptId, status, mode };

		const outcome: { activated: boolean; creditsAdded: boolean } = await ctx.runQuery(
			internal.billing.checkoutOutcome,
			{ userId: identity.subject, paymentId, now: Date.now() }
		);

		return { attemptId, status, mode, ...outcome };
	}
});

export const checkoutOutcome = internalQuery({
	args: { userId: v.string(), paymentId: v.string(), now: v.number() },
	returns: v.object({ activated: v.boolean(), creditsAdded: v.boolean() }),
	handler: async (ctx, { userId, paymentId, now }) => {
		const grant = await grantForPayment(ctx, paymentId);

		return {
			activated: (await resolvePlan(ctx, userId, now)).subscription !== null,
			creditsAdded: grant?.userId === userId
		};
	}
});

export const customerPortal = action({
	args: {},
	returns: v.object({ portal_url: v.string() }),
	handler: async (ctx): Promise<{ portal_url: string }> => {
		paymentsMode();
		const userId = await getUserId(ctx);

		const dodoCustomerId = await ctx.runQuery(internal.billingCustomers.getDodoCustomerId, {
			userId
		});

		if (!dodoCustomerId) throw new ConvexError('This account does not have a billing customer.');

		const portalUrl: string = await ctx.runAction(internal.dodo.createCustomerPortal, {
			dodoCustomerId
		});

		return { portal_url: portalUrl };
	}
});
