import { v, ConvexError } from 'convex/values';
import { mutation, type QueryCtx } from '@convex/_generated/server';
import { userForCredential } from '@convex/lib/gatewayCredential';
import { chargeUsage, gatewayQuotaStatus } from '@convex/lib/quota';
import { vSubscriptionTier } from '@convex/lib/validators';

const vQuota = v.object({
	userId: v.string(),
	tier: vSubscriptionTier,
	exhausted: v.boolean(),
	message: v.optional(v.string())
});

const MAX_QUOTA_CHARGE_UNITS = 1_000_000_000_000;

// Requests can outlive their credential. The cap limits charges from a leaked key after revocation.
const DEBIT_GRACE_MS = 24 * 60 * 60 * 1000;

async function authorizeCredential(ctx: QueryCtx, credential: string) {
	const userId = await userForCredential(ctx, credential);

	return { userId, ...(await gatewayQuotaStatus(ctx, userId)) };
}

// A mutation, because a cached query could miss a billing window reset.
export const authorize = mutation({
	args: { credential: v.string() },
	returns: vQuota,
	handler: (ctx, args) => authorizeCredential(ctx, args.credential)
});

export const checkQuota = mutation({
	args: { token: v.string() },
	returns: vQuota,
	handler: (ctx, args) => authorizeCredential(ctx, args.token)
});

export const consumeQuota = mutation({
	args: {
		token: v.string(),
		units: v.number(),
		requestId: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const userId = await userForCredential(ctx, args.token, Date.now() - DEBIT_GRACE_MS);
		const { requestId } = args;

		if (!Number.isFinite(args.units) || args.units < 0) {
			throw new ConvexError('Invalid quota units.');
		}

		if (args.units > MAX_QUOTA_CHARGE_UNITS) {
			throw new ConvexError('Quota charge exceeds the per-call limit.');
		}

		if (requestId !== undefined) {
			const charged = await ctx.db
				.query('gatewayDebits')
				.withIndex('by_userId_and_requestId', (q) =>
					q.eq('userId', userId).eq('requestId', requestId)
				)
				.unique();

			if (charged) return null;
			await ctx.db.insert('gatewayDebits', { userId, requestId });
		}

		await chargeUsage(ctx, userId, Math.ceil(args.units));

		return null;
	}
});
