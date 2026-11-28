import { Box, LoaderCircle } from 'lucide-react';
import type { ConnectorStatus, LocalApi } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	PanelSection,
	primaryButtonClass,
	rowSecondaryButtonClass,
	unloadedState,
	useConnectorAction,
	useOnConnected,
	type ConnectorState
} from './connector-parts';
import { useConnectors } from './use-connectors';
import { McpToolList } from './mcp-connectors';

export type ManagedCadApi = Pick<
	LocalApi,
	| 'fetchConnectors'
	| 'installOrUpdateConnector'
	| 'uninstallConnector'
	| 'fetchMcpTools'
	| 'setMcpToolPolicy'
>;

export const managedCadConnectors = {
	kicad: { name: 'KiCad', description: 'Lets the agent design PCBs' },
	solidcraft: { name: 'SolidCraft', description: 'Lets the agent design parametric 3D CAD models' }
};

export function managedCadVersion(connector: ConnectorStatus) {
	return connector.id === 'kicad' ? connector.kicadVersion : connector.version;
}

export function managedCadState(connector: ConnectorStatus): ConnectorState {
	if (connector.state === 'installing') return { tone: 'working', label: 'Installing…' };

	if (connector.state === 'failed') return { tone: 'attention', label: 'Install failed' };

	if (connector.state === 'notInstalled') return { tone: 'off', label: 'Not installed' };

	if (connector.updateAvailable) return { tone: 'attention', label: 'Update available' };

	return { tone: 'ready', label: 'Ready' };
}

export function ManagedCadLogo({ id }: { id: ConnectorStatus['id'] }) {
	return id === 'kicad' ? (
		<img src={`${import.meta.env.BASE_URL}kicad.svg`} alt="" />
	) : (
		<Box aria-hidden="true" />
	);
}

export default function ManagedCadConnector({
	id,
	userId,
	localApi,
	onConnected
}: {
	id: ConnectorStatus['id'];
	userId: string;
	localApi: ManagedCadApi;
	onConnected?: () => void;
}) {
	const { connectors, loadError, replace } = useConnectors(userId, localApi);
	const { name, description } = managedCadConnectors[id];
	const connector = connectors?.find((entry) => entry.id === id);
	const version = connector && managedCadVersion(connector);
	const { pending, error, act } = useConnectorAction<'change'>(name);
	const installing = connector?.state === 'installing';
	const busy = pending !== null || installing;

	useOnConnected(connector?.state === 'installed', onConnected);

	const run = (action: () => Promise<ConnectorStatus>) =>
		void act('change', async () => replace(await action()));

	const install = () => run(() => localApi.installOrUpdateConnector(userId, id));

	return (
		<ConnectorPanel
			logo={<ManagedCadLogo id={id} />}
			name={name}
			tag="Experimental"
			description={description}
			state={connector ? managedCadState(connector) : unloadedState(loadError)}
			actions={
				connector &&
				(connector.state !== 'installed' || connector.updateAvailable) && (
					<button type="button" className={primaryButtonClass} disabled={busy} onClick={install}>
						{installing && <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />}
						{installing
							? 'Installing…'
							: connector.state === 'failed'
								? 'Retry'
								: connector.state === 'installed'
									? 'Update'
									: 'Install'}
					</button>
				)
			}
			error={error ?? connector?.error ?? loadError}
			footer={
				connector?.state === 'installed'
					? {
							info: version ? (
								<>
									{name} <span className="font-mono">{version}</span>
								</>
							) : (
								'Installed'
							),
							actions: (
								<button
									type="button"
									className={rowSecondaryButtonClass}
									disabled={busy}
									onClick={() => run(() => localApi.uninstallConnector(userId, id))}
								>
									Uninstall
								</button>
							)
						}
					: undefined
			}
		>
			{id === 'solidcraft' && (
				<p className="text-muted-foreground border-border border-t px-5 py-3 text-[12px] leading-5">
					Sprocket installs the SolidCraft CLI and gives the agent its MCP tools. Models run in
					isolated, headless sessions.
				</p>
			)}
			{id === 'solidcraft' && connector?.state === 'installed' && (
				<PanelSection title="Tools">
					<McpToolList userId={userId} localApi={localApi} connectorId="builtin:solidcraft" />
				</PanelSection>
			)}
		</ConnectorPanel>
	);
}
