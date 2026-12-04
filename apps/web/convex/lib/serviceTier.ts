export function requestedServiceTier(settings: {
	serviceTier?: string;
	fastMode?: boolean;
}): string {
	return settings.serviceTier ?? (settings.fastMode ? 'fast' : 'standard');
}

export function withLegacyServiceTier<T extends { serviceTier?: string; fastMode?: boolean }>(
	settings: T
): T & { serviceTier: string; fastMode: boolean } {
	const serviceTier = requestedServiceTier(settings);

	return { ...settings, serviceTier, fastMode: serviceTier === 'fast' };
}
