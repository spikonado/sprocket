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
import {
	vPaymentOutcome,
	vPendingTopUp,
	vSubscriptionStatus,
	vTopUpStatus,
	type PaymentOutcome
} from '@convex/lib/validators';

function paymentLookup(topUp: Doc<'topUps'>) {
	return {
		topUpId: topUp._id,
		dodoSubscriptionId: topUp.dodoSubscriptionId,
		paymentId: topUp.paymentId ?? null,
		createdAt: topUp._creationTime
	};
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

export function usableMandate(ctx: QueryCtx, userId: string) {
	return ctx.db
		.query('creditMandates')
		.withIndex('by_userId_and_status_and_cancelAtNextBillingDate', (q) =>
			q.eq('userId', userId).eq('status', 'active').eq('cancelAtNextBillingDate', false)
		)
		.order('desc')
		.first();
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
	returns: v.union(vTopUpStatus.extend({ pending: v.optional(vPendingTopUp) }), v.null()),
	handler: async (ctx, { userId, attemptId }) => {
		const topUp = await topUpForAttempt(ctx, userId, attemptId);

		if (!topUp) return null;

		if (topUp.status === 'pending') {
			return { status: topUp.status, creditsAdded: false, pending: paymentLookup(topUp) };
		}

		const grant = topUp.paymentId && (await grantForPayment(ctx, topUp.paymentId));

		return { status: topUp.status, creditsAdded: !!grant && grant.userId === userId };
	}
});

export const getPending = internalQuery({
	args: { userId: v.string() },
	returns: v.union(vPendingTopUp, v.null()),
	handler: async (ctx, { userId }) => {
		const pending = await pendingTopUp(ctx, userId);

		return pending && paymentLookup(pending);
	}
});

/** Records the charge before Dodo sees it. Returns null when this attempt was already recorded. */
export const begin = internalMutation({
	args: { userId: v.string(), attemptId: v.string(), creditCents: v.number() },
	returns: v.union(v.object({ topUpId: v.id('topUps'), dodoSubscriptionId: v.string() }), v.null()),
	handler: async (ctx, { userId, attemptId, creditCents }) => {
		const previous = await topUpForAttempt(ctx, userId, attemptId);

		if (previous) {
			if (previous.creditCents !== creditCents) {
				throw new ConvexError(
					'This payment attempt was for a different amount. Check your balance before trying again.'
				);
			}

			return null;
		}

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
			creditCents,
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
