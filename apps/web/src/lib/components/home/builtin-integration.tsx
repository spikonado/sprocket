import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { useMutation } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	builtInId,
	hasRemoteMcp,
	installsSoftware,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import type { IntegrationBundleStatus, LocalApi } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	PanelSection,
	rowPrimaryButtonClass,
	rowSecondaryButtonClass,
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

function isInstalled(bundle: IntegrationBundleStatus | undefined) {
	return bundle?.state === 'ready' || bundle?.state === 'needsAuth';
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
	const installed = isInstalled(bundle);
	const busy = pending !== null || installing;
	const cliSuffix = hasRemoteMcp(entry) ? ' CLI' : '';

	return (
		<div className="flex min-w-0 flex-col items-end gap-1.5">
			<button
				type="button"
				className={installed ? rowSecondaryButtonClass : rowPrimaryButtonClass}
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
							? `Uninstall${cliSuffix}`
							: `Install${cliSuffix}`}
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
	useOnConnected(!AccountPanel && bundle?.state === 'ready', onConnected);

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

	if (AccountPanel && (!software || isInstalled(bundle))) {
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
			{bundle?.state === 'ready' &&
				entry.components.some((component) => component.type === 'mcp') && (
					<PanelSection title="Tools">
						<McpToolList userId={userId} localApi={localApi} integrationId={builtInId(entry)} />
					</PanelSection>
				)}
		</ConnectorPanel>
	);
}
