import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import blenderLogo from 'devicon/icons/blender/blender-original.svg';
import godotLogo from 'devicon/icons/godot/godot-original.svg';
import { useMutation } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	builtInId,
	hasLocalMcp,
	installsSoftware,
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

export type IntegrationSoftwareApi = Pick<
	LocalApi,
	'fetchIntegrationBundles' | 'installIntegration' | 'uninstallIntegration'
>;

export function integrationLogo(entry: IntegrationPackage) {
	switch (entry.id) {
		case 'blender':
			return <img src={blenderLogo} alt="" />;
		case 'godot':
			return <img src={godotLogo} alt="" />;
		case 'github':
			return <GitHubMark />;
		case 'vercel':
			return <VercelMark />;
		case 'kicad':
			return <img src={`${import.meta.env.BASE_URL}kicad.svg`} alt="" />;
		case 'solidcraft':
			return <img src={`${import.meta.env.BASE_URL}solidcraft.svg`} alt="" />;
		default:
			return <McpLogo iconUrl={entry.iconUrl} />;
	}
}

export function IntegrationSoftwareAction({
	userId,
	localApi,
	entry,
	bundle,
	onChange
}: {
	userId: string;
	localApi: IntegrationSoftwareApi | null;
	entry: IntegrationPackage;
	bundle: IntegrationBundleStatus | undefined;
	onChange: (bundle: IntegrationBundleStatus) => void;
}) {
	const setEnabled = useMutation(api.integrations.setEnabled);
	const { pending, error, act } = useConnectorAction<'install' | 'uninstall'>(entry.name);
	const installing = bundle?.state === 'installing';
	const installed = bundle?.state === 'installed';
	const busy = pending !== null || installing;

	return (
		<div className="flex min-w-0 flex-col items-end gap-1.5">
			<button
				type="button"
				className={installed ? secondaryButtonClass : primaryButtonClass}
				disabled={!localApi || !bundle || busy}
				onClick={() => {
					if (!localApi) return;
					void act(installed ? 'uninstall' : 'install', async () => {
						if (!installed) await setEnabled({ id: builtInId(entry), enabled: true });
						onChange(
							await (installed
								? localApi.uninstallIntegration(userId, entry.id)
								: localApi.installIntegration(userId, entry.id))
						);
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
	const AccountPanel =
		entry.id === 'github' ? GitHubConnector : entry.id === 'vercel' ? VercelConnector : null;

	const software = installsSoftware(entry);
	const installed = bundle?.state === 'installed';
	const ready = (!entry.installer && !entry.setupUrl) || installed;
	useOnConnected(!AccountPanel && ready, onConnected);

	const actions = (
		<>
			{enablement}
			{software && (
				<IntegrationSoftwareAction
					userId={userId}
					localApi={localApi}
					entry={entry}
					bundle={bundle}
					onChange={onChange}
				/>
			)}
		</>
	);

	if (AccountPanel && (!software || installed)) {
		return (
			<AccountPanel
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
			{entry.setupUrl && (
				<PanelSection title="Setup">
					<p>
						Install the official CLI on this computer and sign in with your cloud account. Sprocket
						uses the CLI's existing credentials and your account's permissions.
					</p>
					<a
						href={entry.setupUrl}
						target="_blank"
						rel="noreferrer"
						className="text-primary underline"
					>
						CLI installation instructions
					</a>
					<p>
						After installation, restart Sprocket if the CLI is not found. Ask an agent to help with
						sign-in and selecting the right account.
					</p>
				</PanelSection>
			)}
			{ready && hasLocalMcp(entry) && (
				<PanelSection title="Tools">
					<McpToolList userId={userId} localApi={localApi} integrationId={builtInId(entry)} />
				</PanelSection>
			)}
		</ConnectorPanel>
	);
}
