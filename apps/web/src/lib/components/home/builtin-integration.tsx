import type { ReactNode } from 'react';
import awsLogo from 'devicon/icons/amazonwebservices/amazonwebservices-original.svg';
import azureLogo from 'devicon/icons/azure/azure-original.svg';
import blenderLogo from 'devicon/icons/blender/blender-original.svg';
import godotLogo from 'devicon/icons/godot/godot-original.svg';
import googleCloudLogo from 'devicon/icons/googlecloud/googlecloud-original.svg';
import {
	builtInId,
	hasBundledLogo,
	hasLocalMcp,
	type BundledLogoId,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import type { IntegrationBundleStatus } from '$lib/types/sprocket';
import { ConnectorPanel, ConnectorRow, PanelSection, useOnConnected } from './connector-parts';
import { GitHubHosts, GitHubMark, type GitHubApi } from './github-connector';
import {
	IntegrationSetupAction,
	setupTarget,
	useIntegrationSetup,
	type IntegrationSetupApi
} from './integration-setup';
import { McpLogo, McpToolList, type McpApi } from './mcp-connectors';

export type BuiltinIntegrationApi = IntegrationSetupApi & GitHubApi & McpApi;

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
			logo={integrationLogo(props.entry)}
			name={props.entry.name}
			detail={props.entry.description}
			actions={
				<>
					{setup.installed && props.enablement}
					<IntegrationSetupAction setup={setup} />
				</>
			}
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
			logo={integrationLogo(entry)}
			name={entry.name}
			description={entry.description}
			error={props.loadError}
			actions={
				<>
					{setup.installed && props.enablement}
					<IntegrationSetupAction setup={setup} />
				</>
			}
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

function VercelMark() {
	return (
		<svg viewBox="0 0 76 65" fill="currentColor" aria-hidden="true" className="p-[14%]">
			<path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
		</svg>
	);
}
