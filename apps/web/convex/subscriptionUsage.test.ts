import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import { chargeUsage, gatewayQuotaStatus } from '@convex/lib/quota';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/tiers';
import { initConvexTest, seedTiers } from './test.setup';

const DAY = 86_400_000;

describe('subscription and usage backend', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it('rolls the monthly usage window and pays carried debt from the new allowance', async () => {
		const t = initConvexTest();
		await seedTiers(t);
		const userId = 'user_usage_rollover';
		const asUser = t.withIdentity({ subject: userId });
		const chargedAt = Date.now();
		await t.run((ctx) => chargeUsage(ctx, userId, 16 * MODEL_USAGE_UNITS_PER_DOLLAR));

		const duringWindow = await asUser.query(api.usage.getMyUsage, { now: chargedAt });
		expect(duringWindow.exhausted).toBe(true);

		const nextMonth = chargedAt + 32 * DAY;
		expect(await asUser.query(api.usage.getMyUsage, { now: nextMonth })).toMatchObject({
			exhausted: false,
			meters: [{ used: MODEL_USAGE_UNITS_PER_DOLLAR }]
		});

		vi.setSystemTime(nextMonth);
		await t.run((ctx) => chargeUsage(ctx, userId, 2 * MODEL_USAGE_UNITS_PER_DOLLAR));
		expect(await asUser.query(api.usage.getMyUsage, { now: nextMonth })).toMatchObject({
			meters: [{ used: 3 * MODEL_USAGE_UNITS_PER_DOLLAR }]
		});
		expect(await asUser.query(api.usage.getMyUsage, { now: nextMonth + 32 * DAY })).toMatchObject({
			meters: [{ used: 0 }]
		});
	});

	it('pays a debt larger than one allowance from each later window while the user is blocked', async () => {
		vi.setSystemTime(new Date('2027-01-15T12:00:00Z'));
		const t = initConvexTest();
		await seedTiers(t);
		const userId = 'user_large_debt';
		const asUser = t.withIdentity({ subject: userId });
		await t.run((ctx) => chargeUsage(ctx, userId, 40 * MODEL_USAGE_UNITS_PER_DOLLAR));
		expect(await asUser.query(api.usage.getMyUsage, { now: Date.now() })).toMatchObject({
			exhausted: true,
			resetsAt: null,
			meters: [{ resetsAt: null }]
		});
		expect(await t.run((ctx) => gatewayQuotaStatus(ctx, userId))).toMatchObject({
			message:
				'Your Sprocket usage limit has been reached. Upgrade your plan, or switch to another provider.'
		});
		const months = [];

		for (const month of ['2027-02-01', '2027-03-01']) {
			vi.setSystemTime(new Date(`${month}T00:10:00Z`));
			await t.mutation(internal.usage.settleDebts, {});
			await t.mutation(internal.usage.settleDebts, {});
			months.push(await asUser.query(api.usage.getMyUsage, { now: Date.now() }));
		}

		expect(months).toMatchObject([
			{
				exhausted: true,
				resetsAt: Date.parse('2027-03-01T00:00:00Z'),
				meters: [{ used: 25 * MODEL_USAGE_UNITS_PER_DOLLAR }]
			},
			{ exhausted: false, meters: [{ used: 10 * MODEL_USAGE_UNITS_PER_DOLLAR }] }
		]);
	});
});
