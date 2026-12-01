import { Check, Zap } from 'lucide-react';
import { useId, useState, type RefObject } from 'react';
import {
	type CatalogModel,
	matchesCatalogModel,
	reasoningEffortLabel,
	showsReasoningControl
} from '$lib/chat/model-catalog';
import ProviderLogo from './provider-logo';
import ProviderTabs, {
	buildModelTabs,
	fastModeDescription,
	type ModelTabId
} from './provider-tabs';
import MobileSelectorSheet from './ui/mobile-selector-sheet';
import { cn } from '$lib/utils';

export default function MobileModelSelector({
	models,
	featuredModelIds,
	modelId,
	reasoningEffort,
	fastMode,
	onApply,
	onDismiss,
	returnFocusRef
}: {
	models: readonly CatalogModel[];
	featuredModelIds?: readonly string[];
	modelId: string;
	reasoningEffort: string;
	fastMode: boolean;
	onApply: (model: CatalogModel, effort: string, fast: boolean) => void;
	onDismiss: () => void;
	returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
	const [draftId, setDraftId] = useState(modelId);
	const [draftEffort, setDraftEffort] = useState(reasoningEffort);
	const [draftFast, setDraftFast] = useState(fastMode);
	const [activeTabId, setActiveTabId] = useState<ModelTabId>('featured');
	const panelId = useId();
	const model = models.find((candidate) => matchesCatalogModel(candidate, draftId)) ?? models[0];
	const fastAvailable = model?.supportsFastMode;
	const tabs = buildModelTabs(models, featuredModelIds);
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
						if (model) onApply(model, draftEffort, Boolean(fastAvailable && draftFast));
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

								if (!candidate.supportsFastMode) setDraftFast(false);
							}}
						>
							<ProviderLogo provider={candidate.provider} className="size-4 shrink-0" />
							<span className="min-w-0 flex-1 text-[15px] leading-5">{candidate.label}</span>
							{candidate.byokOnly ? (
								<span className="bg-hover-fill-strong text-muted-foreground shrink-0 rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium">
									BYOK
								</span>
							) : null}
							{candidate.usagePolicy === 'unlimited' ? (
								<span className="bg-accent/15 text-accent-strong shrink-0 rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium">
									Unlimited
								</span>
							) : null}
							{active ? <Check className="text-accent-strong size-5 shrink-0" /> : null}
						</button>
					);
				})}
			</div>
			{model && showsReasoningControl(model) ? (
				<div
					role="group"
					aria-label={`Reasoning for ${model.label}`}
					className="border-t border-[var(--hairline)] px-1 py-4"
				>
					<div className="mb-3 flex items-center justify-between gap-3">
						<h3 className="text-sm font-semibold">Reasoning · {model.label}</h3>
						<span className="text-muted-foreground text-xs">
							Default: {reasoningEffortLabel(model.defaultReasoningEffort)}
						</span>
					</div>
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
			{model && fastAvailable ? (
				<button
					type="button"
					role="switch"
					aria-checked={draftFast}
					aria-label="Fast mode"
					data-ph-capture-attribute-action="toggle_fast_mode"
					className="focus-visible:ring-ring flex min-h-14 w-full items-center gap-3 border-t border-[var(--hairline)] px-1 py-4 text-left outline-none focus-visible:ring-2"
					onClick={() => setDraftFast(!draftFast)}
				>
					<Zap className="size-5 shrink-0 text-amber-500" />
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-semibold">Fast mode</span>
						<span className="text-muted-foreground text-xs">{fastModeDescription(model)}</span>
					</span>
					<span
						className={cn(
							'inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5',
							draftFast ? 'bg-accent-strong' : 'bg-hover-fill-strong'
						)}
						aria-hidden="true"
					>
						<span
							className={cn(
								'bg-background size-5 rounded-full transition-transform',
								draftFast && 'translate-x-5'
							)}
						/>
					</span>
				</button>
			) : null}
		</MobileSelectorSheet>
	);
}
