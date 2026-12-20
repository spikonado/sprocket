import { useState, type ReactNode } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	CUSTOM_PREFIX,
	builtInId,
	integrationCatalog,
	integrationEnabled,
	matchesIntegration,
	mcpServerName,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	LocalApi,
	McpConnector
} from '$lib/types/sprocket';
import { cn } from '$lib/utils';
import {
	BuiltinIntegration,
	BuiltinIntegrationRow,
	type BuiltinIntegrationApi
} from './builtin-integration';
import {
	ConnectorRow,
	Switch,
	inputClass,
	secondaryButtonClass,
	useConnectorAction
} from './connector-parts';
import {
	CustomConnectorForm,
	McpConnectorPanel,
	McpRemoveButton,
	McpLogo,
	RemoteConnectorSetup,
	RemoteServerRow,
	useMcpConnectorList
} from './mcp-connectors';
import type { RemoteMcpServer } from './mcp-connectors-client';
import { useIntegrationBundles } from './use-connectors';

export type ConnectorsApi = BuiltinIntegrationApi & Pick<LocalApi, 'fetchIntegrationBundles'>;

type Selection =
	| { type: 'builtin'; entry: IntegrationPackage }
	| { type: 'custom' }
	| { type: 'local'; connector: McpConnector }
	| { type: 'remote'; integrationId: string; installOnMount?: boolean };

const preferredIntegrations = ['GitHub', 'Blender', 'Godot', 'KiCad', 'SolidCraft'];

function compareIntegrationNames(a: string, b: string) {
	const rank = (name: string) => {
		const index = preferredIntegrations.indexOf(name);

		return index === -1 ? preferredIntegrations.length : index;
	};

	return rank(a) - rank(b) || a.localeCompare(b);
}

/** Whether any part of a catalog integration is installed or being set up. */
function isAdded(
	entry: IntegrationPackage,
	bundle: IntegrationBundleStatus | undefined,
	servers: RemoteMcpServer[] | undefined
) {
	return (
		(bundle !== undefined && bundle.state !== 'notInstalled' && bundle.state !== 'failed') ||
		Boolean(servers?.some((server) => server.integrationId === builtInId(entry)))
	);
}

function selectionId(selection: Selection | null) {
	switch (selection?.type) {
		case 'builtin':
			return builtInId(selection.entry);
		case 'local':
			return selection.connector.id;
		case 'remote':
			return selection.integrationId;
		default:
			return null;
	}
}

export default function SettingsConnectors({
	userId,
	localApi
}: {
	userId: string;
	localApi: ConnectorsApi | null;
}) {
	const [selection, setSelection] = useState<Selection | null>(null);
	const preferences = useQuery(api.integrations.listMine, {});
	const mcp = useMcpConnectorList(userId, localApi);
	const { bundles, loadError, replace, reload } = useIntegrationBundles(userId, localApi);

	const back = () => {
		setSelection(null);
		void reload();
		void mcp.reload();
	};

	const bundle =
		selection?.type === 'builtin'
			? bundles?.find((entry) => entry.id === selection.entry.id)
			: undefined;

	const preferenceId = selectionId(selection);

	return (
		<section className="flex h-full min-h-0 flex-col overflow-hidden">
			<header className="flex h-12 shrink-0 items-center px-6">
				{selection ? (
					<button
						type="button"
						aria-label="Back to integrations"
						className="text-muted-foreground hover:text-foreground -ml-1.5 inline-flex items-center gap-1 text-[13px] transition"
						onClick={back}
					>
						<ChevronLeft className="size-4" aria-hidden="true" />
						Integrations
					</button>
				) : (
					<h1 className="text-foreground text-[1rem] tracking-[-0.03em]">Integrations</h1>
				)}
			</header>
			<div
				key={selection ? 'detail' : 'list'}
				className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-10"
			>
				<div className="max-w-2xl">
					{selection ? (
						<ConnectorDetail
							userId={userId}
							localApi={localApi}
							selection={selection}
							bundle={bundle}
							loadError={loadError}
							onChange={replace}
							onSelect={setSelection}
							onRemoved={back}
							enablement={
								preferenceId && (
									<AccountEnablement
										key={preferenceId}
										id={preferenceId}
										name={selection.type === 'builtin' ? selection.entry.name : 'integration'}
										enabled={integrationEnabled(preferences, preferenceId)}
										loading={preferences === undefined}
									/>
								)
							}
						/>
					) : (
						<ConnectorList
							userId={userId}
							localApi={localApi}
							mcp={mcp}
							bundles={bundles}
							loadError={loadError}
							preferences={preferences}
							onSelect={setSelection}
							onChange={replace}
						/>
					)}
				</div>
			</div>
		</section>
	);
}

function AccountEnablement({
	id,
	name,
	enabled,
	loading
}: {
	id: string;
	name: string;
	enabled: boolean;
	loading: boolean;
}) {
	const setEnabled = useMutation(api.integrations.setEnabled);
	const { pending, error, act } = useConnectorAction<'enable'>('your integration preference');

	return (
		<div className="flex flex-col items-end gap-1.5">
			<Switch
				label={`Enable ${name}`}
				checked={enabled}
				disabled={loading || pending !== null}
				onChange={(next) =>
					void act('enable', async () => {
						await setEnabled({ id, enabled: next });
					})
				}
			/>
			{error && (
				<p role="alert" className="text-destructive max-w-64 text-right text-[12px]">
					{error}
				</p>
			)}
		</div>
	);
}

function ConnectorList({
	userId,
	localApi,
	mcp,
	bundles,
	loadError,
	preferences,
	onSelect,
	onChange
}: {
	userId: string;
	localApi: ConnectorsApi | null;
	mcp: ReturnType<typeof useMcpConnectorList>;
	bundles: IntegrationBundleStatus[] | null;
	loadError: string | null;
	preferences: IntegrationPreference[] | undefined;
	onSelect: (selection: Selection) => void;
	onChange: (bundle: IntegrationBundleStatus) => void;
}) {
	const [query, setQuery] = useState('');
	const keywords = query.toLowerCase().split(/\s+/).filter(Boolean);

	// A failed bundle load shows its error but still lists the catalog.
	const loading =
		mcp.remote === undefined || (localApi !== null && bundles === null && loadError === null);

	const catalog = integrationCatalog
		.map((entry) => ({
			entry,
			bundle: bundles?.find((bundle) => bundle.id === entry.id)
		}))
		.filter(
			({ entry, bundle }) =>
				!entry.preview ||
				import.meta.env.VITE_INTEGRATION_PREVIEW === '1' ||
				isAdded(entry, bundle, mcp.remote)
		);

	const added = catalog.filter(({ entry, bundle }) => isAdded(entry, bundle, mcp.remote));

	const available = loading
		? []
		: catalog
				.filter(
					(integration) =>
						!added.includes(integration) && matchesIntegration(integration.entry, keywords)
				)
				.sort((a, b) => compareIntegrationNames(a.entry.name, b.entry.name));

	const enablement = (id: string, name: string) => (
		<AccountEnablement
			id={id}
			name={name}
			enabled={integrationEnabled(preferences, id)}
			loading={preferences === undefined}
		/>
	);

	const catalogRow = ({
		entry,
		bundle
	}: {
		entry: IntegrationPackage;
		bundle: IntegrationBundleStatus | undefined;
	}) => (
		<BuiltinIntegrationRow
			key={entry.id}
			entry={entry}
			userId={userId}
			localApi={localApi}
			bundle={bundle}
			onChange={onChange}
			enablement={enablement(builtInId(entry), entry.name)}
			onOpen={() => onSelect({ type: 'builtin', entry })}
		/>
	);

	const customRemote = (mcp.remote ?? []).filter((server) =>
		server.integrationId.startsWith(CUSTOM_PREFIX)
	);

	const installed = [
		...added.map((integration) => ({ name: integration.entry.name, row: catalogRow(integration) })),
		...(mcp.local ?? []).map((connector) => ({
			name: connector.name,
			row: (
				<ConnectorRow
					key={connector.id}
					logo={<McpLogo />}
					name={connector.name}
					detail={
						connector.transport.type === 'stdio' ? 'MCP server on this computer' : 'MCP server'
					}
					actions={
						<>
							{enablement(connector.id, connector.name)}
							<McpRemoveButton
								userId={userId}
								localApi={localApi}
								connector={connector}
								onRemoved={() => void mcp.reload()}
							/>
						</>
					}
					onOpen={() => onSelect({ type: 'local', connector })}
				/>
			)
		})),
		...customRemote.map((server) => ({
			name: mcpServerName(server),
			row: (
				<RemoteServerRow
					key={server.integrationId}
					userId={userId}
					remote={server}
					enablement={enablement(server.integrationId, mcpServerName(server))}
					onOpen={() => onSelect({ type: 'remote', integrationId: server.integrationId })}
				/>
			)
		}))
	];

	const errors = [mcp.loadError, loadError].filter(Boolean);

	return (
		<div className="space-y-8">
			<ListSection title="Installed integrations">
				{!localApi && (
					<p className="text-muted-foreground mb-3 text-[13px] leading-5">
						Open Sprocket on your computer to set up software and MCP servers that run there. You
						can still change account preferences here.
					</p>
				)}
				<ul className="border-border divide-border divide-y border-y empty:hidden">
					{installed.sort((a, b) => compareIntegrationNames(a.name, b.name)).map(({ row }) => row)}
				</ul>
				{errors.map((error) => (
					<p key={error} role="alert" className="text-destructive mt-2 text-[12px]">
						{error}
					</p>
				))}
			</ListSection>
			<ListSection title="Add an integration">
				<div className="flex flex-wrap gap-2">
					<input
						type="search"
						className={cn(inputClass, 'flex-1 basis-56')}
						aria-label="Search integrations"
						placeholder={`Search ${catalog.length} integrations`}
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
					/>
					<button
						type="button"
						className={cn(secondaryButtonClass, 'h-9')}
						onClick={() => onSelect({ type: 'custom' })}
					>
						<Plus className="size-3.5" aria-hidden="true" />
						Custom MCP server
					</button>
				</div>
				<ul
					className="border-border divide-border mt-3 divide-y border-y"
					aria-label="Available integrations"
				>
					{available.map(catalogRow)}
				</ul>
				{!loading && available.length === 0 && (
					<p className="text-muted-foreground text-[13px]">
						No integrations match your search. Add a custom MCP server instead.
					</p>
				)}
			</ListSection>
		</div>
	);
}

function ListSection({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title}>
			<h2 className="text-foreground mb-3 text-[13px] font-medium">{title}</h2>
			{children}
		</section>
	);
}

function ConnectorDetail({
	userId,
	localApi,
	selection,
	bundle,
	loadError,
	onChange,
	onSelect,
	onRemoved,
	enablement
}: {
	userId: string;
	localApi: ConnectorsApi | null;
	selection: Selection;
	bundle: IntegrationBundleStatus | undefined;
	loadError: string | null;
	onChange: (bundle: IntegrationBundleStatus) => void;
	onSelect: (selection: Selection) => void;
	onRemoved: () => void;
	enablement: ReactNode;
}) {
	switch (selection.type) {
		case 'local':
			return (
				<McpConnectorPanel
					userId={userId}
					localApi={localApi}
					connector={selection.connector}
					onRemoved={onRemoved}
					enablement={enablement}
				/>
			);
		case 'remote':
			return (
				<RemoteConnectorSetup
					userId={userId}
					localApi={localApi}
					integrationId={selection.integrationId}
					enablement={enablement}
					installOnMount={selection.installOnMount}
				/>
			);
		case 'custom':
			return (
				<CustomConnectorForm
					userId={userId}
					localApi={localApi}
					onAdded={(added) =>
						onSelect(
							added.type === 'local'
								? { type: 'local', connector: added.connector }
								: { type: 'remote', integrationId: added.integrationId, installOnMount: true }
						)
					}
				/>
			);
		case 'builtin':
			return (
				<BuiltinIntegration
					entry={selection.entry}
					userId={userId}
					localApi={localApi}
					bundle={bundle}
					loadError={loadError}
					onChange={onChange}
					enablement={enablement}
				/>
			);
	}
}
