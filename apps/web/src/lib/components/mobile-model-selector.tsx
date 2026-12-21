import { Check } from 'lucide-react';
import { useId, useState, type RefObject } from 'react';
import {
	type CatalogModel,
	findCatalogModel,
	modelServiceTiers,
	reasoningEffortLabel,
	showsReasoningControl
} from '$lib/chat/model-catalog';
import ProviderLogo from './provider-logo';
import ProviderTabs, { HiddenModelsNotice, type ModelTab } from './provider-tabs';
import ServiceTierSelector from './service-tier-selector';
import MobileSelectorSheet from './ui/mobile-selector-sheet';
import { cn } from '$lib/utils';

export default function MobileModelSelector({
	models,
	tabs,
	hiddenModelCount,
	showUnlimited,
	modelId,
	reasoningEffort,
	serviceTier,
	onApply,
	onDismiss,
	onOpenProviderSettings,
	returnFocusRef
}: {
	models: readonly CatalogModel[];
	tabs: readonly ModelTab[];
	hiddenModelCount: number;
	showUnlimited: boolean;
	modelId: string;
	reasoningEffort: string;
	serviceTier: string;
	onApply: (model: CatalogModel, effort: string, tier: string) => void;
	onDismiss: () => void;
	onOpenProviderSettings?: () => void;
	returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
	const [draftId, setDraftId] = useState(modelId);
	const [draftEffort, setDraftEffort] = useState(reasoningEffort);
	const [draftServiceTier, setDraftServiceTier] = useState(serviceTier);
	const [activeTabId, setActiveTabId] = useState('featured');
	const panelId = useId();
	const model = findCatalogModel(models, draftId) ?? models[0];
	const activeTab = tabs.find((candidate) => candidate.id === activeTabId) ?? tabs[0];

	return (
		<MobileSelectorSheet
			title="Model settings"
			onDismiss={onDismiss}
			returnFocusRef={returnFocusRef}
			footer={
				<button
					type="button"
					className="bg-primary text-primary-foreground focus-visible:ring-ring h-12 w-full rounded-2xl text-base font-semibold outline-none focus-visible:ring-2 disabled:opacity-40"
					data-ph-capture-attribute-action="select_model"
					data-ph-capture-attribute-model={model?.id}
					data-ph-capture-attribute-reasoning_effort={draftEffort}
					disabled={!model}
					onClick={() => {
						if (model) onApply(model, draftEffort, draftServiceTier);
					}}
				>
					Done
				</button>
			}
		>
			<ProviderTabs
				tabs={tabs}
				activeTab={activeTab?.id ?? 'featured'}
				panelId={panelId}
				onChange={setActiveTabId}
				className="pb-2"
			/>
			<div
				role="tabpanel"
				id={panelId}
				aria-label={`${activeTab?.label ?? 'Featured'} models`}
				className="space-y-1 pb-4"
			>
				{activeTab?.models.map((candidate) => {
					const active = candidate.id === model?.id;

					return (
						<button
							key={candidate.id}
							type="button"
							aria-label={candidate.label}
							aria-pressed={active}
							className={cn(
								'focus-visible:ring-ring flex min-h-14 w-full items-center gap-3 rounded-2xl px-4 py-3 text-left outline-none focus-visible:ring-2',
								active ? 'bg-hover-fill' : 'hover:bg-hover-fill'
							)}
							onClick={() => {
								if (active) return;
								setDraftId(candidate.id);
								setDraftEffort(candidate.defaultReasoningEffort);

								if (!modelServiceTiers(candidate).includes(draftServiceTier)) {
									setDraftServiceTier('standard');
								}
							}}
						>
							<ProviderLogo provider={candidate.provider} className="size-4 shrink-0" />
							<span className="min-w-0 flex-1 text-[15px] leading-5">{candidate.label}</span>
							{showUnlimited && candidate.usagePolicy === 'unlimited' ? (
								<span className="bg-accent/15 text-accent-strong shrink-0 rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium">
									Unlimited
								</span>
							) : null}
							{active ? <Check className="text-accent-strong size-5 shrink-0" /> : null}
						</button>
					);
				})}
			</div>
			<HiddenModelsNotice
				count={hiddenModelCount}
				className="px-1 pb-4 text-sm"
				onOpenProviderSettings={onOpenProviderSettings}
			/>
			{model && showsReasoningControl(model) ? (
				<div
					role="group"
					aria-label={`Reasoning for ${model.label}`}
					className="border-t border-[var(--hairline)] px-1 py-4"
				>
					<div className="grid grid-cols-3 gap-2">
						{model.reasoningEfforts.map((effort) => (
							<button
								key={effort}
								type="button"
								aria-label={reasoningEffortLabel(effort)}
								aria-pressed={effort === draftEffort}
								className={cn(
									'focus-visible:ring-ring flex min-h-11 items-center justify-center rounded-xl border px-2 py-2 text-sm outline-none focus-visible:ring-2',
									effort === draftEffort
										? 'border-accent-strong bg-accent/15'
										: 'hover:bg-hover-fill border-[var(--hairline)]'
								)}
								onClick={() => setDraftEffort(effort)}
							>
								<span>{reasoningEffortLabel(effort)}</span>
							</button>
						))}
					</div>
				</div>
			) : null}
			{model && modelServiceTiers(model).length > 1 ? (
				<div className="border-t border-[var(--hairline)] px-1 py-4">
					<ServiceTierSelector
						mobile
						model={model}
						value={draftServiceTier}
						onChange={setDraftServiceTier}
					/>
				</div>
			) : null}
		</MobileSelectorSheet>
	);
}
