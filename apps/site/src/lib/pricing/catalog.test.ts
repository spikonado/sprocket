import { describe, expect, test } from 'bun:test';
import { buildCreditPackCards, buildPlanCards, formatPrice, planLineup } from './catalog';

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
	const catalog = {
		plans: [
			{
				id: 'free',
				label: 'Free',
				monthlyUsageDollars: 0,
				description: null,
				features: [' 1 GB of file storage ', 'Profile storage'],
				storageBytes: 1024 ** 3,
				displayOrder: 0,
				highlighted: false,
				prices: { monthly: null, annual: null }
			},
			{
				id: 'go',
				label: 'Go',
				monthlyUsageDollars: 2.5,
				description: null,
				features: [],
				storageBytes: 1.5 * 1024 ** 4,
				displayOrder: 1,
				highlighted: true,
				prices: { monthly: usdPrice(500), annual: usdPrice(5000) }
			},
			{
				id: 'ultra',
				label: 'Ultra',
				monthlyUsageDollars: 300,
				description: null,
				features: ['Frontier models', 'Priority support'],
				storageBytes: null,
				displayOrder: 2,
				highlighted: false,
				prices: { monthly: null, annual: null }
			}
		],
		creditPacks: []
	};

	const cards = buildPlanCards(catalog);

	expect(cards.map((card) => card.id)).toEqual(['free', 'go']);
	const [free, go] = cards;
	expect(free.prices).toEqual({ monthly: '$0', annual: '$0' });
	expect(free.features.filter((label) => label.includes('storage'))).toEqual([
		'1 GB of attachment storage',
		'Profile storage'
	]);
	expect(go).toMatchObject({
		prices: { monthly: '$5', annual: '$50' },
		annualPerMonth: '$4.17',
		annualDiscountPercent: 17
	});
	expect(go.features).toContain('$2.50 of AI usage each month');
	expect(go.features).toContain('1.5 TB of attachment storage');

	const [limited, unlimited] = buildPlanCards({
		...catalog,
		plans: [
			{ ...catalog.plans[0], storageBytes: 0, features: [] },
			{ ...catalog.plans[1], storageBytes: null }
		]
	});

	expect(limited.features).toContain('0 bytes of attachment storage');
	expect(unlimited.features).toContain('Unlimited attachment storage');

	const missingFree = { ...catalog, plans: catalog.plans.slice(1) };
	expect(planLineup(missingFree)).toBeNull();
	expect(buildPlanCards(missingFree)[1].prices).toEqual({ monthly: null, annual: null });
});

test('buildCreditPackCards lists only packs with a synced price', () => {
	const price = (productId: string) => ({ productId, amountMinor: 999, currency: 'USD' });

	expect(
		buildCreditPackCards({
			plans: [],
			creditPacks: [
				{
					productId: 'pdt_new',
					usageDollars: 10,
					expiresAfter: { count: 30, unit: 'day' },
					price: null
				},
				{
					productId: 'pdt_10',
					usageDollars: 10,
					expiresAfter: { count: 30, unit: 'day' },
					price: price('pdt_10')
				},
				{
					productId: 'pdt_year',
					usageDollars: 50,
					expiresAfter: { count: 1, unit: 'year' },
					price: price('pdt_year')
				}
			]
		})
	).toEqual([
		{ productId: 'pdt_10', price: '$9.99', usage: '$10', expiresAfter: '30 days' },
		{ productId: 'pdt_year', price: '$9.99', usage: '$50', expiresAfter: '1 year' }
	]);
});
