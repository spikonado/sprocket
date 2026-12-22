import { Ellipsis, Star } from 'lucide-react';
import { builtInProvider } from '@convex/lib/providerOrder';
import { PRICING_URL } from '@convex/lib/usageMeters';
import type { CompletionProvider } from '@convex/lib/validators';
import { findCatalogModel, type CatalogModel } from '$lib/chat/model-catalog';
import ProviderLogo, { providerLabel } from './provider-logo';
import { cn } from '$lib/utils';

export type ModelTab = {
	id: string;
	label: string;
	logoProvider?: string;
	models: CatalogModel[];
};

const LAB_TAB_COUNT = 3;

/** Sprocket is enabled but out of usage. `resumesIn` is null when no reset is coming. */
export type SprocketPause = { resumesIn: string | null };

export type HiddenModels = { paused: number; needProvider: number; resumesIn: string | null };

function servedByAny(model: CatalogModel, providers: readonly CompletionProvider[]) {
	return model.servedBy?.some((provider) => providers.includes(provider)) ?? false;
}

export function buildModelMenu(
	models: readonly CatalogModel[],
	{
		enabledProviders,
		sprocketPause,
		recentModelIds = [],
		featuredModelIds = []
	}: {
		enabledProviders: readonly CompletionProvider[];
		sprocketPause?: SprocketPause | null;
		recentModelIds?: readonly string[];
		featuredModelIds?: readonly string[];
	}
) {
	const pausedProviders = sprocketPause ? [builtInProvider] : [];

	const usableProviders = enabledProviders.filter(
		(provider) => !pausedProviders.includes(provider)
	);

	const runnable = models.filter((model) => !model.servedBy || servedByAny(model, usableProviders));

	const paused = models.filter(
		(model) => !runnable.includes(model) && servedByAny(model, pausedProviders)
	).length;

	const starred = new Map<string, CatalogModel>();

	for (const id of [...recentModelIds, ...featuredModelIds]) {
		const match = findCatalogModel(runnable, id);

		if (match && !starred.has(match.id)) starred.set(match.id, match);
	}

	const labCounts = new Map<string, number>();

	for (const model of runnable) {
		labCounts.set(model.provider, (labCounts.get(model.provider) ?? 0) + 1);
	}

	const labsByCount = [...labCounts]
		.sort(([labA, countA], [labB, countB]) => countB - countA || labA.localeCompare(labB))
		.map(([lab]) => lab);

	const labs = [
		...new Set([...[...starred.values()].map((model) => model.provider), ...labsByCount])
	].slice(0, LAB_TAB_COUNT);

	const tabs: ModelTab[] = [
		{ id: 'featured', label: 'Featured', models: [...starred.values()] },
		...labs.map((lab) => ({
			id: lab,
			label: providerLabel(lab),
			logoProvider: lab,
			models: runnable.filter((model) => model.provider === lab)
		})),
		{
			id: 'more',
			label: 'More',
			models: runnable.filter((model) => !labs.includes(model.provider))
		}
	];

	return {
		tabs: tabs.filter((tab) => tab.models.length > 0),
		hidden: {
			paused,
			needProvider: models.length - runnable.length - paused,
			resumesIn: sprocketPause?.resumesIn ?? null
		} satisfies HiddenModels,
		showUnlimited: usableProviders.includes(builtInProvider)
	};
}

const noticeActionClass =
	'text-foreground focus-visible:ring-ring/60 rounded font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2';

function modelCount(count: number, singularVerb: string, pluralVerb: string) {
	return count === 1 ? `1 more model ${singularVerb}` : `${count} more models ${pluralVerb}`;
}

export function HiddenModelsNotice({
	hidden,
	onOpenProviderSettings,
	className
}: {
	hidden: HiddenModels;
	onOpenProviderSettings?: () => void;
	className?: string;
}) {
	if (hidden.paused === 0 && hidden.needProvider === 0) return null;

	return (
		<div className={cn('text-muted-foreground space-y-1', className)}>
			{hidden.paused > 0 ? (
				<p>
					{hidden.resumesIn
						? `${modelCount(hidden.paused, 'resumes', 'resume')} when your Sprocket usage resets in ${hidden.resumesIn}`
						: modelCount(hidden.paused, 'needs', 'need') + ' Sprocket usage'}
					{' · '}
					<a
						href={PRICING_URL}
						target="_blank"
						rel="noreferrer"
						className={noticeActionClass}
						data-ph-capture-attribute-action="open_pricing_from_model_menu"
					>
						See plans
					</a>
				</p>
			) : null}
			{hidden.needProvider > 0 ? (
				<p>
					{modelCount(hidden.needProvider, 'needs', 'need')} another provider
					{onOpenProviderSettings ? (
						<>
							{' · '}
							<button
								type="button"
								className={noticeActionClass}
								data-ph-capture-attribute-action="open_provider_settings"
								onClick={onOpenProviderSettings}
							>
								Connect
							</button>
						</>
					) : null}
				</p>
			) : null}
		</div>
	);
}

export default function ProviderTabs({
	tabs,
	activeTab,
	panelId,
	onChange,
	className
}: {
	tabs: readonly ModelTab[];
	activeTab: string;
	panelId: string;
	onChange: (tab: string) => void;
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
