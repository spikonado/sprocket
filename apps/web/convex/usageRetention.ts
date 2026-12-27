import { v } from 'convex/values';
import { internal } from '@convex/_generated/api';
import { internalMutation } from '@convex/_generated/server';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BATCH_SIZE = 128;

export const sweep = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		const now = Date.now();
		const cutoff = now - (now % HOUR_MS) - 7 * DAY_MS;

		const expired = await ctx.db
			.query('userTokenUsage')
			.withIndex('by_granularity_bucket', (q) =>
				q.eq('granularity', 'hour').lt('bucketStart', cutoff)
			)
			.take(BATCH_SIZE);

		for (const row of expired) await ctx.db.delete('userTokenUsage', row._id);

		const debits = await ctx.db
			.query('gatewayDebits')
			.withIndex('by_creation_time', (q) => q.lt('_creationTime', now - DAY_MS))
			.take(BATCH_SIZE);

		for (const row of debits) await ctx.db.delete('gatewayDebits', row._id);

		if (expired.length === BATCH_SIZE || debits.length === BATCH_SIZE) {
			await ctx.scheduler.runAfter(0, internal.usageRetention.sweep, {});
		}

		return null;
	}
});
