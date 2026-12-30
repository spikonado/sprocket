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
		features: [' Profile storage ', 'Web search where your provider supports it'],
		storageBytes: null,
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
		storageBytes: null,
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
	expect(free.features).toEqual([
		'Use your own AI subscription or API key.',
		'Web search where your provider supports it',
		'Threads are backed up in the cloud for up to 3 months',
		'Profile storage'
	]);
	expect(go).toMatchObject({
		prices: { monthly: '$5', annual: '$50' },
		annualPerMonth: '$4.17',
		annualDiscountPercent: 17
	});
	expect(go.features).toContain('$2.50 of AI usage each month');

	const missingFree = { topUpsAvailable: false, plans: [goPlan] };
	expect(planLineup(missingFree)).toBeNull();
	expect(buildPlanCards(missingFree)[1].prices).toEqual({ monthly: null, annual: null });
});

test('parseCreditCents accepts whole cents from the minimum up', () => {
	expect(['5', ' 19.99 ', '8.1', '1000'].map(parseCreditCents)).toEqual([500, 1_999, 810, 100_000]);

	for (const amount of ['', '4.99', '10.001', '-10', '1e3', '1,000', '$10', '999999999']) {
		expect(parseCreditCents(amount)).toBeNull();
	}
});
