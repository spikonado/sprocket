import type { ReactNode } from 'react';
import { installsSoftware, type IntegrationPackage } from '../../../../../../integrations/catalog';
import type { IntegrationBundleStatus } from '$lib/types/sprocket';
import { useOnConnected } from './connector-parts';
import GitHubConnector, { GitHubMark, type GitHubApi } from './github-connector';
import { IntegrationSoftware, type IntegrationSoftwareApi } from './integration-bundle';
import { McpLogo } from './mcp-connectors';
import VercelConnector, { VercelMark, type VercelApi } from './vercel-connector';

export function integrationLogo(entry: IntegrationPackage) {
	switch (entry.id) {
		case 'github':
			return <GitHubMark />;
		case 'vercel':
			return <VercelMark />;
		case 'kicad':
			return <img src={`${import.meta.env.BASE_URL}kicad.svg`} alt="" />;
		default:
			return <McpLogo iconUrl={entry.iconUrl} />;
	}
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
	localApi: IntegrationSoftwareApi & GitHubApi & VercelApi;
	bundle: IntegrationBundleStatus | undefined;
	loadError: string | null;
	onChange: (bundle: IntegrationBundleStatus) => void;
	enablement?: ReactNode;
	onConnected?: () => void;
}) {
	useOnConnected(entry.id === 'kicad' && bundle?.state === 'ready', onConnected);

	return (
		<IntegrationSoftware
			userId={userId}
			localApi={localApi}
			id={entry.id}
			name={entry.name}
			description={entry.description}
			logo={integrationLogo(entry)}
			bundle={bundle}
			loadError={loadError}
			onChange={onChange}
			enablement={enablement}
			software={installsSoftware(entry)}
		>
			{entry.id === 'github'
				? (actions) => (
						<GitHubConnector
							userId={userId}
							localApi={localApi}
							actions={actions}
							onConnected={onConnected}
						/>
					)
				: entry.id === 'vercel'
					? (actions) => (
							<VercelConnector
								userId={userId}
								localApi={localApi}
								actions={actions}
								onConnected={onConnected}
							/>
						)
					: undefined}
		</IntegrationSoftware>
	);
}
