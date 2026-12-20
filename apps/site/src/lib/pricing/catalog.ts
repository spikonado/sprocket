import type { BillingInterval, DodoPrice, PublicPricingCatalog } from './convex-types';

export type PlanCard = {
	id: string;
	name: string;
	description: string;
	features: string[];
	isFree: boolean;
	prices: Record<BillingInterval, string | null>;
	annualPerMonth: string | null;
	annualDiscountPercent: number;
};

export type CreditPackCard = {
	productId: string;
	price: string;
	usage: string;
	expiresAfter: string;
};

export type Purchase = { tier: string; interval: BillingInterval } | { pack: string };

function usd(dollars: number): string {
	return formatPrice({ amountMinor: Math.round(dollars * 100), currency: 'USD' });
}

function duration({ count, unit }: { count: number; unit: string }) {
	return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

function storageSize(bytes: number): string {
	const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
	let unit = 0;
	let size = bytes;

	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit += 1;
	}

	return `${Number(size.toFixed(1))} ${units[unit]}`;
}

export const pricingFaqs = [
	{
		question: 'Can I use Free without an API key?',
		answer:
			'Yes. Connect a supported subscription such as ChatGPT, Claude or Grok, or buy a credit pack. Free does not include a monthly AI allowance.'
	},
	{
		question: 'What happens when I use up my Go allowance?',
		answer:
			'Sprocket uses any unexpired credits you have next. You can buy more credits, switch to your own provider or wait for your monthly allowance to renew. There are no separate daily or weekly caps on your Sprocket allowance.'
	},
	{
		question: 'Can I use my own provider on Go?',
		answer:
			"Yes. On either plan, requests you send through your own subscription or API key count toward that provider's limits and charges. They don't use your Sprocket allowance or credit packs."
	},
	{
		question: 'What are my payment options?',
		answer:
			'Credit and debit cards, UPI, Apple Pay, Google Pay, Cash App Pay, Klarna, RuPay, Satispay, Kakao Pay, Naver Pay, and Pix. Checkout shows the options available in your country and currency.'
	}
];

export function isBillingInterval(value: unknown): value is BillingInterval {
	return value === 'monthly' || value === 'annual';
}

export function readPurchase(params: URLSearchParams): Purchase | null {
	const pack = params.get('pack');
	const tier = params.get('tier');
	const interval = params.get('interval');

	if (pack) return { pack };

	return tier && isBillingInterval(interval) ? { tier, interval } : null;
}

// Dodo amounts are in ISO 4217 minor units, which Intl's currency fraction digits match.
export function formatPrice({ amountMinor, currency }: DodoPrice): string {
	const digits =
		new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
			.maximumFractionDigits ?? 2;

	const amount = amountMinor / 10 ** digits;

	return new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency,
		minimumFractionDigits: Number.isInteger(amount) ? 0 : digits,
		maximumFractionDigits: digits
	}).format(amount);
}

function annualDiscountPercent(monthly: DodoPrice | null, annual: DodoPrice | null): number {
	if (!monthly || !annual || monthly.currency !== annual.currency || monthly.amountMinor <= 0)
		return 0;
	const yearOfMonthly = monthly.amountMinor * 12;

	return Math.max(0, Math.round(((yearOfMonthly - annual.amountMinor) / yearOfMonthly) * 100));
}

export function planLineup(catalog: PublicPricingCatalog | null) {
	const go = catalog?.plans.find((plan) => plan.id === 'go');
	const free = catalog?.plans.find((plan) => plan.id === 'free');

	// An incomplete catalog may describe a different lineup. Never enable checkout from defaults.
	return free && go ? { free, go } : null;
}

export function buildPlanCards(catalog: PublicPricingCatalog | null): PlanCard[] {
	const lineup = planLineup(catalog);

	return (['free', 'go'] as const).map((id) => {
		const isFree = id === 'free';
		const plan = lineup?.[id];
		const { monthly, annual } = plan?.prices ?? { monthly: null, annual: null };
		const usage = plan?.monthlyUsageDollars;

		const features = new Set<string>();

		if (usage) features.add(`${usd(usage)} of AI usage each month`);
		else features.add(isFree ? 'Optional one-time AI credit packs' : 'Monthly AI allowance');

		if (plan) {
			const { storageBytes } = plan;
			features.add(
				storageBytes === null
					? 'Unlimited attachment storage'
					: `${storageSize(storageBytes)} of attachment storage`
			);
		}

		features.add(
			isFree
				? 'Web search where your provider supports it'
				: 'Built-in web search and page scraping'
		);

		for (const feature of plan?.features ?? []) {
			const label = feature.trim().replaceAll(/\bfile storage\b/gi, 'attachment storage');

			if (label) features.add(label);
		}

		return {
			id,
			name: isFree ? 'Free' : 'Go',
			description: isFree
				? 'Use your own AI subscription or API key.'
				: 'Start building without a separate AI subscription.',
			isFree,
			features: [...features],
			prices: {
				monthly: isFree ? usd(0) : monthly && formatPrice(monthly),
				annual: isFree ? usd(0) : annual && formatPrice(annual)
			},
			annualPerMonth: isFree
				? usd(0)
				: annual &&
					formatPrice({
						amountMinor: Math.round(annual.amountMinor / 12),
						currency: annual.currency
					}),
			annualDiscountPercent: annualDiscountPercent(monthly, annual)
		};
	});
}

export function buildCreditPackCards(catalog: PublicPricingCatalog): CreditPackCard[] {
	return catalog.creditPacks.flatMap(({ productId, usageDollars, expiresAfter, price }) =>
		price
			? [
					{
						productId,
						price: formatPrice(price),
						usage: usd(usageDollars),
						expiresAfter: duration(expiresAfter)
					}
				]
			: []
	);
}
