import { v } from 'convex/values';
import { internalMutation } from '@convex/_generated/server';
import { resolveCustomerOwner } from '@convex/billingCustomers';
import { posthog } from '@convex/lib/analytics';
import { creditExpiresAt, grantForPayment } from '@convex/lib/credits';
import { vCreditExpiry } from '@convex/lib/pricingValidators';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/usageMeters';
import { vPaymentOutcome } from '@convex/lib/validators';
import { settleTopUp } from '@convex/topUps';

function creditProperties(units: number, paymentId: string) {
	return {
		credits: units,
		amount_usd: units / MODEL_USAGE_UNITS_PER_DOLLAR,
		currency: 'USD',
		dodo_payment_id: paymentId
	};
}

export const syncPayment = internalMutation({
	args: {
		paymentId: v.string(),
		status: vPaymentOutcome,
		revoked: v.boolean(),
		paidAt: v.number(),
		dodoCustomerId: v.string(),
		metadataUserId: v.optional(v.string()),
		productId: v.optional(v.string()),
		topUpId: v.optional(v.string()),
		units: v.number(),
		expiresAfter: vCreditExpiry
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const topUpId = args.topUpId && ctx.db.normalizeId('topUps', args.topUpId);

		if (topUpId) await settleTopUp(ctx, topUpId, args);

		const existing = await grantForPayment(ctx, args.paymentId);

		if (existing) {
			if (args.revoked && existing.revokedAt === undefined) {
				await ctx.db.patch('creditGrants', existing._id, { revokedAt: Date.now() });
				await posthog.capture(ctx, {
					distinctId: existing.userId,
					event: 'payment_refunded',
					properties: creditProperties(existing.units, args.paymentId)
				});
			}

			return null;
		}

		if (args.status !== 'succeeded') return null;

		const userId = await resolveCustomerOwner(ctx, args.dodoCustomerId, args.metadataUserId);

		if (!userId) {
			console.error(
				`Dodo payment ${args.paymentId} belongs to unknown customer ${args.dodoCustomerId}.`
			);

			return null;
		}

		await ctx.db.insert('creditGrants', {
			userId,
			paymentId: args.paymentId,
			productId: args.productId,
			units: args.units,
			used: 0,
			expiresAt: creditExpiresAt(args.paidAt, args.expiresAfter),
			revokedAt: args.revoked ? Date.now() : undefined
		});

		if (!args.revoked) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'credits_purchased',
				properties: creditProperties(args.units, args.paymentId)
			});
		}

		return null;
	}
});
