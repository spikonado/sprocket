import { v, ConvexError } from 'convex/values';
import { mutation, type MutationCtx, type QueryCtx } from '@convex/_generated/server';
import { constantTimeEqual } from '@convex/lib/auth';
import { userForCredential, userForToken } from '@convex/lib/gatewayCredential';
import { modelGatewayTokenSecret } from '@convex/lib/gatewayFetch';
import { signGatewayCall, type GatewayCall } from '@convex/lib/gatewayToken';
import { chargeUsage, gatewayQuotaStatus } from '@convex/lib/quota';
import { vSubscriptionTier } from '@convex/lib/validators';

const vQuota = v.object({
	userId: v.string(),
	tier: vSubscriptionTier,
	exhausted: v.boolean(),
	message: v.optional(v.string())
});

const MAX_QUOTA_CHARGE_UNITS = 1_000_000_000_000;

async function requireGateway(signature: string, ...call: GatewayCall) {
	const expected = await signGatewayCall(modelGatewayTokenSecret(), ...call);

	if (!constantTimeEqual(expected, signature)) {
		throw new ConvexError('Invalid gateway signature.');
	}
}

async function quotaForUser(ctx: QueryCtx, userId: string) {
	return { userId, ...(await gatewayQuotaStatus(ctx, userId)) };
}

// A cached query could miss a billing window reset. Check the signature before serving usage
// so a misconfigured gateway can't accept requests it can't charge for.
export const authorize = mutation({
	args: { credential: v.string(), signature: v.string() },
	returns: vQuota,
	handler: async (ctx, args) => {
		await requireGateway(args.signature, 'authorize', args.credential);

		return await quotaForUser(ctx, await userForCredential(ctx, args.credential));
	}
});

export const checkQuota = mutation({
	args: { token: v.string() },
	returns: vQuota,
	handler: async (ctx, args) => quotaForUser(ctx, await userForToken(args.token))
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
