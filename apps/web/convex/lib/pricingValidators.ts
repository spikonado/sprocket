import { v, type Infer } from 'convex/values';

export const vPrice = v.object({
	productId: v.string(),
	name: v.union(v.string(), v.null()),
	amountMinor: v.number(),
	currency: v.string(),
	paymentFrequencyCount: v.number(),
	paymentFrequencyInterval: v.string()
});

export type Price = Infer<typeof vPrice>;

export const vCreditExpiry = v.object({
	count: v.number(),
	unit: v.union(v.literal('day'), v.literal('month'), v.literal('year'))
});

export type CreditExpiry = Infer<typeof vCreditExpiry>;

export const vCheckoutPurchase = v.union(
	v.object({ kind: v.literal('subscription') }),
	v.object({ kind: v.literal('topUp'), creditCents: v.number() })
);

export type CheckoutPurchase = Infer<typeof vCheckoutPurchase>;

export const vPublicPricingPlan = v.object({
	id: v.string(),
	label: v.string(),
	monthlyUsageDollars: v.number(),
	description: v.union(v.string(), v.null()),
	features: v.array(v.string()),
	storageBytes: v.union(v.number(), v.null()),
	displayOrder: v.number(),
	highlighted: v.boolean(),
	prices: v.object({
		monthly: v.union(vPrice, v.null()),
		annual: v.union(vPrice, v.null())
	})
});

export type PublicPricingPlan = Infer<typeof vPublicPricingPlan>;

export const vPublicPricingCatalog = v.object({
	plans: v.array(vPublicPricingPlan),
	topUpsAvailable: v.boolean()
});

export type PublicPricingCatalog = Infer<typeof vPublicPricingCatalog>;
