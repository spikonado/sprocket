import {
	MAX_RETENTION_COUNT,
	retentionMs,
	type RetentionPeriod
} from '@convex/lib/threadRetention';

export type RetentionUnit = Exclude<RetentionPeriod, 'forever'>['unit'] | 'forever';

export type RetentionDraft = { count: string; unit: RetentionUnit };

export function retentionDraft(period: RetentionPeriod): RetentionDraft {
	return period === 'forever'
		? { count: '', unit: 'forever' }
		: { count: String(period.count), unit: period.unit };
}

export function formatRetention(period: RetentionPeriod): string {
	if (period === 'forever') return 'forever';

	return `${period.count} ${period.unit}${period.count === 1 ? '' : 's'}`;
}

export function parseRetentionDraft(
	draft: RetentionDraft,
	max: RetentionPeriod
): { period: RetentionPeriod } | { error: string } {
	let period: RetentionPeriod = 'forever';

	if (draft.unit !== 'forever') {
		const text = draft.count.trim();
		const count = /^\d+$/.test(text) ? Number(text) : 0;

		if (count < 1 || count > MAX_RETENTION_COUNT) {
			return {
				error: `Enter a whole number from 1 to ${MAX_RETENTION_COUNT.toLocaleString('en-US')}.`
			};
		}

		period = { count, unit: draft.unit };
	}

	if (retentionMs(period) > retentionMs(max)) {
		return { error: `Choose ${formatRetention(max)} or less.` };
	}

	return { period };
}
