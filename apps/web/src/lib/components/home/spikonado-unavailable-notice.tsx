import { useQuery_experimental as useConvexQueryResult } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	builtInProvider,
	resolveProviderOrder,
	type ProviderOrderEntry
} from '@convex/lib/providerOrder';
import { PRICING_URL } from '@convex/lib/tiers';
import Button from '$lib/components/ui/button/button';
import { formatRemainingDuration } from '$lib/format';
import { useMinuteClock } from '$lib/use-minute-clock';
import ComposerNotice, { COMPOSER_ACTION_CLASS } from './composer-notice';

export function useSpikonadoUnavailableMessage(
	providerOrder: readonly ProviderOrderEntry[] | undefined,
	enabled: boolean
): string | null {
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

	if (usage.status !== 'success' || !usage.data.exhausted) return null;

	const { meters, resetsAt } = usage.data;

	if (!meters.some((meter) => meter.limit > 0))
		return "Your plan doesn't include Sprocket AI usage.";

	return resetsAt === null
		? "You've used your plan's Sprocket AI usage."
		: `You've used your plan's Sprocket AI usage. It resets in ${formatRemainingDuration(resetsAt - now)}.`;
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
