import { isTopUpAmount } from '@convex/lib/topUps';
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

export type Purchase = { tier: string; interval: BillingInterval } | { creditCents: number };

export const PRICING_TITLE = 'Sprocket Pricing: Free Plan, Go Plan and Credits';

export const PRICING_DESCRIPTION =
	'Sprocket is free and open source. Use your own ChatGPT or Claude subscription or API key on Free, get a monthly AI allowance with Go, or add credits.';

export const PRICING_INTRO =
	'Ask Sprocket to build anything on any plan. Paid plans include a monthly AI allowance and some extra features.';

export const CREDITS_INTRO =
	'Use credits on Free or after you use up your Go allowance. Credits never refill automatically and expire one year after payment.';

function usd(dollars: number): string {
	return usdCents(Math.round(dollars * 100));
}

export function usdCents(cents: number): string {
	return formatPrice({ amountMinor: cents, currency: 'USD' });
}

function attachmentStorage(bytes: number | null): string {
	if (bytes === null) return 'Unlimited attachment storage';

	const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
	let unit = 0;
	let size = bytes;

	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit += 1;
	}

	return `${Number(size.toFixed(1))} ${units[unit]} of attachment storage`;
}

export const pricingFaqs = [
	{
		question: 'Can I use Free without an API key?',
		answer:
			'Yes. Connect a supported subscription such as ChatGPT, Claude or Grok, or add credits. Free does not include a monthly AI allowance.'
	},
	{
		question: 'What happens when I use up my Go allowance?',
		answer:
			'Sprocket uses any unexpired credits you have next. You can add more credits, switch to your own provider or wait for your monthly allowance to renew. There are no separate daily or weekly caps on your Sprocket allowance.'
	},
	{
		question: 'Can I use my own provider on Go?',
		answer:
			"Yes. On either plan, requests you send through your own subscription or API key count toward that provider's limits and charges. They don't use your Sprocket allowance or credits."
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

export function parseCreditCents(dollars: string): number | null {
	const amount = dollars.trim();
	const cents = /^\d+(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : NaN;

	return isTopUpAmount(cents) ? cents : null;
}

export function readPurchase(params: URLSearchParams): Purchase | null {
	const creditCents = parseCreditCents(params.get('credits') ?? '');
	const tier = params.get('tier');
	const interval = params.get('interval');

	if (creditCents !== null) return { creditCents };

	return tier && isBillingInterval(interval) ? { tier, interval } : null;
}

export function purchaseParams(purchase: Purchase): Record<string, string> {
	return 'creditCents' in purchase ? { credits: String(purchase.creditCents / 100) } : purchase;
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

		const features = [
			usage
				? `${usd(usage)} of AI usage each month`
				: isFree
					? 'Optional AI credits'
					: 'Monthly AI allowance',
			...(plan ? [attachmentStorage(plan.storageBytes)] : []),
			isFree
				? 'Web search where your provider supports it'
				: 'Built-in web search and page scraping',
			isFree
				? 'Threads are backed up in the cloud for up to 3 months'
				: 'Threads are backed up for as long as you want',
			...(plan?.features.map((feature) => feature.trim()).filter(Boolean) ?? [])
		];

		return {
			id,
			name: isFree ? 'Free and open source' : 'Go',
			description: isFree
				? 'Use your own AI subscription or API key.'
				: 'Start building without a separate AI subscription.',
			isFree,
			features: [...new Set(features)],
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
