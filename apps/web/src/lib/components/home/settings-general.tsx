import { useRef, useState } from 'react';
import { useMutation } from 'convex/react';
import { api } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { defaultThreadTitleModel } from '@convex/lib/uiPreferences';
import type { CompletionProvider } from '@convex/lib/validators';
import type { ModelCatalog } from '$lib/chat/model-catalog';
import ModelSelector from '$lib/components/model-selector';
import type { SprocketPause } from '$lib/components/provider-tabs';
import PreferenceToggle, { useMyPreferences } from '$lib/components/home/preference-toggle';

type ThreadTitleModel = NonNullable<Doc<'uiPreferences'>['threadTitleModel']>;

type ModelMenuProps = {
	enabledProviders: readonly CompletionProvider[];
	recentModelIds: readonly string[];
	onOpenProviderSettings: () => void;
	sprocketPause: SprocketPause | null;
	onModelMenuOpenChange: (open: boolean) => void;
};

function ThreadTitleModelSetting({
	modelCatalog,
	saved,
	disabled,
	modelMenu
}: {
	modelCatalog: ModelCatalog;
	saved: ThreadTitleModel;
	disabled: boolean;
	modelMenu: ModelMenuProps;
}) {
	const save = useMutation(api.uiPreferences.setThreadTitleModel);
	const [pending, setPending] = useState<ThreadTitleModel | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const latest = useRef<ThreadTitleModel | null>(null);
	const saveQueued = useRef(false);
	const current = pending ?? saved;

	// Picking a model can also reset its tier in the same tick, so both changes go out as one save.
	function change(changes: Partial<ThreadTitleModel>) {
		const next = { ...(latest.current ?? saved), ...changes };
		latest.current = next;
		setPending(next);
		setSaveError(null);

		if (saveQueued.current) return;
		saveQueued.current = true;
		queueMicrotask(() => {
			saveQueued.current = false;
			void persist(latest.current ?? next);
		});
	}

	async function persist(next: ThreadTitleModel) {
		try {
			await save({ threadTitleModel: next });
		} catch {
			if (latest.current === next) setSaveError("Couldn't save the title model. Try again.");
		} finally {
			if (latest.current === next) {
				latest.current = null;
				setPending(null);
			}
		}
	}

	return (
		<div>
			<div className="text-foreground flex items-center gap-3 rounded-xl px-3 py-1 text-sm">
				<span className="flex-1">Thread title model</span>
				<ModelSelector
					models={modelCatalog.models}
					featuredModelIds={modelCatalog.featuredModelIds}
					enabledProviders={modelMenu.enabledProviders}
					recentModelIds={modelMenu.recentModelIds}
					onOpenProviderSettings={modelMenu.onOpenProviderSettings}
					sprocketPause={modelMenu.sprocketPause}
					onOpenChange={modelMenu.onModelMenuOpenChange}
					modelId={current.model}
					reasoningEffort={current.reasoningEffort}
					serviceTier={current.serviceTier}
					disabled={disabled}
					onSelect={(model, reasoningEffort) => change({ model, reasoningEffort })}
					onServiceTierChange={(serviceTier) => change({ serviceTier })}
				/>
			</div>
			{saveError && (
				<p role="alert" className="text-destructive px-3 text-sm">
					{saveError}
				</p>
			)}
		</div>
	);
}

export default function SettingsGeneral({
	modelCatalog,
	...modelMenu
}: {
	modelCatalog: ModelCatalog | undefined;
} & ModelMenuProps) {
	const { preferences, disabled, loadState } = useMyPreferences();

	const setAutomaticThreadTitles = useMutation(api.uiPreferences.setAutomaticThreadTitles);

	const setAutomaticAgentContinuation = useMutation(
		api.uiPreferences.setAutomaticAgentContinuation
	);

	const setSettleMergedThreads = useMutation(api.uiPreferences.setSettleMergedThreads);

	const setRestrictSubagentsToParentModel = useMutation(
		api.uiPreferences.setRestrictSubagentsToParentModel
	);

	return (
		<section className="flex h-full min-h-0 flex-col overflow-hidden">
			<header className="flex h-12 shrink-0 items-center px-6">
				<h1 className="text-foreground text-[1rem] tracking-[-0.03em]">General</h1>
			</header>

			<div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
				<div className="max-w-xl space-y-4">
					<PreferenceToggle
						title="Automatically name threads"
						savedEnabled={preferences?.automaticThreadTitles ?? true}
						disabled={disabled}
						save={setAutomaticThreadTitles}
					/>
					{modelCatalog && (
						<ThreadTitleModelSetting
							modelCatalog={modelCatalog}
							saved={preferences?.threadTitleModel ?? defaultThreadTitleModel}
							disabled={disabled}
							modelMenu={modelMenu}
						/>
					)}
					<PreferenceToggle
						title="Continue agents automatically after restarts and crashes"
						savedEnabled={preferences?.automaticAgentContinuation ?? true}
						disabled={disabled}
						save={setAutomaticAgentContinuation}
					/>
					<PreferenceToggle
						title="Settle threads when their PRs merge"
						savedEnabled={preferences?.settleMergedThreads ?? false}
						disabled={disabled}
						save={setSettleMergedThreads}
					/>
					<PreferenceToggle
						title="Restrict subagents to the parent's model"
						savedEnabled={preferences?.restrictSubagentsToParentModel ?? false}
						disabled={disabled}
						save={setRestrictSubagentsToParentModel}
					/>
					{loadState}
				</div>
			</div>
		</section>
	);
}
