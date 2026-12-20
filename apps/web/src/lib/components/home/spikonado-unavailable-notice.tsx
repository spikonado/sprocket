import { useQuery_experimental as useConvexQueryResult } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	builtInProvider,
	resolveProviderOrder,
	type ProviderOrderEntry
} from '@convex/lib/providerOrder';
import { PRICING_URL } from '@convex/lib/usageMeters';
import Button from '$lib/components/ui/button/button';
import { formatRemainingDuration } from '$lib/format';
import { useMinuteClock } from '$lib/use-minute-clock';
import ComposerNotice, { COMPOSER_ACTION_CLASS } from './composer-notice';

export function useSprocketUsage(
	providerOrder: readonly ProviderOrderEntry[] | undefined,
	enabled: boolean
) {
	const now = useMinuteClock();

	const spikonadoOnly =
		enabled &&
		resolveProviderOrder(providerOrder)
			.filter((entry) => entry.enabled)
			.every((entry) => entry.provider === builtInProvider);

	const usage = useConvexQueryResult({
		query: api.usage.getMyUsage,
		args: spikonadoOnly ? { now } : 'skip'
	});

	if (!spikonadoOnly || usage.status !== 'success') return null;

	if (!usage.data.exhausted) return { available: true } as const;

	const { meters, resetsAt } = usage.data;

	const message = !meters.some((meter) => meter.limit > 0)
		? "Your plan doesn't include Sprocket AI usage."
		: resetsAt === null
			? "You've used your plan's Sprocket AI usage."
			: `You've used your plan's Sprocket AI usage. It resets in ${formatRemainingDuration(resetsAt - now)}.`;

	return { available: false, message } as const;
}

export default function SpikonadoUnavailableNotice({
	message,
	onOpenProviderSettings
}: {
	message: string;
	onOpenProviderSettings: () => void;
}) {
	return (
		<ComposerNotice
			action={
				<>
					<Button
						variant="outline"
						className={COMPOSER_ACTION_CLASS}
						onclick={onOpenProviderSettings}
					>
						Connect a provider
					</Button>
					<Button variant="outline" className={COMPOSER_ACTION_CLASS} href={PRICING_URL} newTab>
						See plans
					</Button>
				</>
			}
		>
			{message}
		</ComposerNotice>
	);
}
