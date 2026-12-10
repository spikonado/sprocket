import { useState, type ReactNode } from 'react';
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
	primaryButtonClass,
	secondaryButtonClass,
	useConnectorAction,
	useOnConnected
} from './connector-parts';
import GitHubConnector, { GitHubMark, type GitHubApi } from './github-connector';
import { McpLogo, McpToolList, type McpApi } from './mcp-connectors';
import VercelConnector, { VercelMark, type VercelApi } from './vercel-connector';
import { useMcpOAuth } from './mcp-oauth';
import { DeviceSignInPanel, useDeviceSignIn } from './device-sign-in';

export type IntegrationSoftwareApi = Pick<
	LocalApi,
	| 'fetchIntegrationBundles'
	| 'installIntegration'
	| 'uninstallIntegration'
	| 'fetchConnectorSignIn'
	| 'startConnectorSignIn'
	| 'cancelConnectorSignIn'
	| 'fetchGitHubStatus'
	| 'fetchVercelStatus'
>;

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

export function integrationLogo(entry: IntegrationPackage) {
	return hasBundledLogo(entry.id) ? bundledLogos[entry.id]() : <McpLogo iconUrl={entry.iconUrl} />;
}

export function IntegrationInstallAction({
	userId,
	localApi,
	entry,
	bundle,
	onChange,
	onRemoved,
	onComplete
}: {
	userId: string;
	localApi: IntegrationSoftwareApi | null;
	entry: IntegrationPackage;
	bundle: IntegrationBundleStatus | undefined;
	onChange: (bundle: IntegrationBundleStatus) => void;
	onRemoved?: () => void;
	onComplete?: () => void;
}) {
	const setEnabled = useMutation(api.integrations.setEnabled);
	const removeRemote = useAction(api.mcpServers.remove);
	const remoteMcp = hasRemoteMcp(entry);
	const servers = useQuery(api.mcpServers.listMine, remoteMcp ? {} : 'skip');
	const remote = servers?.find((server) => server.integrationId === builtInId(entry));
	const { pending, error, act } = useConnectorAction<'install' | 'uninstall'>(entry.name);
	const installing = bundle?.state === 'installing';
	const installed = bundle?.state === 'installed' || Boolean(remote);
	const busy = pending !== null || installing;

	const deviceSignIn = useDeviceSignIn(
		localApi,
		userId,
		entry.id === 'github'
			? { connector: 'github', host: 'github.com' }
			: entry.id === 'vercel'
				? { connector: 'vercel' }
				: null
	);

	async function installSoftware() {
		if (!localApi) return;
		await setEnabled({ id: builtInId(entry), enabled: true });
		let next = await localApi.installIntegration(userId, entry.id);
		onChange(next);

		while (next.state === 'installing') {
			await new Promise((resolve) => setTimeout(resolve, 1_000));
			const bundles = await localApi.fetchIntegrationBundles(userId);
			const current = bundles.find((bundle) => bundle.id === entry.id);

			if (!current) throw new Error(`Couldn’t check ${entry.name} installation.`);
			next = current;
			onChange(next);
		}

		if (next.state !== 'installed')
			throw new Error(next.error ?? `Couldn’t install ${entry.name}.`);
	}

	const catalog = remoteMcpIntegration(builtInId(entry));

	const oauth = useMcpOAuth(catalog ? { catalog } : null, {
		install: installSoftware,
		uninstall: async () => {
			if (localApi) onChange(await localApi.uninstallIntegration(userId, entry.id));
		},
		disabled: !localApi || !bundle || pending !== null || (remoteMcp && servers === undefined)
	});

	return (
		<div className="flex max-w-64 min-w-0 flex-col items-end gap-1.5">
			{catalog && (!installed || oauth.installing) ? (
				oauth.button
			) : (
				<button
					type="button"
					className={installed ? secondaryButtonClass : primaryButtonClass}
					disabled={!localApi || !bundle || busy || (remoteMcp && servers === undefined)}
					onClick={() => {
						if (!localApi) return;
						void act(installed ? 'uninstall' : 'install', async () => {
							if (installed) {
								onChange(await localApi.uninstallIntegration(userId, entry.id));

								if (remote) await removeRemote({ integrationId: remote.integrationId });
								onRemoved?.();
							} else {
								try {
									deviceSignIn.prepare();
									await installSoftware();

									if (entry.id === 'github') {
										const status = await localApi.fetchGitHubStatus(userId);

										if (!status.hosts.some((host) => host.enabled && host.login && !host.problem)) {
											await deviceSignIn.start();
										}
									} else if (entry.id === 'vercel') {
										const status = await localApi.fetchVercelStatus(userId);

										if (status.account.state !== 'signedIn') await deviceSignIn.start();
									}
								} catch (caught) {
									onChange(await localApi.uninstallIntegration(userId, entry.id));
									throw caught;
								} finally {
									deviceSignIn.release();
								}
							}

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
			{deviceSignIn.running && (
				<DeviceSignInPanel
					status={deviceSignIn.status}
					onCancel={() => void deviceSignIn.cancel()}
					showLink={false}
				/>
			)}
			{(error ?? bundle?.error) && (
				<p role="alert" className="text-destructive max-w-64 text-right text-[12px]">
					{error ?? bundle?.error}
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

	const AccountPanel =
		entry.id === 'github' ? GitHubConnector : entry.id === 'vercel' ? VercelConnector : null;

	const software = installsSoftware(entry);
	const installed = bundle?.state === 'installed';
	const ready = !entry.installer || installed;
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
				onConnected={onConnected}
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
