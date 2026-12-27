import { afterEach, expect, it, vi } from 'vitest';
import { internal } from '@convex/_generated/api';
import { emptyCounts } from '@convex/lib/tokenUsage';
import { finishDueScheduledFunctions, initConvexTest } from './test.setup';

afterEach(() => vi.useRealTimers());

it('expires old debit IDs and hourly usage in batches while preserving daily totals', async () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2027-03-30T12:00:00Z'));
	const t = initConvexTest();
	await t.run(async (ctx) => {
		for (let index = 0; index < 260; index++) {
			await ctx.db.insert('gatewayDebits', { userId: 'user_alice', requestId: `old_${index}` });
		}
	});

	vi.setSystemTime(new Date('2027-03-31T12:30:00Z'));

	const kept = await t.run(async (ctx) => {
		await ctx.db.insert('gatewayDebits', { userId: 'user_alice', requestId: 'recent' });

		const insert = (userId: string, granularity: 'hour' | 'day', date: string) =>
			ctx.db.insert('userTokenUsage', {
				userId,
				granularity,
				bucketStart: Date.parse(date),
				provider: 'spikonado',
				model: 'gpt-5.6-sol',
				serviceTier: 'standard',
				cacheWriteTtl: null,
				calls: 1,
				standard: emptyCounts,
				longContext: emptyCounts
			});

		for (let index = 0; index < 130; index++) {
			await insert(`user_${index}`, 'hour', '2027-03-24T11:00:00Z');
		}

		return [
			await insert('user_alice', 'hour', '2027-03-24T12:00:00Z'),
			await insert('user_alice', 'day', '2020-01-01T00:00:00Z'),
			await insert('user_bob', 'day', '2027-03-31T00:00:00Z')
		];
	});

	await t.mutation(internal.usageRetention.sweep, {});
	await finishDueScheduledFunctions(t);

	const remaining = await t.run((ctx) => ctx.db.query('userTokenUsage').collect());
	expect(remaining.map((row) => row._id)).toEqual(kept);
	const debits = await t.run((ctx) => ctx.db.query('gatewayDebits').collect());
	expect(debits.map((row) => row.requestId)).toEqual(['recent']);
});
