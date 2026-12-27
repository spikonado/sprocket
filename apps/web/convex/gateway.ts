import { v, ConvexError } from 'convex/values';
import { mutation, type MutationCtx, type QueryCtx } from '@convex/_generated/server';
import { userForCredential, userForToken } from '@convex/lib/gatewayCredential';
import { modelGatewayTokenSecret } from '@convex/lib/gatewayFetch';
import { isSameSignature, signGatewayCall } from '@convex/lib/gatewayToken';
import { chargeUsage, gatewayQuotaStatus } from '@convex/lib/quota';
import { vSubscriptionTier } from '@convex/lib/validators';

const vQuota = v.object({
	userId: v.string(),
	tier: vSubscriptionTier,
	exhausted: v.boolean(),
	message: v.optional(v.string())
});

const MAX_QUOTA_CHARGE_UNITS = 1_000_000_000_000;

async function requireGateway(
	signature: string,
	name: 'authorize' | 'charge',
	...args: (string | number)[]
) {
	const expected = await signGatewayCall(modelGatewayTokenSecret(), name, ...args);

	if (!isSameSignature(expected, signature)) {
		throw new ConvexError('Invalid gateway signature.');
	}
}

async function authorizeCredential(ctx: QueryCtx, credential: string) {
	const userId = await userForCredential(ctx, credential);

	return { userId, ...(await gatewayQuotaStatus(ctx, userId)) };
}

// A mutation, because a cached query could miss a billing window reset. It's signed so a gateway
// whose secret differs is refused here instead of serving usage it can't charge.
export const authorize = mutation({
	args: { credential: v.string(), signature: v.string() },
	returns: vQuota,
	handler: async (ctx, args) => {
		await requireGateway(args.signature, 'authorize', args.credential);

		return await authorizeCredential(ctx, args.credential);
	}
});

export const checkQuota = mutation({
	args: { token: v.string() },
	returns: vQuota,
	handler: (ctx, args) => authorizeCredential(ctx, args.token)
});

async function chargeOnce(
	ctx: MutationCtx,
	userId: string,
	units: number,
	requestId: string | undefined
): Promise<void> {
	if (!Number.isFinite(units) || units < 0) {
		throw new ConvexError('Invalid quota units.');
	}

	if (units > MAX_QUOTA_CHARGE_UNITS) {
		throw new ConvexError('Quota charge exceeds the per-call limit.');
	}

	if (requestId !== undefined) {
		const charged = await ctx.db
			.query('gatewayDebits')
			.withIndex('by_userId_and_requestId', (q) =>
				q.eq('userId', userId).eq('requestId', requestId)
			)
			.unique();

		if (charged) return;
		await ctx.db.insert('gatewayDebits', { userId, requestId });
	}

	await chargeUsage(ctx, userId, Math.ceil(units));
}

// Signed by the gateway, so a request that outlives its credential is still charged.
export const charge = mutation({
	args: {
		userId: v.string(),
		requestId: v.string(),
		units: v.number(),
		signature: v.string()
	},
	returns: v.null(),
	handler: async (ctx, { userId, requestId, units, signature }) => {
		await requireGateway(signature, 'charge', requestId, units, userId);
		await chargeOnce(ctx, userId, units, requestId);

		return null;
	}
});

export const consumeQuota = mutation({
	args: {
		token: v.string(),
		units: v.number(),
		requestId: v.optional(v.string())
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		await chargeOnce(ctx, await userForToken(args.token), args.units, args.requestId);

		return null;
	}
});
