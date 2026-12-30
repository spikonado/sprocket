import type { APIRoute } from 'astro';
import { fetchPricingCatalog } from '@/lib/pricing/billing';
import {
	buildCreditPackCards,
	buildPlanCards,
	CREDIT_PACKS_INTRO,
	PRICING_DESCRIPTION,
	PRICING_INTRO,
	PRICING_TITLE,
	planLineup,
	pricingFaqs,
	type PlanCard
} from '@/lib/pricing/catalog';
import { markdownDocument, SITE_URL } from '@/lib/seo';

export const prerender = false;

function planPrice({ isFree, prices, annualPerMonth, annualDiscountPercent }: PlanCard): string {
	if (isFree) return 'Free.';

	const monthly = prices.monthly ? `${prices.monthly} per month` : 'Monthly billing unavailable';

	if (!prices.annual) return `${monthly}.`;

	const savings = annualDiscountPercent > 0 ? `, saving ${annualDiscountPercent}%` : '';

	return `${monthly}, or ${prices.annual} per year (${annualPerMonth} per month${savings}).`;
}

// The HTML page falls back to placeholder prices when the catalog is down. Agents get an error
// instead, so they never quote a price that isn't real.
export const GET: APIRoute = async () => {
	const catalog = await fetchPricingCatalog().catch(() => null);

	if (!catalog || !planLineup(catalog)) {
		return new Response('Pricing is temporarily unavailable.', {
			status: 503,
			headers: { 'Retry-After': '60' }
		});
	}

	const plans = buildPlanCards(catalog).map((plan) =>
		[
			`## ${plan.name}`,
			plan.description,
			planPrice(plan),
			plan.features.map((feature) => `- ${feature}`).join('\n')
		].join('\n\n')
	);

	const packs = buildCreditPackCards(catalog).map(
		({ price, usage, expiresAfter }) =>
			`- ${price}: ${usage} of AI usage. Expires ${expiresAfter} after purchase.`
	);

	const faqs = pricingFaqs.map(({ question, answer }) => `### ${question}\n\n${answer}`);

	const body = [
		'# Pricing',
		PRICING_INTRO,
		...plans,
		...(packs.length > 0 ? ['## Credit packs', CREDIT_PACKS_INTRO, packs.join('\n')] : []),
		'## Frequently asked questions',
		...faqs
	].join('\n\n');

	return new Response(
		markdownDocument({
			title: PRICING_TITLE,
			description: PRICING_DESCRIPTION,
			url: `${SITE_URL}/pricing`,
			body
		}),
		{ headers: { 'Content-Type': 'text/markdown; charset=utf-8' } }
	);
};
