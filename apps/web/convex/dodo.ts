'use node';

import DodoPayments from 'dodopayments';
import type {
	CheckoutSessionStatus,
	Subscription,
	SubscriptionListResponse,
	SubscriptionStatus
} from 'dodopayments/resources';
import { ConvexError, v, type Infer } from 'convex/values';
import { z } from 'zod';
import { internal } from '@convex/_generated/api';
import { env, internalAction, type ActionCtx } from '@convex/_generated/server';
import {
	matchesBillingInterval,
	readDodoEnvironment,
	type BillingInterval
} from '@convex/lib/dodoProducts';
import { vCheckoutPurchase, type Price } from '@convex/lib/pricingValidators';
import { TOP_UP_EXPIRY, topUpFeeCents, topUpUnits } from '@convex/lib/topUps';
import { vCheckoutAttemptStatus, vPendingTopUp, type PaymentOutcome } from '@convex/lib/validators';

export const LIVE_SUBSCRIPTION_CHECKOUT_ERROR =
	'You already have a subscription. Use "Manage billing" to change it.';

const CLOCK_SKEW_MS = 60_000;

/** A charge whose payment is still missing after this long needs someone to check it in Dodo. */
const UNRESOLVED_CHARGE_MS = 10 * 60_000;

const LIVE_SUBSCRIPTION_STATUSES: ReadonlySet<SubscriptionStatus> = new Set([
	'active',
	'on_hold',
	'past_due',
	'paused',
	'pending'
]);

const subscriptionEventData = z.object({ subscription_id: z.string() });

const paymentEventData = z.object({ payment_id: z.string() });

const dodoPayment = z.object({
	payment_id: z.string(),
	status: z.string().nullish(),
	created_at: z.string(),
	customer: z.object({ customer_id: z.string() }),
	metadata: z.record(z.string(), z.unknown()),
	product_cart: z.array(z.object({ product_id: z.string(), quantity: z.number() })).nullish(),
	total_amount: z.number(),
	refunds: z.array(z.object({ status: z.string() })),
	disputes: z.array(z.unknown())
});

const checkoutMetadata = z.object({
	userId: z.string().optional(),
	topUpId: z.string().optional(),
	creditUnits: z.coerce.number().optional(),
	creditExpiresAfterCount: z.coerce.number().optional(),
	creditExpiresAfterUnit: z.enum(['day', 'month', 'year']).optional()
});

function createDodoClient(): DodoPayments {
	return new DodoPayments({
		bearerToken: env.DODO_PAYMENTS_API_KEY,
		environment: readDodoEnvironment(env),
		timeout: 8_000
	});
}

function toEpochMs(timestamp: string): number {
	const ms = Date.parse(timestamp);

	if (!Number.isFinite(ms)) throw new Error(`Dodo returned an invalid date "${timestamp}".`);

	return ms;
}

function paymentOutcome(status: string | null | undefined): PaymentOutcome {
	if (status === 'succeeded') return 'succeeded';

	return status === 'failed' || status === 'cancelled' ? 'failed' : 'pending';
}

function dollars(cents: number): string {
	return `$${(cents / 100).toFixed(2)}`;
}

function topUpPrice(creditCents: number) {
	const feeCents = topUpFeeCents(creditCents);

	return {
		product_price: creditCents + feeCents,
		product_currency: 'USD' as const,
		product_description: `${dollars(creditCents)} of AI credits + ${dollars(feeCents)} payment processing fee`
	};
}

function topUpMetadata(userId: string, creditCents: number) {
	return {
		userId,
		creditUnits: String(topUpUnits(creditCents)),
		creditExpiresAfterCount: String(TOP_UP_EXPIRY.count),
		creditExpiresAfterUnit: TOP_UP_EXPIRY.unit
	};
}

async function mirror(
	ctx: ActionCtx,
	subscription: Subscription | SubscriptionListResponse,
	fetchedAt: number
): Promise<void> {
	const owner = {
		fetchedAt,
		metadataUserId: checkoutMetadata.parse(subscription.metadata).userId,
		dodoCustomerId: subscription.customer.customer_id
	};

	if (subscription.on_demand) {
		await ctx.runMutation(internal.topUps.syncMandate, {
			...owner,
			dodoSubscriptionId: subscription.subscription_id,
			usable: subscription.status === 'active' && !subscription.cancel_at_next_billing_date
		});

		return;
	}

	await ctx.runMutation(internal.subscriptions.sync, {
		...owner,
		subscription: {
			dodoSubscriptionId: subscription.subscription_id,
			dodoProductId: subscription.product_id,
			status: subscription.status,
			billingPeriodStart: toEpochMs(subscription.previous_billing_date),
			billingPeriodEnd: toEpochMs(subscription.next_billing_date),
			cancelAtNextBillingDate: subscription.cancel_at_next_billing_date
		}
	});
}

async function syncSubscription(
	ctx: ActionCtx,
	client: DodoPayments,
	dodoSubscriptionId: string
): Promise<void> {
	const fetchedAt = Date.now();
	await mirror(ctx, await client.subscriptions.retrieve(dodoSubscriptionId), fetchedAt);
}

async function listCustomerSubscriptions(client: DodoPayments, dodoCustomerId: string) {
	const page = await client.subscriptions.list({ customer_id: dodoCustomerId, page_size: 100 });

	return page.items;
}

/** Refund and dispute events name the payment instead of carrying it. */
async function syncPayment(
	ctx: ActionCtx,
	client: DodoPayments,
	event: { type: string; data: unknown }
): Promise<void> {
	const payment = dodoPayment.parse(
		event.type.startsWith('payment.')
			? event.data
			: await client.payments.retrieve(paymentEventData.parse(event.data).payment_id)
	);

	const {
		userId,
		topUpId,
		creditUnits,
		creditExpiresAfterCount: count,
		creditExpiresAfterUnit: unit
	} = checkoutMetadata.parse(payment.metadata);

	if (creditUnits === undefined || count === undefined || unit === undefined) return;

	// Saving a new card can create a free payment that inherits the first top-up's metadata.
	if (payment.total_amount <= 0) return;

	await ctx.runMutation(internal.credits.syncPayment, {
		paymentId: payment.payment_id,
		status: paymentOutcome(payment.status),
		revoked:
			event.type === 'refund.succeeded' ||
			event.type.startsWith('dispute.') ||
			payment.disputes.length > 0 ||
			payment.refunds.some(({ status }) => status === 'succeeded'),
		paidAt: toEpochMs(payment.created_at),
		dodoCustomerId: payment.customer.customer_id,
		metadataUserId: userId,
		productId: payment.product_cart?.[0]?.product_id,
		topUpId,
		units: creditUnits,
		expiresAfter: { count, unit }
	});
}

/** Throws on anything retryable so the HTTP route answers 500 and Dodo redelivers. */
export const handleWebhook = internalAction({
	args: { body: v.string(), headers: v.record(v.string(), v.string()) },
	returns: v.union(v.literal('handled'), v.literal('invalid')),
	handler: async (ctx, { body, headers }) => {
		const key = env.DODO_PAYMENTS_WEBHOOK_SECRET?.trim();

		if (!key) throw new Error('DODO_PAYMENTS_WEBHOOK_SECRET is not configured.');
		const client = createDodoClient();
		let event;

		try {
			event = client.webhooks.unwrap(body, { headers, key });
		} catch {
			return 'invalid';
		}

		if (event.type.startsWith('subscription.')) {
			await syncSubscription(ctx, client, subscriptionEventData.parse(event.data).subscription_id);
		} else if (/^(payment|refund|dispute)\./.test(event.type)) {
			await syncPayment(ctx, client, event);
		}

		return 'handled';
	}
});

export const syncCustomer = internalAction({
	args: { dodoCustomerId: v.string() },
	returns: v.null(),
	handler: async (ctx, { dodoCustomerId }) => {
		const fetchedAt = Date.now();
		const subscriptions = await listCustomerSubscriptions(createDodoClient(), dodoCustomerId);

		for (const subscription of subscriptions) await mirror(ctx, subscription, fetchedAt);

		return null;
	}
});

export const syncOverdue = internalAction({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const ids = await ctx.runQuery(internal.subscriptions.listOverdue, { now: Date.now() });
		const client = createDodoClient();

		for (const id of ids) {
			try {
				await syncSubscription(ctx, client, id);
			} catch (error) {
				console.error(`Could not sync Dodo subscription ${id}.`, error);
			}
		}

		return null;
	}
});

async function ensureCustomer(
	ctx: ActionCtx,
	client: DodoPayments,
	{ userId, email, name }: { userId: string; email?: string; name: string }
): Promise<{ dodoCustomerId: string; created: boolean }> {
	const existing = await ctx.runQuery(internal.billingCustomers.getDodoCustomerId, { userId });

	if (existing) return { dodoCustomerId: existing, created: false };

	if (!email?.trim()) throw new ConvexError('Your account does not have a billing email.');

	const customer = await client.customers.create(
		{ email: email.trim(), name, metadata: { userId } },
		{ headers: { 'Idempotency-Key': `sprocket-customer:${userId}` } }
	);

	const dodoCustomerId = await ctx.runMutation(internal.billingCustomers.remember, {
		userId,
		dodoCustomerId: customer.customer_id
	});

	return { dodoCustomerId, created: true };
}

export const createCheckout = internalAction({
	args: {
		userId: v.string(),
		email: v.optional(v.string()),
		name: v.string(),
		productId: v.string(),
		purchase: vCheckoutPurchase,
		returnUrl: v.string(),
		cancelUrl: v.string()
	},
	returns: v.object({ sessionId: v.string(), checkoutUrl: v.string() }),
	handler: async (ctx, args) => {
		const client = createDodoClient();
		const customer = await ensureCustomer(ctx, client, args);
		const { purchase } = args;
		const topUp = purchase.kind === 'topUp' ? purchase : null;

		if (!topUp && !customer.created) {
			const subscriptions = await listCustomerSubscriptions(client, customer.dodoCustomerId);

			if (
				subscriptions.some(
					({ status, on_demand }) => !on_demand && LIVE_SUBSCRIPTION_STATUSES.has(status)
				)
			) {
				throw new ConvexError(LIVE_SUBSCRIPTION_CHECKOUT_ERROR);
			}
		}

		const session = await client.checkoutSessions.create({
			product_cart: [{ product_id: args.productId, quantity: 1 }],
			metadata: topUp ? topUpMetadata(args.userId, topUp.creditCents) : { userId: args.userId },
			...(topUp && {
				subscription_data: {
					on_demand: { mandate_only: false, ...topUpPrice(topUp.creditCents) }
				}
			}),
			return_url: args.returnUrl,
			cancel_url: args.cancelUrl,
			feature_flags: {
				single_page: true,
				// The grant comes from metadata, so a discount would sell credits below cost.
				allow_discount_code: !topUp,
				allow_customer_editing_email: false,
				always_create_new_customer: false
			},
			customer: { customer_id: customer.dodoCustomerId }
		});

		if (!session.checkout_url) throw new Error('Dodo did not return a checkout URL.');

		return { sessionId: session.session_id, checkoutUrl: session.checkout_url };
	}
});

function checkoutStatus({
	payment_id,
	payment_status
}: CheckoutSessionStatus): Infer<typeof vCheckoutAttemptStatus> {
	if (!payment_id || !payment_status) return 'awaiting_payment';

	return paymentOutcome(payment_status);
}

export const getCheckoutStatus = internalAction({
	args: { sessionId: v.string() },
	returns: v.object({ status: vCheckoutAttemptStatus, paymentId: v.union(v.string(), v.null()) }),
	handler: async (_ctx, { sessionId }) => {
		try {
			const session = await createDodoClient().checkoutSessions.retrieve(sessionId);

			return { status: checkoutStatus(session), paymentId: session.payment_id ?? null };
		} catch (error) {
			if (error instanceof DodoPayments.NotFoundError) {
				throw new ConvexError('Unknown checkout attempt.');
			}

			throw error;
		}
	}
});

export const createCustomerPortal = internalAction({
	args: { dodoCustomerId: v.string() },
	returns: v.string(),
	handler: async (_ctx, { dodoCustomerId }) => {
		const session = await createDodoClient().customers.customerPortal.create(dodoCustomerId, {
			send_email: false
		});

		if (!session.link) throw new Error('Dodo did not return a customer portal URL.');

		return session.link;
	}
});

/** Leaves the top-up pending when the outcome is unknown. `reconcileTopUp` finds out without charging again. */
export const chargeTopUp = internalAction({
	args: {
		userId: v.string(),
		topUpId: v.id('topUps'),
		dodoSubscriptionId: v.string(),
		creditCents: v.number()
	},
	returns: v.null(),
	handler: async (ctx, { userId, topUpId, dodoSubscriptionId, creditCents }) => {
		let paymentId;

		try {
			const charge = await createDodoClient().subscriptions.charge(
				dodoSubscriptionId,
				{
					...topUpPrice(creditCents),
					metadata: { ...topUpMetadata(userId, creditCents), topUpId }
				},
				{ maxRetries: 0 }
			);

			paymentId = charge.payment_id;
		} catch (error) {
			console.error(`Could not charge Dodo mandate ${dodoSubscriptionId}.`, error);

			const status = error instanceof DodoPayments.APIError ? error.status : undefined;
			const refused = status !== undefined && status >= 400 && status < 500 && status !== 408;

			if (!refused) return null;

			await ctx.runMutation(internal.topUps.settle, { topUpId, status: 'failed' });

			throw new ConvexError(
				status === 409
					? 'Another payment is still being processed. Wait for it to finish, then try again.'
					: 'Your saved payment method could not be charged. Update it in "Manage billing", then try again.'
			);
		}

		await ctx.runMutation(internal.topUps.settle, { topUpId, status: 'pending', paymentId });

		return null;
	}
});

export const reconcileTopUp = internalAction({
	args: vPendingTopUp.fields,
	returns: v.null(),
	handler: async (ctx, { topUpId, dodoSubscriptionId, paymentId, createdAt }) => {
		const client = createDodoClient();

		const payment = paymentId
			? await client.payments.retrieve(paymentId)
			: await findTopUpPayment(client, dodoSubscriptionId, topUpId, createdAt);

		if (payment) {
			await ctx.runMutation(internal.topUps.settle, {
				topUpId,
				status: paymentOutcome(payment.status),
				paymentId: payment.payment_id
			});
		} else if (createdAt + UNRESOLVED_CHARGE_MS <= Date.now()) {
			console.error(
				`Top-up ${topUpId} on Dodo mandate ${dodoSubscriptionId} has no payment. Check Dodo, and only if it was never charged, run topUps:settle with status "failed".`
			);
		}

		return null;
	}
});

// The SDK's auto-pagination assumes pages start at 1. Dodo's start at 0, so it skips the second page.
async function findTopUpPayment(
	client: DodoPayments,
	dodoSubscriptionId: string,
	topUpId: string,
	createdAt: number
) {
	const query = {
		subscription_id: dodoSubscriptionId,
		created_at_gte: new Date(createdAt - CLOCK_SKEW_MS).toISOString(),
		page_size: 100
	};

	for (let page_number = 0; ; page_number++) {
		const { items } = await client.payments.list({ ...query, page_number });
		const payment = items.find(({ metadata }) => metadata.topUpId === topUpId);

		if (payment || items.length < query.page_size) return payment;
	}
}

async function fetchPrice(
	client: DodoPayments,
	productId: string,
	interval: BillingInterval
): Promise<Price | null> {
	const { name, price } = await client.products.retrieve(productId);

	if (
		price.type !== 'recurring_price' ||
		price.price <= 0 ||
		!matchesBillingInterval(
			interval,
			price.payment_frequency_count,
			price.payment_frequency_interval
		)
	) {
		console.error(`Dodo product ${productId} is not a paid ${interval} subscription.`);

		return null;
	}

	return {
		productId,
		name: name ?? null,
		amountMinor: price.price,
		currency: price.currency,
		paymentFrequencyCount: price.payment_frequency_count,
		paymentFrequencyInterval: price.payment_frequency_interval
	};
}

export const syncPrices = internalAction({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		if (!env.DODO_PAYMENTS_API_KEY?.trim()) return null;

		const products = await ctx.runQuery(internal.pricing.listTierProducts, {});
		const client = createDodoClient();

		for (const product of products) {
			let price;

			try {
				price = await fetchPrice(client, product.productId, product.interval);
			} catch (error) {
				console.error(`Could not load Dodo product ${product.productId}.`, error);

				continue;
			}

			await ctx.runMutation(internal.pricing.setTierPrice, {
				tierId: product.tierId,
				interval: product.interval,
				price
			});
		}

		return null;
	}
});
