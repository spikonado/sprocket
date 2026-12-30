import { describe, expect, test } from 'bun:test';
import { buildPlanCards, formatPrice, parseCreditCents, planLineup } from './catalog';

function usdPrice(amountMinor: number) {
	return {
		name: null,
		productId: `pdt_${amountMinor}`,
		amountMinor,
		currency: 'USD',
		paymentFrequencyCount: 1,
		paymentFrequencyInterval: 'Month'
	};
}

describe('formatPrice', () => {
	test('uses each currency’s minor units', () => {
		expect(formatPrice({ amountMinor: 2000, currency: 'USD' })).toBe('$20');
		expect(formatPrice({ amountMinor: 1999, currency: 'USD' })).toBe('$19.99');
		expect(formatPrice({ amountMinor: 3000, currency: 'JPY' })).toBe('¥3,000');
		expect(formatPrice({ amountMinor: 12_345, currency: 'KWD' })).toMatch(/^KWD\s12\.345$/);
	});
});

test('compares Free and Go even when the catalog also contains older tiers', () => {
	const freePlan = {
		id: 'free',
		label: 'Free',
		monthlyUsageDollars: 0,
		description: null,
		features: [' 1 GB of file storage ', '1 GB of attachment storage', 'Profile storage'],
		storageBytes: 1024 ** 3,
		displayOrder: 0,
		highlighted: false,
		prices: { monthly: null, annual: null }
	};

	const goPlan = {
		id: 'go',
		label: 'Go',
		monthlyUsageDollars: 2.5,
		description: null,
		features: [],
		storageBytes: 1.5 * 1024 ** 4,
		displayOrder: 1,
		highlighted: true,
		prices: { monthly: usdPrice(500), annual: usdPrice(5000) }
	};

	const cards = buildPlanCards({
		topUpsAvailable: false,
		plans: [freePlan, goPlan, { ...goPlan, id: 'ultra', label: 'Ultra' }]
	});

	expect(cards.map((card) => card.id)).toEqual(['free', 'go']);
	const [free, go] = cards;
	expect(free.prices).toEqual({ monthly: '$0', annual: '$0' });
	expect(free.features.filter((label) => label.includes('storage'))).toEqual([
		'1 GB of attachment storage',
		'1 GB of file storage',
		'Profile storage'
	]);
	expect(go).toMatchObject({
		prices: { monthly: '$5', annual: '$50' },
		annualPerMonth: '$4.17',
		annualDiscountPercent: 17
	});
	expect(go.features).toContain('$2.50 of AI usage each month');
	expect(go.features).toContain('1.5 TB of attachment storage');

	const [zero, unlimited] = buildPlanCards({
		topUpsAvailable: false,
		plans: [
			{ ...freePlan, storageBytes: 0, features: [] },
			{ ...goPlan, storageBytes: null }
		]
	});

	expect(zero.features).toContain('0 bytes of attachment storage');
	expect(unlimited.features).toContain('Unlimited attachment storage');

	const missingFree = { topUpsAvailable: false, plans: [goPlan] };
	expect(planLineup(missingFree)).toBeNull();
	expect(buildPlanCards(missingFree)[1].prices).toEqual({ monthly: null, annual: null });
});

test('parseCreditCents accepts whole cents from the minimum up', () => {
	expect(['0.5', ' 19.99 ', '8.1', '1000'].map(parseCreditCents)).toEqual([
		50, 1_999, 810, 100_000
	]);

	for (const amount of ['', '0.49', '10.001', '-10', '1e3', '1,000', '$10', '999999999']) {
		expect(parseCreditCents(amount)).toBeNull();
	}
});
