import { modelServiceTiers, serviceTierLabel, type CatalogModel } from '$lib/chat/model-catalog';
import { cn } from '$lib/utils';

export default function ServiceTierSelector({
	model,
	value,
	onChange,
	mobile = false
}: {
	model: CatalogModel;
	value: string;
	onChange: (tier: string) => void;
	mobile?: boolean;
}) {
	return (
		<div
			role="group"
			aria-label={`Service tier for ${model.label}`}
			className={
				mobile ? 'grid grid-cols-3 gap-2' : 'bg-hover-fill flex gap-0.5 rounded-[10px] p-0.5'
			}
		>
			{modelServiceTiers(model).map((tier) => (
				<button
					key={tier}
					type="button"
					aria-description={
						!model.serviceTiers.includes(tier)
							? 'Requires your own provider credentials'
							: undefined
					}
					aria-pressed={tier === value}
					data-ph-capture-attribute-action="select_service_tier"
					data-ph-capture-attribute-service_tier={tier}
					className={cn(
						'flex flex-col items-center justify-center gap-1 outline-none focus-visible:ring-2',
						mobile
							? 'focus-visible:ring-ring min-h-11 rounded-xl border px-2 py-2 text-sm'
							: 'focus-visible:ring-ring/60 flex-1 rounded-[8px] px-1.5 py-1.5 text-center text-xs font-medium transition',
						mobile
							? tier === value
								? 'border-accent-strong bg-accent/15'
								: 'hover:bg-hover-fill border-[var(--hairline)]'
							: tier === value
								? 'bg-surface dark:bg-panel-elevated text-foreground ring-hairline shadow-xs ring-1'
								: 'text-muted-foreground hover:text-foreground'
					)}
					onClick={() => onChange(tier)}
				>
					<span>{serviceTierLabel(tier)}</span>
					{!model.serviceTiers.includes(tier) ? (
						<span
							aria-hidden="true"
							className="bg-hover-fill-strong text-muted-foreground rounded-full px-2 py-0.5 text-[10.5px] leading-4 font-medium"
						>
							BYOK
						</span>
					) : null}
				</button>
			))}
		</div>
	);
}
