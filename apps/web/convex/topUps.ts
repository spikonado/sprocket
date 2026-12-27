import { ConvexError, v } from 'convex/values';
import {
	internalMutation,
	internalQuery,
	type MutationCtx,
	type QueryCtx
} from '@convex/_generated/server';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { resolveCustomerOwner } from '@convex/billingCustomers';
import { grantForPayment } from '@convex/lib/credits';
import { vPaymentOutcome, vSubscriptionStatus, type PaymentOutcome } from '@convex/lib/validators';

const vTopUp = v.object({
	topUpId: v.id('topUps'),
	dodoSubscriptionId: v.string(),
	paymentId: v.union(v.string(), v.null()),
	status: vPaymentOutcome,
	createdAt: v.number(),
	creditsAdded: v.boolean()
});

async function describeTopUp(ctx: QueryCtx, topUp: Doc<'topUps'> | null) {
	return (
		topUp && {
			topUpId: topUp._id,
			dodoSubscriptionId: topUp.dodoSubscriptionId,
			paymentId: topUp.paymentId ?? null,
			status: topUp.status,
			createdAt: topUp._creationTime,
			creditsAdded:
				topUp.paymentId !== undefined && (await grantForPayment(ctx, topUp.paymentId)) !== null
		}
	);
}

function topUpForAttempt(ctx: QueryCtx, userId: string, attemptId: string) {
	return ctx.db
		.query('topUps')
		.withIndex('by_userId_and_attemptId', (q) => q.eq('userId', userId).eq('attemptId', attemptId))
		.unique();
}

function pendingTopUp(ctx: QueryCtx, userId: string) {
	return ctx.db
		.query('topUps')
		.withIndex('by_userId_and_status', (q) => q.eq('userId', userId).eq('status', 'pending'))
		.unique();
}

/** A mandate on hold or due to be cancelled goes back through checkout, where the user can use another card. */
export async function usableMandate(ctx: QueryCtx, userId: string) {
	const mandates = await ctx.db
		.query('creditMandates')
		.withIndex('by_userId', (q) => q.eq('userId', userId))
		.order('desc')
		.collect();

	return (
		mandates.find(({ status, cancelAtNextBillingDate }) => {
			return status === 'active' && !cancelAtNextBillingDate;
		}) ?? null
	);
}

export const syncMandate = internalMutation({
	args: {
		fetchedAt: v.number(),
		dodoCustomerId: v.string(),
		metadataUserId: v.optional(v.string()),
		mandate: v.object({
			dodoSubscriptionId: v.string(),
			status: vSubscriptionStatus,
			cancelAtNextBillingDate: v.boolean()
		})
	},
	returns: v.null(),
	handler: async (ctx, { fetchedAt, dodoCustomerId, metadataUserId, mandate }) => {
		const existing = await ctx.db
			.query('creditMandates')
			.withIndex('by_dodoSubscriptionId', (q) =>
				q.eq('dodoSubscriptionId', mandate.dodoSubscriptionId)
			)
			.unique();

		if (existing) {
			if (existing.syncedAt <= fetchedAt) {
				await ctx.db.patch('creditMandates', existing._id, { ...mandate, syncedAt: fetchedAt });
			}

			return null;
		}

		const userId = await resolveCustomerOwner(ctx, dodoCustomerId, metadataUserId);

		if (!userId) {
			console.error(
				`Dodo mandate ${mandate.dodoSubscriptionId} belongs to unknown customer ${dodoCustomerId}.`
			);

			return null;
		}

		await ctx.db.insert('creditMandates', { ...mandate, userId, syncedAt: fetchedAt });

		return null;
	}
});

export const getForAttempt = internalQuery({
	args: { userId: v.string(), attemptId: v.string() },
	returns: v.union(vTopUp, v.null()),
	handler: async (ctx, { userId, attemptId }) =>
		describeTopUp(ctx, await topUpForAttempt(ctx, userId, attemptId))
});

export const getPending = internalQuery({
	args: { userId: v.string() },
	returns: v.union(vTopUp, v.null()),
	handler: async (ctx, { userId }) => describeTopUp(ctx, await pendingTopUp(ctx, userId))
});

/** Records the charge before Dodo sees it. Returns null when this attempt was already recorded. */
export const begin = internalMutation({
	args: { userId: v.string(), attemptId: v.string() },
	returns: v.union(v.object({ topUpId: v.id('topUps'), dodoSubscriptionId: v.string() }), v.null()),
	handler: async (ctx, { userId, attemptId }) => {
		if (await topUpForAttempt(ctx, userId, attemptId)) return null;

		if (await pendingTopUp(ctx, userId)) {
			throw new ConvexError(
				'Your last top-up is still being processed. Wait for it to finish before adding more credits.'
			);
		}

		const mandate = await usableMandate(ctx, userId);

		if (!mandate) {
			throw new ConvexError(
				'Your saved payment method is no longer available. Continue to checkout to add credits.'
			);
		}

		const { dodoSubscriptionId } = mandate;

		const topUpId = await ctx.db.insert('topUps', {
			userId,
			attemptId,
			dodoSubscriptionId,
			status: 'pending'
		});

		return { topUpId, dodoSubscriptionId };
	}
});

export async function settleTopUp(
	ctx: MutationCtx,
	topUpId: Id<'topUps'>,
	{ status, paymentId }: { status: PaymentOutcome; paymentId?: string }
): Promise<void> {
	const topUp = await ctx.db.get('topUps', topUpId);

	if (!topUp || topUp.status === 'succeeded') return;

	// A slow status read can land after the webhook that settled the charge.
	if (status === 'pending' && topUp.status !== 'pending') return;

	await ctx.db.patch('topUps', topUpId, { status, ...(paymentId && { paymentId }) });
}

export const settle = internalMutation({
	args: {
		topUpId: v.id('topUps'),
		status: vPaymentOutcome,
		paymentId: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, { topUpId, ...outcome }) => {
		await settleTopUp(ctx, topUpId, outcome);

		return null;
	}
});
