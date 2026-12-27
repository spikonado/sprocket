import type { Doc } from '@convex/_generated/dataModel';
import type { QueryCtx } from '@convex/_generated/server';
import { utcMonth } from '@convex/lib/billingWindows';
import type { CreditPackExpiry } from '@convex/lib/pricingValidators';

const DAY = 24 * 60 * 60 * 1_000;

export function creditExpiresAt(paidAt: number, { count, unit }: CreditPackExpiry): number {
	if (unit === 'day') return paidAt + count * DAY;

	const paid = new Date(paidAt);
	const months = unit === 'year' ? count * 12 : count;

	return utcMonth(paid.getUTCFullYear(), paid.getUTCMonth() + months, paid.getUTCDate(), paid);
}

export function grantForPayment(ctx: QueryCtx, paymentId: string) {
	return ctx.db
		.query('creditGrants')
		.withIndex('by_paymentId', (q) => q.eq('paymentId', paymentId))
		.unique();
}

export async function spendableGrants(
	ctx: QueryCtx,
	userId: string,
	now: number
): Promise<Doc<'creditGrants'>[]> {
	const grants = await ctx.db
		.query('creditGrants')
		.withIndex('by_userId_and_expiresAt', (q) => q.eq('userId', userId).gt('expiresAt', now))
		.collect();

	return grants.filter((grant) => grant.revokedAt === undefined && grant.used < grant.units);
}

export function planCreditDraw(grants: Doc<'creditGrants'>[], units: number) {
	const updates = [];
	let debt = units;
	let remaining = 0;
	let next;

	for (const grant of grants) {
		const drawn = Math.min(debt, grant.units - grant.used);
		const used = grant.used + drawn;

		if (drawn > 0) updates.push({ id: grant._id, used });
		debt -= drawn;

		if (used < grant.units) {
			remaining += grant.units - used;
			next ??= { nextExpiresAt: grant.expiresAt, nextExpiringAmount: grant.units - used };
		}
	}

	return { updates, debt, credits: next && { remaining, ...next } };
}
