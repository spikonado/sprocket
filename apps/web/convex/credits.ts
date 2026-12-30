import { v } from 'convex/values';
import { internalMutation } from '@convex/_generated/server';
import { resolveCustomerOwner } from '@convex/billingCustomers';
import { posthog } from '@convex/lib/analytics';
import { creditExpiresAt, grantForPayment } from '@convex/lib/credits';
import { vCreditExpiry } from '@convex/lib/pricingValidators';
import { chargeUsage } from '@convex/lib/quota';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/usageMeters';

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
		succeeded: v.boolean(),
		grantAction: v.union(v.literal('grant'), v.literal('revoke'), v.literal('revokeAndRecover')),
		paidAt: v.number(),
		dodoCustomerId: v.string(),
		metadataUserId: v.optional(v.string()),
		productId: v.string(),
		units: v.number(),
		expiresAfter: vCreditExpiry
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const existing = await grantForPayment(ctx, args.paymentId);
		const revoked = args.grantAction !== 'grant';

		if (existing) {
			if (!revoked) return null;

			const firstRevocation = existing.revokedAt === undefined;
			const recover = args.grantAction === 'revokeAndRecover';

			// Replays must not charge grants revoked before we tracked recovery.
			if (!firstRevocation && (!recover || existing.refundRecovery !== 'pending')) return null;

			await ctx.db.patch('creditGrants', existing._id, {
				revokedAt: existing.revokedAt ?? Date.now(),
				refundRecovery: recover ? 'recovered' : 'pending'
			});

			if (recover && existing.used > 0) {
				await chargeUsage(ctx, existing.userId, existing.used);
			}

			if (firstRevocation) {
				await posthog.capture(ctx, {
					distinctId: existing.userId,
					event: 'payment_refunded',
					properties: creditProperties(existing.units, args.paymentId)
				});
			}

			return null;
		}

		if (!args.succeeded) return null;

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
			revokedAt: revoked ? Date.now() : undefined
		});

		if (!revoked) {
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'credits_purchased',
				properties: creditProperties(args.units, args.paymentId)
			});
		}

		return null;
	}
});
