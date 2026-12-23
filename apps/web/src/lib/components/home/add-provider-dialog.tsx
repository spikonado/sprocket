import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import type { CatalogModel } from '@convex/lib/uiModelCatalog';
import { completionProviderLabels, type ConnectableProvider } from '$lib/chat/providers';
import ProviderLogo from '$lib/components/provider-logo';
import MobileSelectorSheet from '$lib/components/ui/mobile-selector-sheet';

const providerGroups: readonly { name: string; providers: readonly ConnectableProvider[] }[] = [
	{ name: 'Subscriptions · sign in', providers: ['chatgpt', 'claude', 'grok', 'muse'] },
	{ name: 'Subscriptions · API key', providers: ['opencode-go'] },
	{ name: 'Gateways', providers: ['openrouter', 'vercel', 'opencode', 'neon'] },
	{ name: 'Lab APIs', providers: ['openai', 'anthropic', 'google', 'xai', 'morph'] },
	{ name: 'Cloud', providers: ['vertex', 'azure'] }
];

export type AddProviderView = { search: string; provider: ConnectableProvider | null };

function ProviderGroup({
	name,
	providers,
	models,
	onSelect
}: {
	name: string;
	providers: readonly ConnectableProvider[];
	models: readonly CatalogModel[];
	onSelect: (provider: ConnectableProvider) => void;
}) {
	const headingId = useId();

	return (
		<section aria-labelledby={headingId}>
			<h3 id={headingId} className="text-muted-foreground px-3 pb-1 text-[12px]">
				{name}
			</h3>
			<ul>
				{providers.map((provider) => {
					const modelCount = models.filter((model) => model.servedBy?.includes(provider)).length;

					return (
						<li key={provider}>
							<button
								type="button"
								className="hover:bg-hover-fill focus-visible:ring-ring flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-2"
								onClick={() => onSelect(provider)}
							>
								<span aria-hidden="true">
									<ProviderLogo provider={provider} className="size-5" />
								</span>
								<span className="text-foreground min-w-0 flex-1 truncate">
									{completionProviderLabels[provider]}
								</span>
								<span className="text-muted-foreground shrink-0 text-[12px]">
									{modelCount} {modelCount === 1 ? 'model' : 'models'}
								</span>
							</button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

export default function AddProviderDialog({
	view,
	models,
	returnFocusRef,
	form,
	onViewChange,
	onDismiss
}: {
	view: AddProviderView;
	models: readonly CatalogModel[];
	returnFocusRef: RefObject<HTMLButtonElement | null>;
	form: ReactNode;
	onViewChange: (view: AddProviderView) => void;
	onDismiss: () => void;
}) {
	const query = view.search.trim().toLocaleLowerCase();
	const searchRef = useRef<HTMLInputElement>(null);
	const backRef = useRef<HTMLButtonElement>(null);
	const showingForm = view.provider !== null;

	useEffect(() => {
		(showingForm ? backRef : searchRef).current?.focus();
	}, [showingForm]);

	const groups = providerGroups.flatMap((group) => {
		const providers = group.providers.filter((provider) =>
			completionProviderLabels[provider].toLocaleLowerCase().includes(query)
		);

		return providers.length > 0 ? [{ ...group, providers }] : [];
	});

	return (
		<MobileSelectorSheet
			title={view.provider ? completionProviderLabels[view.provider] : 'Add provider'}
			className="h-[85dvh] sm:inset-0 sm:m-auto sm:h-[min(40rem,calc(100dvh-4rem))] sm:w-[min(32rem,calc(100%-2rem))] sm:rounded-2xl"
			returnFocusRef={returnFocusRef}
			onDismiss={onDismiss}
		>
			{view.provider ? (
				<div className="space-y-4 pb-2">
					<button
						ref={backRef}
						type="button"
						className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1.5 px-1 text-[13px]"
						onClick={() => onViewChange({ ...view, provider: null })}
					>
						<ArrowLeft className="size-4" aria-hidden="true" />
						All providers
					</button>
					{form}
				</div>
			) : (
				<div className="space-y-4 pb-2">
					<label className="border-border bg-hover-fill focus-within:border-ring flex h-10 items-center gap-2 rounded-lg border px-3">
						<Search className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
						<input
							ref={searchRef}
							type="search"
							aria-label="Search providers"
							placeholder="Search providers"
							value={view.search}
							onChange={(event) => onViewChange({ ...view, search: event.currentTarget.value })}
							className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-sm outline-none"
						/>
					</label>
					{groups.length > 0 ? (
						groups.map((group) => (
							<ProviderGroup
								key={group.name}
								name={group.name}
								providers={group.providers}
								models={models}
								onSelect={(provider) => onViewChange({ ...view, provider })}
							/>
						))
					) : (
						<p className="text-muted-foreground px-3 text-sm">
							No providers match “{view.search}”.
						</p>
					)}
				</div>
			)}
		</MobileSelectorSheet>
	);
}
