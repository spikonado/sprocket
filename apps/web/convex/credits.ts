import { v } from 'convex/values';
import { internalMutation, internalQuery, type QueryCtx } from '@convex/_generated/server';
import { resolveCustomerOwner } from '@convex/billingCustomers';
import { posthog } from '@convex/lib/analytics';
import { creditExpiresAt, grantForPayment } from '@convex/lib/credits';
import { vCreditPackExpiry, vCreditPackTerms, vPackPrice } from '@convex/lib/pricingValidators';
import { chargeUsage } from '@convex/lib/quota';
import { priceForProduct } from '@convex/pricing';

function getPackRow(ctx: QueryCtx, productId: string) {
	return ctx.db
		.query('creditPacks')
		.withIndex('by_productId', (q) => q.eq('productId', productId))
		.unique();
}

export const getSellablePack = internalQuery({
	args: { productId: v.string() },
	returns: v.union(vCreditPackTerms, v.null()),
	handler: async (ctx, { productId }) => {
		const pack = await getPackRow(ctx, productId);

		if (!pack || !priceForProduct(productId, pack.price)) return null;

		return { units: pack.units, expiresAfter: pack.expiresAfter };
	}
});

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
		expiresAfter: vCreditPackExpiry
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
				const pack = await getPackRow(ctx, args.productId);
				await posthog.capture(ctx, {
					distinctId: existing.userId,
					event: 'payment_refunded',
					properties: {
						pack: args.productId,
						credits: existing.units,
						amount_usd: pack?.price ? pack.price.amountMinor / 100 : null,
						currency: pack?.price?.currency ?? 'USD',
						dodo_payment_id: args.paymentId
					}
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
			const pack = await getPackRow(ctx, args.productId);
			await posthog.capture(ctx, {
				distinctId: userId,
				event: 'credit_pack_purchased',
				properties: {
					pack: args.productId,
					credits: args.units,
					amount_usd: pack?.price ? pack.price.amountMinor / 100 : null,
					currency: pack?.price?.currency ?? 'USD',
					dodo_payment_id: args.paymentId
				}
			});
		}

		return null;
	}
});

export const listPackProducts = internalQuery({
	args: {},
	returns: v.array(v.string()),
	handler: async (ctx) =>
		(await ctx.db.query('creditPacks').collect()).map((pack) => pack.productId)
});

export const setPackPrice = internalMutation({
	args: { productId: v.string(), price: v.union(vPackPrice, v.null()) },
	returns: v.null(),
	handler: async (ctx, { productId, price }) => {
		const pack = await getPackRow(ctx, productId);

		if (pack) await ctx.db.patch('creditPacks', pack._id, { price: price ?? undefined });

		return null;
	}
});
