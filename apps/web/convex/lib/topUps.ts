import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/usageMeters';

// Dodo refuses subscription charges under $1, and 50¢ of credits is $1.01 with the fee.
export const MIN_TOP_UP_CENTS = 50;

export const TOP_UP_EXPIRY = { count: 1, unit: 'year' } as const;

/** A charge whose payment is still missing after this long needs someone to check it in Dodo. */
export const UNRESOLVED_CHARGE_MS = 10 * 60_000;

export const PENDING_TOP_UP_ERROR =
	'Your last top-up is still being processed. Wait for it to finish before adding more credits. If it stays unconfirmed, contact support.';

const UNITS_PER_CENT = MODEL_USAGE_UNITS_PER_DOLLAR / 100;

export function isTopUpAmount(creditCents: number): boolean {
	return (
		Number.isInteger(creditCents) &&
		creditCents >= MIN_TOP_UP_CENTS &&
		Number.isSafeInteger(topUpUnits(creditCents))
	);
}

// Dodo's worst case for a card subscription charge: 4%, plus 1.5% outside the US and 0.5% for
// subscriptions, taken on the total including tax, plus 40¢. PayPal would add another 3%.
const DODO_PERCENT = 0.06;
const HIGHEST_TAX_RATE = 0.27;

/** 40¢, plus up to 3¢ because Dodo rounds each of the three percentages up. */
const DODO_FIXED_CENTS = 43;

/** Grossed up so that what's left of the charge after Dodo's fee is never less than the credits. */
export function topUpFeeCents(creditCents: number): number {
	const chargeShareKept = 1 - DODO_PERCENT * (1 + HIGHEST_TAX_RATE);

	return Math.ceil((creditCents + DODO_FIXED_CENTS) / chargeShareKept) - creditCents;
}

export function topUpUnits(creditCents: number): number {
	return creditCents * UNITS_PER_CENT;
}
