import type { ReactNode } from 'react';
import {
	builtInId,
	hasLocalMcp,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import type { IntegrationBundleStatus } from '$lib/types/sprocket';
import { ConnectorPanel, ConnectorRow, PanelSection, useOnConnected } from './connector-parts';
import { GitHubHosts, type GitHubApi } from './github-connector';
import { IntegrationLogo } from './integration-logo';
import {
	IntegrationSetupAction,
	setupTarget,
	useIntegrationSetup,
	type IntegrationSetupApi
} from './integration-setup';
import { McpToolList, type McpApi } from './mcp-connectors';

export type BuiltinIntegrationApi = IntegrationSetupApi & GitHubApi & McpApi;

type Props = {
	entry: IntegrationPackage;
	userId: string;
	localApi: BuiltinIntegrationApi | null;
	bundle: IntegrationBundleStatus | undefined;
	onChange: (bundle: IntegrationBundleStatus) => void;
	enablement?: ReactNode;
};

function useEntrySetup({ entry, userId, localApi, bundle, onChange }: Props) {
	return useIntegrationSetup({
		target: setupTarget(entry),
		userId,
		localApi,
		bundle,
		onBundle: onChange
	});
}

export function BuiltinIntegrationRow(props: Props & { onOpen: () => void }) {
	const setup = useEntrySetup(props);

	return (
		<ConnectorRow
			logo={<IntegrationLogo id={props.entry.id} />}
			name={props.entry.name}
			detail={props.entry.description}
			actions={<IntegrationSetupAction setup={setup} enablement={props.enablement} />}
			onOpen={props.onOpen}
		/>
	);
}

export function BuiltinIntegration(
	props: Props & { loadError: string | null; onConnected?: () => void }
) {
	const { entry, userId, localApi } = props;
	const setup = useEntrySetup(props);
	useOnConnected(setup.installed, props.onConnected);

	const toolsId = hasLocalMcp(entry)
		? builtInId(entry)
		: setup.server?.status === 'connected'
			? setup.server.integrationId
			: null;

	return (
		<ConnectorPanel
			logo={<IntegrationLogo id={entry.id} />}
			name={entry.name}
			description={entry.description}
			error={props.loadError}
			actions={<IntegrationSetupAction setup={setup} enablement={props.enablement} />}
		>
			{setup.installed && localApi && entry.id === 'github' && (
				<GitHubHosts userId={userId} localApi={localApi} />
			)}
			{setup.installed && localApi && toolsId && (
				<PanelSection title="Tools">
					<McpToolList
						userId={userId}
						localApi={localApi}
						integrationId={toolsId}
						remote={hasLocalMcp(entry) ? undefined : setup.server}
					/>
				</PanelSection>
			)}
		</ConnectorPanel>
	);
}
