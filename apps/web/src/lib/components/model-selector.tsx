import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
	type CatalogModel,
	findCatalogModel,
	modelServiceTiers,
	reasoningEffortLabel,
	serviceTierLabel,
	showsReasoningControl
} from '$lib/chat/model-catalog';
import type { CompletionProvider } from '@convex/lib/validators';
import MobileModelSelector from './mobile-model-selector';
import { useMobileSelector } from './ui/use-mobile-selector';
import ProviderLogo from './provider-logo';
import ProviderTabs, {
	buildModelMenu,
	HiddenModelsNotice,
	type SprocketPause
} from './provider-tabs';
import ServiceTierSelector from './service-tier-selector';
import { listenOpenMenuDismiss } from './ui/menu-dismiss';
import { cn } from '$lib/utils';

export default function ModelSelector({
	models,
	featuredModelIds,
	recentModelIds,
	enabledProviders,
	sprocketPause,
	modelId,
	reasoningEffort,
	serviceTier,
	disabled,
	onSelect,
	onServiceTierChange,
	onOpenProviderSettings,
	onOpenChange
}: {
	models: readonly CatalogModel[];
	featuredModelIds?: readonly string[];
	recentModelIds?: readonly string[];
	enabledProviders: readonly CompletionProvider[];
	sprocketPause?: SprocketPause | null;
	modelId: string;
	reasoningEffort: string;
	serviceTier: string;
	disabled: boolean;
	onSelect: (modelId: string, effort: string) => void;
	onServiceTierChange?: (tier: string) => void;
	onOpenProviderSettings?: () => void;
	onOpenChange?: (open: boolean) => void;
}) {
	const [isOpen, setIsOpen] = useState(false);
	const mobile = useMobileSelector();
	const [activeTabId, setActiveTabId] = useState('featured');

	const [position, setPosition] = useState<{
		left: number;
		top?: number;
		bottom?: number;
		maxHeight: number;
	}>({ left: 0, bottom: 0, maxHeight: 0 });

	const panelId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const modelButtons = useRef(new Map<string, HTMLButtonElement>());
	const selectedModel = findCatalogModel(models, modelId);
	const showReasoning = Boolean(selectedModel && showsReasoningControl(selectedModel));

	const { tabs, hidden, showUnlimited } = buildModelMenu(models, {
		enabledProviders,
		sprocketPause,
		recentModelIds,
		featuredModelIds
	});

	const activeTab = tabs.find((candidate) => candidate.id === activeTabId) ?? tabs[0];
	const tabModels = activeTab?.models ?? [];

	const summary = [
		showReasoning ? reasoningEffortLabel(reasoningEffort) : null,
		serviceTier !== 'standard' ? serviceTierLabel(serviceTier) : null
	]
		.filter(Boolean)
		.join(' · ');

	function closeMenu() {
		setIsOpen(false);
		setActiveTabId('featured');
	}

	const openProviderSettings =
		onOpenProviderSettings &&
		(() => {
			closeMenu();
			onOpenProviderSettings();
		});

	function selectModel(model: CatalogModel, effort = model.defaultReasoningEffort) {
		onSelect(model.id, effort);

		if (!modelServiceTiers(model).includes(serviceTier)) onServiceTierChange?.('standard');
	}

	function focusModel(index: number) {
		const model = tabModels[(index + tabModels.length) % tabModels.length];

		if (model) modelButtons.current.get(model.id)?.focus();
	}

	useLayoutEffect(() => {
		if (!isOpen || mobile) return;

		function updatePosition() {
			const trigger = triggerRef.current?.getBoundingClientRect();
			const menu = menuRef.current?.getBoundingClientRect();

			if (!trigger || !menu) return;
			const left = Math.max(8, Math.min(trigger.left, window.innerWidth - menu.width - 8));
			const spaceAbove = trigger.top - 20;
			const spaceBelow = window.innerHeight - trigger.bottom - 20;

			setPosition(
				spaceAbove >= spaceBelow
					? {
							left,
							bottom: window.innerHeight - trigger.top + 12,
							maxHeight: Math.max(0, spaceAbove)
						}
					: { left, top: trigger.bottom + 12, maxHeight: Math.max(0, spaceBelow) }
			);
		}

		updatePosition();
		window.addEventListener('resize', updatePosition);
		window.addEventListener('scroll', updatePosition, true);

		return () => {
			window.removeEventListener('resize', updatePosition);
			window.removeEventListener('scroll', updatePosition, true);
		};
	}, [isOpen, mobile]);

	const selectedModelId = selectedModel?.id;

	useEffect(() => {
		if (!isOpen || mobile) return;
		(
			(selectedModelId ? modelButtons.current.get(selectedModelId) : undefined) ??
			modelButtons.current.values().next().value
		)?.focus();

		return listenOpenMenuDismiss({
			getRoot: () => rootRef.current,
			onOutside: closeMenu,
			onEscape: () => {
				closeMenu();
				triggerRef.current?.focus();
			}
		});
	}, [isOpen, mobile, selectedModelId]);

	useEffect(() => {
		if (disabled) closeMenu();
	}, [disabled]);

	useEffect(() => {
		if (!isOpen) return;
		onOpenChange?.(true);

		return () => onOpenChange?.(false);
	}, [isOpen, onOpenChange]);

	return (
		<div
			ref={rootRef}
			className={cn('relative min-w-0 flex-1 sm:flex-none', isOpen ? 'z-30' : 'z-20')}
		>
			<button
				ref={triggerRef}
				type="button"
				className="text-foreground focus-visible:ring-ring/60 inline-flex h-11 max-w-full items-center gap-2 rounded-lg px-2 text-[15px] outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 sm:h-9"
				aria-label="Select model"
				data-ph-capture-attribute-action="open_model_selector"
				title={[selectedModel?.label ?? modelId, summary].filter(Boolean).join(' · ')}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				disabled={disabled}
				onClick={() => (isOpen ? closeMenu() : setIsOpen(true))}
			>
				{selectedModel ? (
					<ProviderLogo provider={selectedModel.provider} className="size-4 shrink-0" />
				) : null}
				<span className="truncate">
					{selectedModel?.label ?? modelId}
					{showReasoning ? (
						<span className="hidden sm:inline"> · {reasoningEffortLabel(reasoningEffort)}</span>
					) : null}
				</span>
				{serviceTier !== 'standard' ? (
					<span className="text-muted-foreground shrink-0">· {serviceTierLabel(serviceTier)}</span>
				) : null}
				<ChevronDown
					className={cn('text-muted-foreground size-3 shrink-0', isOpen && 'rotate-180')}
				/>
			</button>
			{isOpen && mobile ? (
				<MobileModelSelector
					models={models}
					tabs={tabs}
					hidden={hidden}
					showUnlimited={showUnlimited}
					modelId={modelId}
					reasoningEffort={reasoningEffort}
					serviceTier={serviceTier}
					onDismiss={closeMenu}
					returnFocusRef={triggerRef}
					onOpenProviderSettings={openProviderSettings}
					onApply={(model, effort, tier) => {
						onSelect(model.id, effort);
						onServiceTierChange?.(tier);
						closeMenu();
						triggerRef.current?.focus();
					}}
				/>
			) : isOpen ? (
				<div
					ref={menuRef}
					role="dialog"
					aria-label="Model"
					className="bg-popover/96 fixed z-50 flex w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-[18px] border border-[var(--hairline)] shadow-[var(--composer-shadow)] backdrop-blur-xl"
					style={position}
				>
					<div className="shrink-0 border-b border-[var(--hairline)] px-2 pt-2 pb-1.5">
						<ProviderTabs
							tabs={tabs}
							activeTab={activeTab?.id ?? 'featured'}
							panelId={panelId}
							onChange={setActiveTabId}
						/>
					</div>
					<div
						role="tabpanel"
						id={panelId}
						aria-label={`${activeTab?.label ?? 'Featured'} models`}
						className="max-h-[15rem] min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5"
					>
						{tabModels.map((model, index) => {
							const active = selectedModel?.id === model.id;

							return (
								<button
									key={model.id}
									ref={(button) => {
										if (button) modelButtons.current.set(model.id, button);
										else modelButtons.current.delete(model.id);
									}}
									type="button"
									aria-label={model.label}
									data-ph-capture-attribute-action="select_model"
									data-ph-capture-attribute-model={model.id}
									aria-pressed={active}
									className={cn(
										'text-foreground focus-visible:ring-ring/60 hover:bg-hover-fill flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] outline-none focus-visible:ring-2',
										active && 'bg-hover-fill'
									)}
									onClick={() => selectModel(model)}
									onKeyDown={(event) => {
										if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
											event.preventDefault();
											focusModel(index + (event.key === 'ArrowDown' ? 1 : -1));
										}
									}}
								>
									<ProviderLogo provider={model.provider} className="size-4 shrink-0" />
									<span className={cn('min-w-0 flex-1 truncate', active && 'font-medium')}>
										{model.label}
									</span>
									{showUnlimited && model.usagePolicy === 'unlimited' ? (
										<span className="bg-accent/15 text-accent-strong shrink-0 rounded-full px-2 py-0.5 text-[10.5px] leading-4 font-medium">
											Unlimited
										</span>
									) : null}
									{active ? <Check className="text-accent-strong size-3.5 shrink-0" /> : null}
								</button>
							);
						})}
					</div>
					<HiddenModelsNotice
						hidden={hidden}
						className="shrink-0 border-t border-[var(--hairline)] px-3 py-2 text-xs"
						onOpenProviderSettings={openProviderSettings}
					/>
					{selectedModel && (showReasoning || modelServiceTiers(selectedModel).length > 1) ? (
						<div className="bg-surface/60 shrink-0 space-y-2.5 border-t border-[var(--hairline)] px-3 py-2.5">
							{showReasoning ? (
								<div role="group" aria-label={`Reasoning for ${selectedModel.label}`}>
									<div className="bg-hover-fill flex gap-0.5 rounded-[10px] p-0.5">
										{selectedModel.reasoningEfforts.map((effort) => {
											const active = effort === reasoningEffort;

											return (
												<button
													key={effort}
													type="button"
													aria-label={reasoningEffortLabel(effort)}
													aria-pressed={active}
													className={cn(
														'focus-visible:ring-ring/60 flex-1 rounded-[8px] px-1.5 py-1.5 text-center text-xs font-medium transition outline-none focus-visible:ring-2',
														active
															? 'bg-surface dark:bg-panel-elevated text-foreground ring-hairline shadow-xs ring-1'
															: 'text-muted-foreground hover:text-foreground'
													)}
													onClick={() => selectModel(selectedModel, effort)}
												>
													{reasoningEffortLabel(effort)}
												</button>
											);
										})}
									</div>
								</div>
							) : null}
							{modelServiceTiers(selectedModel).length > 1 ? (
								<ServiceTierSelector
									model={selectedModel}
									value={serviceTier}
									onChange={(tier) => onServiceTierChange?.(tier)}
								/>
							) : null}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
