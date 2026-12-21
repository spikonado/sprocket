import { ConvexError, v, type Infer } from 'convex/values';

const DAY_MS = 24 * 60 * 60 * 1_000;

// Fixed lengths so the cloud sweep and every machine agree on a cutoff.
const UNIT_DAYS = { day: 1, week: 7, month: 30, year: 365 } as const;

export const MAX_RETENTION_COUNT = 10_000;

export const vRetentionPeriod = v.union(
	v.object({
		count: v.number(),
		unit: v.union(v.literal('day'), v.literal('week'), v.literal('month'), v.literal('year'))
	}),
	v.literal('forever')
);

export type RetentionPeriod = Infer<typeof vRetentionPeriod>;

export const FREE_CLOUD_RETENTION = { count: 3, unit: 'month' } as const satisfies RetentionPeriod;

export const DEFAULT_LOCAL_RETENTION: RetentionPeriod = { count: 30, unit: 'day' };

export function retentionMs(period: RetentionPeriod): number {
	return period === 'forever' ? Infinity : period.count * UNIT_DAYS[period.unit] * DAY_MS;
}

export function assertValidRetention(period: RetentionPeriod) {
	if (period === 'forever') return;

	if (!Number.isInteger(period.count) || period.count < 1 || period.count > MAX_RETENTION_COUNT) {
		throw new ConvexError(`Enter a whole number from 1 to ${MAX_RETENTION_COUNT}.`);
	}
}

export function cloudRetention(
	stored: RetentionPeriod | undefined,
	paid: boolean
): RetentionPeriod {
	if (paid) return stored ?? 'forever';

	return stored && retentionMs(stored) < retentionMs(FREE_CLOUD_RETENTION)
		? stored
		: FREE_CLOUD_RETENTION;
}
