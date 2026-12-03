import { modelServiceTiers, serviceTierLabel, type CatalogModel } from '$lib/chat/model-catalog';
import { cn } from '$lib/utils';

export default function ServiceTierSelector({
	model,
	value,
	onChange
}: {
	model: CatalogModel;
	value: string;
	onChange: (tier: string) => void;
}) {
	return (
		<div
			role="group"
			aria-label={`Service tier for ${model.label}`}
			className="flex flex-wrap gap-1"
		>
			{modelServiceTiers(model).map((tier) => (
				<button
					key={tier}
					type="button"
					aria-pressed={tier === value}
					data-ph-capture-attribute-action="select_service_tier"
					data-ph-capture-attribute-service_tier={tier}
					className={cn(
						'focus-visible:ring-ring/60 rounded-lg px-2 py-2 text-xs outline-none focus-visible:ring-2',
						tier === value
							? 'bg-hover-fill-strong text-foreground'
							: 'text-muted-foreground hover:bg-hover-fill'
					)}
					onClick={() => onChange(tier)}
				>
					{serviceTierLabel(tier)}
					{!model.serviceTiers.includes(tier) ? (
						<span className="ml-1 text-[10px]">BYOK</span>
					) : null}
				</button>
			))}
		</div>
	);
}
