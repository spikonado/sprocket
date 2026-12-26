import { internal } from '@convex/_generated/api';
import { internalMutation, query } from '@convex/_generated/server';
import { v, type Infer } from 'convex/values';
import { getUserId } from '@convex/lib/auth';
import { vMyUsage } from '@convex/lib/docs';
import { chargeUsage, readQuota } from '@convex/lib/quota';
import { usageMeters } from '@convex/lib/usageMeters';

/** Blocked users never charge, so without this a debt above one window's allowance never shrinks. */
export const settleDebts = internalMutation({
	args: { cursor: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const { page, isDone, continueCursor } = await ctx.db
			.query('usageDebts')
			.paginate({ cursor: args.cursor ?? null, numItems: 50 });

		for (const debt of page) await chargeUsage(ctx, debt.userId, 0);

		if (!isDone) {
			await ctx.scheduler.runAfter(0, internal.usage.settleDebts, { cursor: continueCursor });
		}

		return null;
	}
});

export const getMyUsage = query({
	args: { now: v.number() },
	returns: vMyUsage,
	handler: async (ctx, args): Promise<Infer<typeof vMyUsage>> => {
		const now = args.now;

		if (!Number.isFinite(now)) throw new Error('Usage display time must be finite.');
		const userId = await getUserId(ctx);
		const quota = await readQuota(ctx, userId, now);
		const { tier, label: tierLabel, limits } = quota.plan;
		const { grants, window } = quota;
		const [next] = grants;

		const credits = next
			? {
					remaining: quota.credits,
					nextExpiresAt: next.expiresAt,
					nextExpiringAmount: next.units - next.used
				}
			: undefined;

		const resetsAt = window.end;
		const exhausted = quota.available <= 0;
		// Unpaid debt shows as usage because the next charge pays it first.
		const used = quota.used + quota.debt;

		return {
			tier,
			tierLabel,
			exhausted,
			resetsAt: exhausted ? resetsAt : null,
			meters: usageMeters.map((meter) => ({
				id: meter.id,
				label: meter.label,
				used,
				limit: limits[meter.id],
				resetsAt
			})),
			credits
		};
	}
});
