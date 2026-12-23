import type { MutationCtx, QueryCtx } from '@convex/_generated/server';
import { posthog } from '@convex/lib/analytics';
import { billingWindow } from '@convex/lib/billingWindows';
import { drawCredits, remainingCredits, spendableGrants } from '@convex/lib/credits';
import { PRICING_URL, resolvePlan, type Plan, type SubscriptionTier } from '@convex/lib/tiers';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function readUsage(ctx: QueryCtx, userId: string, plan: Plan, now: number) {
	const window = billingWindow(plan.subscription, now);

	const row = await ctx.db
		.query('usage')
		.withIndex('by_userId_and_windowStart', (q) =>
			q.eq('userId', userId).eq('windowStart', window.start)
		)
		.unique();

	const used = row?.used ?? 0;

	return { window, row, used };
}

/** Debt is overflow no allowance or credit covered; every later charge pays it first. */
export async function readQuota(ctx: QueryCtx, userId: string, now: number) {
	const plan = await resolvePlan(ctx, userId, now);
	const usage = await readUsage(ctx, userId, plan, now);
	const grants = await spendableGrants(ctx, userId, now);

	const debtRow = await ctx.db
		.query('usageDebts')
		.withIndex('by_userId', (q) => q.eq('userId', userId))
		.unique();

	const allowance = Math.max(0, plan.limits.modelUsage - usage.used);
	const credits = remainingCredits(grants);
	const debt = debtRow?.units ?? 0;

	return {
		plan,
		...usage,
		grants,
		debtRow,
		allowance,
		credits,
		debt,
		available: allowance + credits - debt
	};
}

function formatRetryAfter(milliseconds: number): string {
	let remaining = Math.max(SECOND, Math.ceil(milliseconds / SECOND) * SECOND);
	const parts: string[] = [];

	for (const [suffix, size] of [
		['d', DAY],
		['h', HOUR],
		['m', MINUTE]
	] as const) {
		const value = Math.floor(remaining / size);
		remaining %= size;

		if (value > 0) parts.push(`${value}${suffix}`);
	}

	const seconds = remaining / SECOND;

	if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);

	return parts.join(' ');
}

export async function gatewayQuotaStatus(
	ctx: QueryCtx,
	userId: string
): Promise<
	| { tier: SubscriptionTier; exhausted: false }
	| { tier: SubscriptionTier; exhausted: true; message: string }
> {
	const now = Date.now();
	const { plan, window, available } = await readQuota(ctx, userId, now);
	const { tier } = plan;

	if (available > 0) return { tier, exhausted: false };

	return {
		tier,
		exhausted: true,
		message:
			plan.limits.modelUsage === 0
				? `Your ${plan.label} plan doesn't include Sprocket AI usage. Connect your own provider, or upgrade or purchase credits at ${PRICING_URL}.`
				: `Your Sprocket usage limit has been reached. It resets in ${formatRetryAfter(window.end - now)}. Upgrade your plan, or switch to another provider.`
	};
}

export async function chargeUsage(ctx: MutationCtx, userId: string, units: number): Promise<void> {
	if (units <= 0) return;
	const quota = await readQuota(ctx, userId, Date.now());
	const { row, debtRow } = quota;
	const owed = units + quota.debt;
	const fromAllowance = Math.min(owed, quota.allowance);
	const fromCredits = Math.min(owed - fromAllowance, quota.credits);
	const debt = owed - fromAllowance - fromCredits;

	await drawCredits(ctx, quota.grants, fromCredits);

	if (fromAllowance > 0) {
		const used = quota.used + fromAllowance;

		if (row) await ctx.db.patch('usage', row._id, { used });
		else await ctx.db.insert('usage', { userId, windowStart: quota.window.start, used });
	}

	if (debt !== quota.debt) {
		if (!debtRow) await ctx.db.insert('usageDebts', { userId, units: debt });
		else if (debt === 0) await ctx.db.delete('usageDebts', debtRow._id);
		else await ctx.db.patch('usageDebts', debtRow._id, { units: debt });
	}

	if (quota.available > 0 && quota.available - units <= 0) {
		await posthog.capture(ctx, {
			distinctId: userId,
			event: 'quota_exhausted',
			properties: { tier: quota.plan.tier }
		});
	}
}
