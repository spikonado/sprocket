import { Ellipsis, Star } from 'lucide-react';
import { findCatalogModel, type CatalogModel } from '$lib/chat/model-catalog';
import ProviderLogo, { providerLabel } from './provider-logo';
import { cn } from '$lib/utils';

export type ModelTabId = 'featured' | 'google' | 'anthropic' | 'openai' | 'more';

export type ModelTab = {
	id: ModelTabId;
	label: string;
	logoProvider?: string;
	models: CatalogModel[];
};

const PRIMARY_PROVIDERS = ['google', 'anthropic', 'openai'] as const;

const PRIMARY_PROVIDER_SET = new Set<string>(PRIMARY_PROVIDERS);

export function fastModeDescription(model: CatalogModel): string {
	return model.fastMultiplier && model.fastMultiplier > 1
		? `Faster speeds at ${model.fastMultiplier}x the cost`
		: 'Faster response speeds';
}

export function buildModelTabs(
	models: readonly CatalogModel[],
	featuredModelIds?: readonly string[]
): ModelTab[] {
	const seenFeatured = new Set<string>();
	const featured: CatalogModel[] = [];

	for (const id of featuredModelIds ?? []) {
		const match = findCatalogModel(models, id);

		if (match && !seenFeatured.has(match.id)) {
			seenFeatured.add(match.id);
			featured.push(match);
		}
	}

	const tabs: ModelTab[] = [
		{
			id: 'featured',
			label: 'Featured',
			models: featured.length > 0 ? featured : [...models]
		}
	];

	for (const id of PRIMARY_PROVIDERS) {
		const providerModels = models.filter((model) => model.provider === id);

		if (providerModels.length > 0) {
			tabs.push({ id, label: providerLabel(id), logoProvider: id, models: providerModels });
		}
	}

	const moreModels = models.filter((model) => !PRIMARY_PROVIDER_SET.has(model.provider));

	if (moreModels.length > 0) {
		tabs.push({ id: 'more', label: 'More', models: moreModels });
	}

	return tabs;
}

export default function ProviderTabs({
	tabs,
	activeTab,
	panelId,
	onChange,
	className
}: {
	tabs: readonly ModelTab[];
	activeTab: ModelTabId;
	panelId: string;
	onChange: (tab: ModelTabId) => void;
	className?: string;
}) {
	return (
		<div
			role="tablist"
			aria-label="Model categories"
			aria-orientation="horizontal"
			className={cn('flex items-center gap-1', className)}
			onKeyDown={(event) => {
				if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
				event.preventDefault();
				const index = tabs.findIndex((tab) => tab.id === activeTab);

				const targetIndex =
					(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;

				const target = tabs[targetIndex];

				if (!target) return;
				onChange(target.id);
				const tab = event.currentTarget.children[targetIndex];

				if (tab instanceof HTMLElement) tab.focus();
			}}
		>
			{tabs.map((tab) => (
				<button
					key={tab.id}
					type="button"
					role="tab"
					aria-label={tab.label}
					title={tab.label}
					aria-controls={panelId}
					aria-selected={tab.id === activeTab}
					tabIndex={tab.id === activeTab ? 0 : -1}
					className={cn(
						'focus-visible:ring-ring/60 inline-flex h-8 flex-1 items-center justify-center rounded-lg transition outline-none focus-visible:ring-2',
						tab.id === activeTab
							? 'bg-hover-fill-strong text-foreground'
							: 'text-muted-foreground hover:bg-hover-fill hover:text-foreground'
					)}
					onClick={() => onChange(tab.id)}
				>
					{tab.logoProvider ? (
						<ProviderLogo provider={tab.logoProvider} className="size-4 shrink-0" />
					) : tab.id === 'featured' ? (
						<Star className="size-4 shrink-0" aria-hidden="true" />
					) : (
						<Ellipsis className="size-4 shrink-0" aria-hidden="true" />
					)}
				</button>
			))}
		</div>
	);
}
