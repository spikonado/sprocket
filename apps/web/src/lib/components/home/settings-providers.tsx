import { useEffect, useRef, useState, type ReactNode } from 'react';
import { GripVertical, Plus } from 'lucide-react';
import { DragDropProvider } from '@dnd-kit/react';
import { useSortable } from '@dnd-kit/react/sortable';
import { move } from '@dnd-kit/helpers';
import { RestrictToElement } from '@dnd-kit/dom/modifiers';
import {
	useConvexAuth,
	useMutation,
	useQuery_experimental as useConvexQueryResult
} from 'convex/react';
import { api } from '@convex/_generated/api';
import type { ProviderOrderEntry } from '@convex/lib/providerOrder';
import type { CompletionProvider } from '@convex/lib/validators';
import type { CatalogModel } from '@convex/lib/uiModelCatalog';
import { completionProviderLabels, type ConnectableProvider } from '$lib/chat/providers';
import { SwitchTrack } from '$lib/components/home/preference-toggle';
import ProviderLogo from '$lib/components/provider-logo';
import AddProviderDialog, { type AddProviderView } from './add-provider-dialog';

const highlightMs = 2_000;

type ProviderView =
	| { dialog: AddProviderView; highlighted: null }
	| { dialog: null; highlighted: ConnectableProvider | null };

type FormActions = {
	onConnected: () => void;
	onProviderConnected: (provider: ConnectableProvider) => void;
	onProviderRemoved: (provider: ConnectableProvider) => void;
	onSignOutWarning: (warning: string | null) => void;
};

function ProviderRow({
	entry,
	index,
	disabled,
	lastEnabled,
	highlighted,
	onToggle,
	onManage
}: {
	entry: ProviderOrderEntry;
	index: number;
	disabled: boolean;
	lastEnabled: boolean;
	highlighted: boolean;
	onToggle: () => void;
	onManage: ((trigger: HTMLButtonElement) => void) | null;
}) {
	const { ref, handleRef, isDragging } = useSortable({ id: entry.provider, index, disabled });
	const label = completionProviderLabels[entry.provider];

	const name = (
		<>
			<ProviderLogo provider={entry.provider} className="size-5" />
			<span className="text-foreground min-w-0 flex-1 truncate">{label}</span>
		</>
	);

	return (
		<li
			ref={ref}
			className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors duration-700 ${
				isDragging
					? 'bg-hover-fill shadow-lg'
					: highlighted
						? 'bg-primary/15'
						: 'hover:bg-hover-fill'
			}`}
		>
			<button
				ref={handleRef}
				type="button"
				aria-label={`Reorder ${label}`}
				disabled={disabled}
				className="touch-target text-muted-foreground enabled:hover:text-foreground -ml-1 flex size-6 touch-none items-center justify-center rounded-md enabled:cursor-grab enabled:active:cursor-grabbing"
			>
				<GripVertical className="size-4" aria-hidden="true" />
			</button>
			{onManage ? (
				<button
					type="button"
					aria-label={`Manage ${label}`}
					className="focus-visible:ring-ring/60 -my-1 flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md py-1 text-left outline-none focus-visible:ring-2"
					onClick={(event) => onManage(event.currentTarget)}
				>
					{name}
				</button>
			) : (
				<div className="flex min-w-0 flex-1 items-center gap-3">{name}</div>
			)}
			<button
				type="button"
				role="switch"
				aria-checked={entry.enabled}
				aria-label={label}
				title={lastEnabled ? 'Keep at least one provider on.' : undefined}
				disabled={disabled || lastEnabled}
				className="focus-visible:ring-ring/60 rounded-full outline-none focus-visible:ring-2 enabled:cursor-pointer disabled:opacity-50"
				onClick={onToggle}
			>
				<SwitchTrack enabled={entry.enabled} />
			</button>
		</li>
	);
}

export default function SettingsProviders({
	models,
	renderProviderForm
}: {
	models: readonly CatalogModel[];
	/** Absent while signed out, when there's no account to save credentials to. */
	renderProviderForm?: (provider: ConnectableProvider, actions: FormActions) => ReactNode;
}) {
	const convexAuth = useConvexAuth();

	const orderQuery = useConvexQueryResult({
		query: api.uiPreferences.getMyProviderOrder,
		args: convexAuth.isAuthenticated ? {} : 'skip'
	});

	const setProviderOrder = useMutation(api.uiPreferences.setProviderOrder).withOptimisticUpdate(
		(localStore, { providerOrder }) => {
			localStore.setQuery(api.uiPreferences.getMyProviderOrder, {}, providerOrder);
		}
	);

	const enableProvider = useMutation(api.uiPreferences.enableProvider);
	const removeProvider = useMutation(api.uiPreferences.removeProvider);

	const [{ dialog, highlighted }, setView] = useState<ProviderView>({
		dialog: null,
		highlighted: null
	});

	const [signOutWarning, setSignOutWarning] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const listRef = useRef<HTMLOListElement>(null);
	const dialogTriggerRef = useRef<HTMLButtonElement>(null);
	const disabled = orderQuery.status !== 'success';
	const order = orderQuery.status === 'success' ? orderQuery.data : [];
	const enabledCount = order.filter((entry) => entry.enabled).length;

	useEffect(() => {
		if (!highlighted) return;

		const timeout = setTimeout(
			() =>
				setView((current) =>
					current.highlighted === highlighted ? { dialog: null, highlighted: null } : current
				),
			highlightMs
		);

		return () => clearTimeout(timeout);
	}, [highlighted]);

	function openDialog(trigger: HTMLButtonElement, next: AddProviderView) {
		dialogTriggerRef.current = trigger;
		setSignOutWarning(null);
		setView({ dialog: next, highlighted: null });
	}

	function providerForm(provider: ConnectableProvider) {
		function finish(next: ConnectableProvider | null) {
			setView((current) =>
				current.dialog === dialog ? { dialog: null, highlighted: next } : current
			);
		}

		function removeFromOrder() {
			setSaveError(null);
			void removeProvider({ provider }).catch(() => {
				setSaveError(
					`Couldn't remove ${completionProviderLabels[provider]} from your provider order. Try again.`
				);
			});
		}

		return (
			<>
				{renderProviderForm?.(provider, {
					onConnected: () => finish(provider),
					onProviderConnected: () => {
						setSaveError(null);
						void enableProvider({ provider }).catch(() => {
							setSaveError(`Couldn't enable ${completionProviderLabels[provider]}. Try again.`);
						});
						finish(provider);
					},
					onProviderRemoved: removeFromOrder,
					onSignOutWarning: setSignOutWarning
				})}
				{(provider === 'chatgpt' || provider === 'grok') &&
					order.some((entry) => entry.provider === provider) && (
						<button
							type="button"
							className="text-muted-foreground hover:text-foreground mt-4 cursor-pointer text-sm underline"
							onClick={() => {
								removeFromOrder();
								finish(null);
							}}
						>
							Remove from provider order without signing out
						</button>
					)}
			</>
		);
	}

	function manage(provider: CompletionProvider) {
		if (!renderProviderForm || provider === 'spikonado') return null;

		return (trigger: HTMLButtonElement) => openDialog(trigger, { search: '', provider });
	}

	async function save(next: ProviderOrderEntry[]) {
		setSaveError(null);

		try {
			await setProviderOrder({ providerOrder: next });
		} catch {
			setSaveError("Couldn't save your providers. Try again.");
		}
	}

	function toggle(provider: CompletionProvider) {
		void save(
			order.map((entry) =>
				entry.provider === provider ? { ...entry, enabled: !entry.enabled } : entry
			)
		);
	}

	return (
		<section className="flex h-full min-h-0 flex-col overflow-hidden">
			<header className="flex h-12 shrink-0 items-center px-6">
				<h1 className="text-foreground text-[1rem] tracking-[-0.03em]">Providers</h1>
			</header>

			<div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
				<div className="max-w-xl space-y-4">
					<h2 className="text-foreground px-3 text-sm">Your providers</h2>
					<p className="text-muted-foreground px-3 pb-3 text-sm leading-6">
						Agents try enabled providers in this order, starting with the thread's last successful
						provider when it still supports the selected model and service tier. Drag to reorder.
					</p>

					<DragDropProvider
						modifiers={[RestrictToElement.configure({ element: () => listRef.current })]}
						onDragEnd={(event) => {
							if (event.canceled) return;

							const providers = order.map((entry) => entry.provider);
							const moved = move(providers, event);

							if (moved.every((provider, index) => provider === providers[index])) return;

							void save(
								moved.flatMap((provider) => order.filter((entry) => entry.provider === provider))
							);
						}}
					>
						<ol ref={listRef} className="space-y-1" aria-label="Provider order">
							{order.map((entry, index) => (
								<ProviderRow
									key={entry.provider}
									entry={entry}
									index={index}
									disabled={disabled}
									lastEnabled={entry.enabled && enabledCount === 1}
									highlighted={highlighted === entry.provider}
									onToggle={() => toggle(entry.provider)}
									onManage={manage(entry.provider)}
								/>
							))}
						</ol>
					</DragDropProvider>
					{signOutWarning && !dialog && (
						<p role="alert" className="text-destructive px-3 text-sm">
							{signOutWarning}
						</p>
					)}
					{saveError && (
						<p role="alert" className="text-destructive px-3 text-sm">
							{saveError}
						</p>
					)}
					{orderQuery.status === 'error' && (
						<p role="alert" className="text-destructive px-3 text-sm">
							Couldn't load your preferences right now.
						</p>
					)}

					{renderProviderForm && (
						<button
							type="button"
							className="text-muted-foreground hover:bg-hover-fill hover:text-foreground focus-visible:ring-ring/60 flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm outline-none focus-visible:ring-2"
							onClick={(event) => openDialog(event.currentTarget, { search: '', provider: null })}
						>
							<Plus className="size-5" aria-hidden="true" />
							Add provider
						</button>
					)}
				</div>
			</div>

			{dialog && renderProviderForm && (
				<AddProviderDialog
					view={dialog}
					models={models}
					returnFocusRef={dialogTriggerRef}
					form={dialog.provider && providerForm(dialog.provider)}
					onViewChange={(dialog) => setView({ dialog, highlighted: null })}
					onDismiss={() => setView({ dialog: null, highlighted: null })}
				/>
			)}
		</section>
	);
}
