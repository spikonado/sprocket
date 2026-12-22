import { useEffect, useRef, useState } from 'react';
import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { useConvexAuth, useQuery_experimental as useConvexQueryResult } from 'convex/react';
import { api } from '@convex/_generated/api';
import { installsSoftware, integrationCatalog } from '../../../../../../integrations/catalog';
import type { LocalApi } from '$lib/types/sprocket';
import {
	installPackageUpdate,
	restartPackageUpdate,
	updateLabel,
	watchPackageUpdate,
	type UpdateState
} from '$lib/updates';
import { captureDesktopUpdate } from '$lib/analytics';
import ConfirmDialog from './confirm-dialog';
import { caughtMessage, useIntegrationBundles, useProviderCliUpdates } from './use-connectors';

export type IntegrationUpdatesApi = Pick<
	LocalApi,
	'fetchIntegrationBundles' | 'updateIntegration' | 'fetchProviderCliUpdates' | 'updateProviderCli'
>;

type FailedRequest = { error: string; status: UpdateState['status'] | null };

type TrackedUpdate = { state: UpdateState; restartWhenReady: boolean };

/** An integration's or provider CLI's update, which installs without restarting Sprocket. */
type SoftwareUpdate = {
	label: string;
	installing: boolean;
	error: string | null;
	start: (localApi: IntegrationUpdatesApi, userId: string) => Promise<void>;
};

function withState(state: UpdateState | null) {
	return (current: TrackedUpdate | null): TrackedUpdate | null =>
		state && {
			state,
			restartWhenReady: current?.restartWhenReady === true && state.status !== 'error'
		};
}

function withRestartWhenReady(restartWhenReady: boolean) {
	return (current: TrackedUpdate | null) => current && { ...current, restartWhenReady };
}

export default function AppUpdate({
	userId,
	localApi
}: {
	userId: string | null;
	localApi: IntegrationUpdatesApi | null;
}) {
	const auth = useConvexAuth();

	const preferences = useConvexQueryResult({
		query: api.uiPreferences.getMine,
		args: auth.isAuthenticated ? {} : 'skip'
	});

	const [tracked, setTracked] = useState<TrackedUpdate | null>(null);
	const [confirmRestart, setConfirmRestart] = useState(false);
	const [failedRequest, setFailedRequest] = useState<FailedRequest | null>(null);
	const [busy, setBusy] = useState(false);
	const revisionRef = useRef(0);
	const reportedUpdateRef = useRef<string | null>(null);
	const { bundles, loadError, replace } = useIntegrationBundles(userId, localApi);
	const { clis, loadError: cliLoadError, replace: replaceCli } = useProviderCliUpdates(
		userId,
		localApi
	);
	const updateState = tracked?.state ?? null;
	const sprocketLabel = updateState ? updateLabel(updateState) : null;

	// A restart during a sign-in would make startup uninstall that integration, and one during
	// a CLI install would stop its installer.
	const softwareInstalling =
		(bundles?.some((bundle) => bundle.state === 'installing' || bundle.state === 'signingIn') ??
			false) ||
		(clis?.some((cli) => cli.installing) ?? false);

	const outdated: SoftwareUpdate[] = [
		...(bundles ?? [])
			.filter(
				(bundle) =>
					integrationCatalog.some((entry) => entry.id === bundle.id && installsSoftware(entry)) &&
					// A failed update stays available; a failed Install belongs to its integration.
					(bundle.updateAvailable || bundle.state === 'installing')
			)
			.map((bundle) => ({
				label: `${bundle.name} integration`,
				installing: bundle.state === 'installing',
				error: bundle.state === 'failed' ? bundle.error : null,
				start: async (api: IntegrationUpdatesApi, forUserId: string) =>
					replace(await api.updateIntegration(forUserId, bundle.id))
			})),
		...(clis ?? [])
			.filter((cli) => cli.updateAvailable || cli.installing)
			.map((cli) => ({
				label: cli.name,
				installing: cli.installing,
				error: cli.installing ? null : cli.error,
				start: async (api: IntegrationUpdatesApi, forUserId: string) =>
					replaceCli(await api.updateProviderCli(forUserId, cli.id))
			}))
	];

	const pending = outdated.filter((software) => !software.installing);
	const softwareError = outdated.find((software) => software.error)?.error ?? null;

	const sprocketWorking =
		updateState?.status === 'downloading' || updateState?.status === 'installing';

	const bundlesLoading = Boolean(localApi && userId && bundles === null);
	const working = busy || sprocketWorking || softwareInstalling || bundlesLoading;
	const restartReady = updateState?.status === 'installed' || updateState?.status === 'downloaded';
	const restartAwaitsSoftware = restartReady && pending.some((software) => !software.error);
	const restartNow = restartReady && !restartAwaitsSoftware;

	const requestError =
		failedRequest && failedRequest.status === (updateState?.status ?? null)
			? failedRequest.error
			: null;

	const continuesAgents =
		preferences.status === 'success' && preferences.data?.automaticAgentContinuation !== false;

	const softwareLabel = outdated.length
		? softwareError
			? 'Retry update'
			: 'Update available'
		: null;

	const label =
		busy && restartNow
			? 'Restarting Sprocket...'
			: softwareInstalling && !sprocketWorking
				? 'Installing update…'
				: restartAwaitsSoftware
					? softwareLabel
					: (sprocketLabel ?? softwareLabel);

	const title = [
		sprocketLabel && updateState?.version ? `Sprocket ${updateState.version}` : null,
		...outdated.map((software) => software.label)
	]
		.filter(Boolean)
		.join(', ');

	useEffect(() => {
		const watch = new AbortController();
		const updates = window.sprocketDesktopBridge?.updates;

		const onState = (next: UpdateState) => {
			revisionRef.current += 1;
			setTracked(withState(next));
		};

		if (updates) {
			const unsubscribe = updates.onState(onState);
			const startedRevision = revisionRef.current;

			void updates.getState().then(
				(next) => {
					if (!watch.signal.aborted && revisionRef.current === startedRevision) {
						setTracked(withState(next));
					}
				},
				() => undefined
			);

			return () => {
				watch.abort();
				unsubscribe();
			};
		}

		void (async () => {
			while (!watch.signal.aborted) {
				await watchPackageUpdate({ signal: watch.signal, onEvent: onState }).catch(() => undefined);

				if (!watch.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1_000));
			}
		})();

		return () => watch.abort();
	}, []);

	useEffect(() => {
		if (
			!updateState ||
			(updateState.status !== 'available' &&
				updateState.status !== 'downloaded' &&
				updateState.status !== 'installed' &&
				updateState.status !== 'error')
		) {
			reportedUpdateRef.current = null;

			return;
		}

		const key = `${updateState.method}:${updateState.status}:${updateState.version ?? ''}`;

		if (reportedUpdateRef.current === key) return;
		reportedUpdateRef.current = key;

		captureDesktopUpdate(updateState.status, {
			method: updateState.method,
			targetVersion: updateState.version,
			error: updateState.error
		});
	}, [updateState]);

	async function updateSprocket(startedRevision: number) {
		if (!updateState || !sprocketLabel) return;
		reportedUpdateRef.current = null;

		const updates = window.sprocketDesktopBridge?.updates;

		if (updateState.method === 'desktop' && updates) {
			const next = await (updateState.status === 'downloaded'
				? updates.install()
				: updates.download());

			if (revisionRef.current === startedRevision) setTracked(withState(next));
		} else if (updateState.method === 'package') {
			if (updateState.status === 'installed' && updateState.version) {
				await restartPackageUpdate(updateState.version);
			} else {
				const next = await installPackageUpdate();

				if (revisionRef.current === startedRevision) setTracked(withState(next));
			}
		}
	}

	async function update(confirmed = false) {
		if (!label || working) return;

		if (restartNow && !confirmed && !continuesAgents) {
			setConfirmRestart(true);

			return;
		}

		setConfirmRestart(false);
		setTracked(withRestartWhenReady(!restartNow && continuesAgents));

		const startedRevision = ++revisionRef.current;
		setBusy(true);
		setFailedRequest(null);

		try {
			const [sprocketResult, ...softwareResults] = await Promise.allSettled([
				restartAwaitsSoftware ? undefined : updateSprocket(startedRevision),
				...(!restartNow && userId && localApi
					? pending.map((software) => software.start(localApi, userId))
					: [])
			]);

			if (sprocketResult.status === 'rejected' && updateState) {
				const message = caughtMessage.parse(sprocketResult.reason) || String(sprocketResult.reason);
				const key = `${updateState.method}:error:${updateState.version ?? ''}`;

				if (reportedUpdateRef.current !== key) {
					reportedUpdateRef.current = key;
					captureDesktopUpdate('error', {
						method: updateState.method,
						targetVersion: updateState.version,
						error: message
					});
				}
			}

			const failure = [sprocketResult, ...softwareResults].find(
				(result) => result.status === 'rejected'
			);

			if (failure) throw failure.reason;
		} catch (error) {
			setTracked(withRestartWhenReady(false));
			setFailedRequest({
				error: caughtMessage.parse(error) || String(error),
				status: updateState?.status ?? null
			});
		} finally {
			setBusy(false);
		}
	}

	useEffect(() => {
		if (!restartNow || working || !continuesAgents || !tracked?.restartWhenReady) return;
		void update();
	});

	if (!label) return null;

	const error = requestError || updateState?.error || softwareError || loadError || cliLoadError;

	return (
		<div className="mb-1" aria-live="polite">
			<button
				type="button"
				className="text-foreground hover:bg-hover-fill flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] tracking-[-0.02em] transition disabled:cursor-default disabled:opacity-70"
				disabled={working}
				data-ph-capture-attribute-action={restartNow ? 'restart_to_update' : 'install_update'}
				onClick={() => void update()}
				title={title || undefined}
				aria-busy={working}
			>
				{working ? (
					<LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden="true" />
				) : restartNow ? (
					<RefreshCw className="size-4 shrink-0" aria-hidden="true" />
				) : (
					<Download className="size-4 shrink-0" aria-hidden="true" />
				)}
				<span>{label}</span>
			</button>
			{confirmRestart && (
				<ConfirmDialog
					title="Restart Sprocket?"
					description="Restarting interrupts active agents. They resume afterward only when automatic continuation is on in Settings."
					confirmLabel="Restart Sprocket"
					onCancel={() => setConfirmRestart(false)}
					onConfirm={() => void update(true)}
				/>
			)}
			{error && (
				<p className="text-destructive px-2 pb-2 text-xs break-words" role="alert">
					{error}
				</p>
			)}
		</div>
	);
}
