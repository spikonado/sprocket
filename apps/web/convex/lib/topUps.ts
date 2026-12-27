import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/usageMeters';

export const MIN_TOP_UP_CENTS = 500;

export const TOP_UP_EXPIRY = { count: 1, unit: 'year' } as const;

const UNITS_PER_CENT = MODEL_USAGE_UNITS_PER_DOLLAR / 100;

export function isTopUpAmount(creditCents: number): boolean {
	return (
		Number.isInteger(creditCents) &&
		creditCents >= MIN_TOP_UP_CENTS &&
		Number.isSafeInteger(topUpUnits(creditCents))
	);
}

/** 6% + $0.40. */
export function topUpFeeCents(creditCents: number): number {
	return Math.round((creditCents * 6) / 100) + 40;
}

export function topUpUnits(creditCents: number): number {
	return creditCents * UNITS_PER_CENT;
}
