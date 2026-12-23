import { describe, expect, it } from 'vitest';
import { FREE_CLOUD_RETENTION } from '@convex/lib/threadRetention';
import { parseRetentionDraft } from './thread-retention';

describe('parseRetentionDraft', () => {
	it('accepts only whole counts in range', () => {
		for (const count of ['', '0', '1.5', '-2', '10001', 'abc']) {
			expect(parseRetentionDraft({ count, unit: 'day' }, 'forever')).toHaveProperty('error');
		}

		expect(parseRetentionDraft({ count: ' 10000 ', unit: 'year' }, 'forever')).toEqual({
			period: { count: 10_000, unit: 'year' }
		});
	});

	it('caps the cloud period at the Free plan limit across units', () => {
		expect(parseRetentionDraft({ count: '3', unit: 'month' }, FREE_CLOUD_RETENTION)).toEqual({
			period: { count: 3, unit: 'month' }
		});

		expect(parseRetentionDraft({ count: '90', unit: 'day' }, FREE_CLOUD_RETENTION)).toEqual({
			period: { count: 90, unit: 'day' }
		});

		for (const draft of [
			{ count: '91', unit: 'day' },
			{ count: '13', unit: 'week' },
			{ count: '1', unit: 'year' },
			{ count: '', unit: 'forever' }
		] as const) {
			expect(parseRetentionDraft(draft, FREE_CLOUD_RETENTION)).toHaveProperty('error');
		}
	});
});
