import { v } from 'convex/values';
import { internal } from '@convex/_generated/api';
import { internalMutation } from '@convex/_generated/server';
import { utcMonth } from '@convex/lib/billingWindows';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BATCH_SIZE = 128;

export const sweep = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const now = Date.now();
		const today = new Date(now - (now % DAY_MS));

		const cutoffs = {
			hour: now - (now % HOUR_MS) - 7 * DAY_MS,
			day: utcMonth(today.getUTCFullYear(), today.getUTCMonth() - 13, today.getUTCDate(), today)
		};

		let more = false;

		for (const granularity of ['hour', 'day'] as const) {
			const expired = await ctx.db
				.query('userTokenUsage')
				.withIndex('by_granularity_bucket', (q) =>
					q.eq('granularity', granularity).lt('bucketStart', cutoffs[granularity])
				)
				.take(BATCH_SIZE);

			for (const row of expired) await ctx.db.delete('userTokenUsage', row._id);

			more ||= expired.length === BATCH_SIZE;
		}

		if (more) await ctx.scheduler.runAfter(0, internal.usageRetention.sweep, {});

		return null;
	}
});
