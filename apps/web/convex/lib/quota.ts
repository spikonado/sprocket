import type { MutationCtx, QueryCtx } from '@convex/_generated/server';
import { posthog } from '@convex/lib/analytics';
import { billingWindow } from '@convex/lib/billingWindows';
import { planCreditDraw, spendableGrants } from '@convex/lib/credits';
import { PRICING_URL, resolvePlan, type SubscriptionTier } from '@convex/lib/tiers';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Preview settlement so the usage page shows spendable credits even before the daily sweep. */
export async function readQuota(ctx: QueryCtx, userId: string, now: number, units = 0) {
	const plan = await resolvePlan(ctx, userId, now);
	const window = billingWindow(plan.subscription, now);

	const row = await ctx.db
		.query('usage')
		.withIndex('by_userId_and_windowStart', (q) =>
			q.eq('userId', userId).eq('windowStart', window.start)
		)
		.unique();

	const grants = await spendableGrants(ctx, userId, now);

	const debtRow = await ctx.db
		.query('usageDebts')
		.withIndex('by_userId', (q) => q.eq('userId', userId))
		.unique();

	const used = row?.used ?? 0;
	const allowance = Math.max(0, plan.limits.modelUsage - used);
	const owed = units + (debtRow?.units ?? 0);
	const fromAllowance = Math.min(owed, allowance);
	const { updates, debt, credits } = planCreditDraw(grants, owed - fromAllowance);

	return {
		plan,
		window,
		row,
		used: used + fromAllowance,
		debtRow,
		updates,
		credits,
		debt,
		resetsAt: debt < plan.limits.modelUsage ? window.end : null,
		available: allowance - fromAllowance + (credits?.remaining ?? 0) - debt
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
	const { plan, resetsAt, available } = await readQuota(ctx, userId, now);
	const { tier } = plan;

	if (available > 0) return { tier, exhausted: false };

	const reset = resetsAt === null ? '' : ` It resets in ${formatRetryAfter(resetsAt - now)}.`;

	return {
		tier,
		exhausted: true,
		message:
			plan.limits.modelUsage === 0
				? `Your ${plan.label} plan doesn't include Sprocket AI usage. Connect your own provider, or upgrade or purchase credits at ${PRICING_URL}.`
				: `Your Sprocket usage limit has been reached.${reset} Upgrade your plan, or switch to another provider.`
	};
}

export async function chargeUsage(ctx: MutationCtx, userId: string, units: number): Promise<void> {
	const quota = await readQuota(ctx, userId, Date.now(), units);
	const { row, used, debtRow, debt } = quota;

	for (const update of quota.updates) {
		await ctx.db.patch('creditGrants', update.id, { used: update.used });
	}

	if (used !== (row?.used ?? 0)) {
		if (row) await ctx.db.patch('usage', row._id, { used });
		else await ctx.db.insert('usage', { userId, windowStart: quota.window.start, used });
	}

	if (debt !== (debtRow?.units ?? 0)) {
		if (!debtRow) await ctx.db.insert('usageDebts', { userId, units: debt });
		else if (debt === 0) await ctx.db.delete('usageDebts', debtRow._id);
		else await ctx.db.patch('usageDebts', debtRow._id, { units: debt });
	}

	if (quota.available + units > 0 && quota.available <= 0) {
		await posthog.capture(ctx, {
			distinctId: userId,
			event: 'quota_exhausted',
			properties: { tier: quota.plan.tier }
		});
	}
}
