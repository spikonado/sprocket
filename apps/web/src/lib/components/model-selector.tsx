import { Check, ChevronDown, Zap } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
	type CatalogModel,
	matchesCatalogModel,
	reasoningEffortLabel,
	showsReasoningControl
} from '$lib/chat/model-catalog';
import MobileModelSelector from './mobile-model-selector';
import { useMobileSelector } from './ui/use-mobile-selector';
import ProviderLogo from './provider-logo';
import ProviderTabs, {
	buildModelTabs,
	fastModeDescription,
	type ModelTabId
} from './provider-tabs';
import { listenOpenMenuDismiss } from './ui/menu-dismiss';
import { cn } from '$lib/utils';

export default function ModelSelector({
	models,
	featuredModelIds,
	modelId,
	reasoningEffort,
	fastMode,
	disabled,
	onSelect,
	onFastModeChange
}: {
	models: readonly CatalogModel[];
	featuredModelIds?: readonly string[];
	modelId: string;
	reasoningEffort: string;
	fastMode: boolean;
	disabled: boolean;
	onSelect: (modelId: string, effort: string) => void;
	onFastModeChange?: (fastMode: boolean) => void;
}) {
	const [isOpen, setIsOpen] = useState(false);
	const mobile = useMobileSelector();
	const [activeTabId, setActiveTabId] = useState<ModelTabId>('featured');
	const [position, setPosition] = useState({ left: 0, bottom: 0, maxHeight: 0 });
	const panelId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const modelButtons = useRef(new Map<string, HTMLButtonElement>());
	const selectedModel = models.find((model) => matchesCatalogModel(model, modelId));
	const fastModeAvailable = Boolean(selectedModel?.supportsFastMode);
	const showReasoning = Boolean(selectedModel && showsReasoningControl(selectedModel));
	const tabs = buildModelTabs(models, featuredModelIds);
	const activeTab = tabs.find((candidate) => candidate.id === activeTabId) ?? tabs[0];
	const tabModels = activeTab?.models ?? [];

	const summary = [
		showReasoning ? reasoningEffortLabel(reasoningEffort) : null,
		fastModeAvailable && fastMode ? 'Fast' : null
	]
		.filter(Boolean)
		.join(' · ');

	function closeMenu() {
		setIsOpen(false);
		setActiveTabId('featured');
	}

	function selectModel(model: CatalogModel, effort = model.defaultReasoningEffort) {
		onSelect(model.id, effort);

		if (!model.supportsFastMode && fastMode) onFastModeChange?.(false);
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
			setPosition({
				left: Math.max(8, Math.min(trigger.left, window.innerWidth - menu.width - 8)),
				bottom: window.innerHeight - trigger.top + 12,
				maxHeight: Math.max(0, trigger.top - 20)
			});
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
					{summary ? <span className="hidden sm:inline"> · {summary}</span> : null}
				</span>
				<ChevronDown
					className={cn('text-muted-foreground size-3 shrink-0', isOpen && 'rotate-180')}
				/>
			</button>
			{isOpen && mobile ? (
				<MobileModelSelector
					models={models}
					featuredModelIds={featuredModelIds}
					modelId={modelId}
					reasoningEffort={reasoningEffort}
					fastMode={fastMode}
					onDismiss={closeMenu}
					returnFocusRef={triggerRef}
					onApply={(model, effort, fast) => {
						onSelect(model.id, effort);
						onFastModeChange?.(fast);
						closeMenu();
						triggerRef.current?.focus();
					}}
				/>
			) : isOpen ? (
				<div
					ref={menuRef}
					role="dialog"
					aria-label="Model"
					className="bg-popover/96 fixed z-50 flex w-[min(27rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-[18px] border border-[var(--hairline)] shadow-[var(--composer-shadow)] backdrop-blur-xl"
					style={{ left: position.left, bottom: position.bottom, maxHeight: position.maxHeight }}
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
							const active = matchesCatalogModel(model, modelId);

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
									{model.byokOnly ? (
										<span className="bg-hover-fill-strong text-muted-foreground shrink-0 rounded-full px-2 py-0.5 text-[10.5px] leading-4 font-medium">
											BYOK
										</span>
									) : null}
									{model.usagePolicy === 'unlimited' ? (
										<span className="bg-accent/15 text-accent-strong shrink-0 rounded-full px-2 py-0.5 text-[10.5px] leading-4 font-medium">
											Unlimited
										</span>
									) : null}
									{active ? <Check className="text-accent-strong size-3.5 shrink-0" /> : null}
								</button>
							);
						})}
					</div>
					{selectedModel && (showReasoning || fastModeAvailable) ? (
						<div className="bg-surface/60 shrink-0 space-y-2.5 border-t border-[var(--hairline)] px-3 py-2.5">
							{showReasoning ? (
								<div role="group" aria-label={`Reasoning for ${selectedModel.label}`}>
									<div className="text-muted-foreground mb-1.5 flex items-center justify-between gap-2 text-[11px]">
										<span className="truncate">Reasoning · {selectedModel.label}</span>
										<span className="shrink-0">
											Default: {reasoningEffortLabel(selectedModel.defaultReasoningEffort)}
										</span>
									</div>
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
															? 'bg-card text-foreground shadow-xs'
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
							{fastModeAvailable ? (
								<button
									type="button"
									role="switch"
									aria-label="Fast mode"
									className="focus-visible:ring-ring/60 text-foreground flex w-full items-center gap-2.5 rounded-lg p-0.5 text-left outline-none focus-visible:ring-2"
									aria-checked={fastMode}
									data-ph-capture-attribute-action="toggle_fast_mode"
									onClick={() => onFastModeChange?.(!fastMode)}
								>
									<Zap className="size-3.5 shrink-0 text-amber-400" />
									<span className="flex min-w-0 flex-1 flex-col gap-0.5">
										<span className="text-[13px] leading-tight font-medium">Fast mode</span>
										<span className="text-muted-foreground text-[11.5px] leading-tight">
											{fastModeDescription(selectedModel)}
										</span>
									</span>
									<span
										className={cn(
											'relative ml-auto inline-flex h-5 w-9 shrink-0 items-center rounded-full transition',
											fastMode ? 'bg-accent-strong' : 'bg-hover-fill-strong'
										)}
										aria-hidden="true"
									>
										<span
											className={cn(
												'bg-background inline-block size-3.5 rounded-full transition',
												fastMode ? 'translate-x-[18px]' : 'translate-x-[3px]'
											)}
										/>
									</span>
								</button>
							) : null}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
