import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import awsLogo from 'devicon/icons/amazonwebservices/amazonwebservices-original.svg';
import azureLogo from 'devicon/icons/azure/azure-original.svg';
import blenderLogo from 'devicon/icons/blender/blender-original.svg';
import godotLogo from 'devicon/icons/godot/godot-original.svg';
import googleCloudLogo from 'devicon/icons/googlecloud/googlecloud-original.svg';
import { useAction, useMutation, useQuery } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	builtInId,
	hasBundledLogo,
	hasLocalMcp,
	hasRemoteMcp,
	installsSoftware,
	remoteMcpIntegration,
	type BundledLogoId,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import type { IntegrationBundleStatus, LocalApi } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	PanelSection,
	inputClass,
	primaryButtonClass,
	secondaryButtonClass,
	useConnectorAction,
	useOnConnected
} from './connector-parts';
import GitHubConnector, { GitHubMark, type GitHubApi } from './github-connector';
import { McpLogo, McpToolList, type McpApi } from './mcp-connectors';
import VercelConnector, { VercelMark, type VercelApi } from './vercel-connector';
import { useMcpOAuth } from './mcp-oauth';
import { DeviceCodePrompt } from './device-sign-in';
import { setupPending, useIntegrationSetup, type IntegrationSetupApi } from './integration-setup';
import { reserveSignInBrowser, type OpenSignIn } from './sign-in-browser';

export type IntegrationSoftwareApi = IntegrationSetupApi & Pick<LocalApi, 'uninstallIntegration'>;

const bundledLogos: Record<BundledLogoId, () => ReactNode> = {
	aws: () => <img src={awsLogo} alt="" />,
	azure: () => <img src={azureLogo} alt="" />,
	blender: () => <img src={blenderLogo} alt="" />,
	github: () => <GitHubMark />,
	godot: () => <img src={godotLogo} alt="" />,
	'google-cloud': () => <img src={googleCloudLogo} alt="" />,
	kicad: () => <img src={`${import.meta.env.BASE_URL}kicad.svg`} alt="" />,
	solidcraft: () => <img src={`${import.meta.env.BASE_URL}solidcraft.svg`} alt="" />,
	vercel: () => <VercelMark />
};

type NativeSetupOperation = {
	controller: AbortController;
	browser: ReturnType<typeof reserveSignInBrowser> | null;
};

export function integrationLogo(entry: IntegrationPackage) {
	return hasBundledLogo(entry.id) ? bundledLogos[entry.id]() : <McpLogo iconUrl={entry.iconUrl} />;
}

function SetupInput({
	prompt,
	submit
}: {
	prompt: string;
	submit: (value: string) => Promise<void>;
}) {
	const [value, setValue] = useState('');
	const { pending, error, act } = useConnectorAction<'submit'>('installation');

	return (
		<form
			className="space-y-2"
			onSubmit={(event) => {
				event.preventDefault();
				const input = value;
				setValue('');
				void act('submit', () => submit(input));
			}}
		>
			<label className="block space-y-1 text-[12px]">
				<span>{prompt}</span>
				<input
					className={inputClass}
					type="password"
					autoComplete="off"
					required
					value={value}
					onChange={(event) => setValue(event.currentTarget.value)}
					disabled={pending !== null}
				/>
			</label>
			<button
				type="submit"
				className={primaryButtonClass}
				disabled={pending !== null || !value.trim()}
			>
				Continue
			</button>
			{error && (
				<p role="alert" className="text-destructive text-[12px]">
					{error}
				</p>
			)}
		</form>
	);
}

export function IntegrationInstallAction({
	userId,
	localApi,
	entry,
	bundle,
	onChange,
	onRemoved,
	onComplete,
	onSetupChange
}: {
	userId: string;
	localApi: IntegrationSoftwareApi | null;
	entry: IntegrationPackage;
	bundle: IntegrationBundleStatus | undefined;
	onChange: (bundle: IntegrationBundleStatus) => void;
	onRemoved?: () => void;
	onComplete?: () => void;
	onSetupChange?: (pending: boolean) => void;
}) {
	const setEnabled = useMutation(api.integrations.setEnabled);
	const removeRemote = useAction(api.mcpServers.remove);
	const remoteMcp = hasRemoteMcp(entry);
	const servers = useQuery(api.mcpServers.listMine, remoteMcp ? {} : 'skip');
	const remote = servers?.find((server) => server.integrationId === builtInId(entry));
	const { pending, error, act } = useConnectorAction<'install' | 'uninstall'>(entry.name);
	const [cancelError, setCancelError] = useState<string | null>(null);
	const nativeOperation = useRef<NativeSetupOperation | null>(null);
	const setup = useIntegrationSetup(localApi, userId, entry.id, onChange);
	const installing = setupPending(setup.setup) || bundle?.state === 'installing';
	const installed = bundle?.state === 'installed' || Boolean(remote);
	const busy = pending !== null || installing;
	useEffect(() => () => nativeOperation.current?.controller.abort(), []);
	useEffect(() => {
		onSetupChange?.(setup.loading || installing || pending === 'install');
	}, [setup.loading, installing, pending, onSetupChange]);

	async function installSoftware(openSignIn: OpenSignIn, signal: AbortSignal) {
		await setEnabled({ id: builtInId(entry), enabled: true });
		signal.throwIfAborted();
		await setup.run(openSignIn, signal);
	}

	const catalog = remoteMcpIntegration(builtInId(entry));

	const oauth = useMcpOAuth(catalog ? { catalog } : null, {
		install: installSoftware,
		cancelSetup: setup.cancel,
		complete: setup.complete,
		onInstalled: async () => {
			await setup.refresh();
			onComplete?.();
		},
		disabled:
			setup.loading ||
			!localApi ||
			!bundle ||
			pending !== null ||
			(remoteMcp && servers === undefined)
	});

	const resumeSetup = useEffectEvent(() => {
		if (!setupPending(setup.setup)) return;

		if (catalog) void oauth.resume();
		else void installNative(true);
	});

	useEffect(() => {
		if (!setup.loading) resumeSetup();
	}, [setup.loading]);

	async function installNative(resuming = false) {
		if (nativeOperation.current) return;
		const active: NativeSetupOperation = { controller: new AbortController(), browser: null };
		nativeOperation.current = active;
		await act('install', async () => {
			try {
				if (entry.components.some((component) => component.type === 'cli')) {
					active.browser = reserveSignInBrowser(resuming, false);
				}

				await installSoftware(
					async (url) => active.browser?.openSignIn(url),
					active.controller.signal
				);
				active.controller.signal.throwIfAborted();
				active.browser?.close();
				onComplete?.();
			} catch (caught) {
				if (active.controller.signal.aborted) return;
				active.browser?.close();
				await setup.cancel();
				throw caught;
			} finally {
				if (nativeOperation.current === active) nativeOperation.current = null;
			}
		});
	}

	async function cancelNative() {
		nativeOperation.current?.controller.abort();
		nativeOperation.current?.browser?.close();

		try {
			await setup.cancel();
		} catch (caught) {
			setCancelError(caught instanceof Error ? caught.message : 'Couldn’t cancel installation.');
		}
	}

	const failure =
		cancelError ??
		error ??
		bundle?.error ??
		(!catalog && setup.setup?.state === 'failed' ? setup.setup.error : null);

	return (
		<div className="flex max-w-64 min-w-0 flex-col items-end gap-1.5">
			{catalog && (!installed || oauth.installing || installing) ? (
				oauth.button
			) : (
				<button
					type="button"
					className={installed ? secondaryButtonClass : primaryButtonClass}
					disabled={
						setup.loading || !localApi || !bundle || busy || (remoteMcp && servers === undefined)
					}
					onClick={() => {
						if (!localApi) return;

						if (!installed) {
							void installNative();

							return;
						}

						void act('uninstall', async () => {
							onChange(await localApi.uninstallIntegration(userId, entry.id));

							if (remote) await removeRemote({ integrationId: remote.integrationId });
							onRemoved?.();
							onComplete?.();
						});
					}}
				>
					{busy && (
						<LoaderCircle
							className="size-3.5 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					)}
					{installing || pending === 'install'
						? 'Installing…'
						: pending === 'uninstall'
							? 'Uninstalling…'
							: installed
								? 'Uninstall'
								: 'Install'}
				</button>
			)}
			{oauth.details}
			{setup.setup?.state === 'waiting' && setup.setup.url && (
				<DeviceCodePrompt url={setup.setup.url} code={setup.setup.code ?? null} showLink />
			)}
			{!catalog && setupPending(setup.setup) && (
				<button type="button" className={secondaryButtonClass} onClick={() => void cancelNative()}>
					Cancel
				</button>
			)}
			{setup.setup?.state === 'waiting' && setup.setup.inputPrompt && (
				<SetupInput
					key={`${setup.setup.id}:${setup.setup.inputPrompt}`}
					prompt={setup.setup.inputPrompt}
					submit={setup.submitInput}
				/>
			)}
			{failure && (
				<p role="alert" className="text-destructive max-w-64 text-right text-[12px]">
					{failure}
				</p>
			)}
		</div>
	);
}

export function BuiltinIntegration({
	entry,
	userId,
	localApi,
	bundle,
	loadError,
	onChange,
	enablement,
	onConnected
}: {
	entry: IntegrationPackage;
	userId: string;
	localApi: IntegrationSoftwareApi & GitHubApi & VercelApi & McpApi;
	bundle: IntegrationBundleStatus | undefined;
	loadError: string | null;
	onChange: (bundle: IntegrationBundleStatus) => void;
	enablement?: ReactNode;
	onConnected?: () => void;
}) {
	const [accountVersion, setAccountVersion] = useState(0);
	const [setupBusy, setSetupBusy] = useState(installsSoftware(entry));

	const AccountPanel =
		entry.id === 'github' ? GitHubConnector : entry.id === 'vercel' ? VercelConnector : null;

	const software = installsSoftware(entry);
	const installed = bundle?.state === 'installed';
	const ready = !setupBusy && (!entry.installer || installed);
	useOnConnected(!AccountPanel && ready, onConnected);

	const actions = (
		<>
			{enablement}
			{software && (
				<IntegrationInstallAction
					userId={userId}
					localApi={localApi}
					entry={entry}
					bundle={bundle}
					onChange={onChange}
					onComplete={() => setAccountVersion((version) => version + 1)}
					onSetupChange={setSetupBusy}
				/>
			)}
		</>
	);

	if (AccountPanel) {
		return (
			<AccountPanel
				key={accountVersion}
				userId={userId}
				localApi={localApi}
				actions={actions}
				onConnected={ready ? onConnected : undefined}
			/>
		);
	}

	return (
		<ConnectorPanel
			logo={integrationLogo(entry)}
			name={entry.name}
			description={entry.description}
			error={loadError}
			actions={actions}
		>
			{ready && hasLocalMcp(entry) && (
				<PanelSection title="Tools">
					<McpToolList userId={userId} localApi={localApi} integrationId={builtInId(entry)} />
				</PanelSection>
			)}
		</ConnectorPanel>
	);
}
