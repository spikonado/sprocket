import { useState, type ReactNode } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	integrationCatalog,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import { catalogConnector, connectorCatalog, type CatalogConnector } from '$lib/connectors/catalog';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	LocalApi,
	McpConnector
} from '$lib/types/sprocket';
import { cn } from '$lib/utils';
import {
	ConnectorPanel,
	ConnectorRow,
	Switch,
	inputClass,
	secondaryButtonClass,
	useConnectorAction
} from './connector-parts';
import GitHubConnector, { GitHubMark, type GitHubApi } from './github-connector';
import {
	IntegrationSoftware,
	IntegrationSoftwareAction,
	type IntegrationSoftwareApi
} from './integration-bundle';
import { KiCadLogo } from './kicad-connector';
import {
	CatalogConnectorSetup,
	CustomConnectorForm,
	McpConnectorPanel,
	McpRemoveButton,
	McpLogo,
	RemoteConnectorSetup,
	useMcpConnectorList,
	type McpApi
} from './mcp-connectors';
import {
	REMOTE_MCP_PREFIX,
	remoteMcpConnector,
	type RemoteMcpServer
} from './mcp-connectors-client';
import { useIntegrationBundles } from './use-connectors';
import VercelConnector, { VercelMark, type VercelApi } from './vercel-connector';

export type ConnectorsApi = GitHubApi &
	VercelApi &
	IntegrationSoftwareApi &
	McpApi &
	Pick<LocalApi, 'setIntegrationEnabled'>;

type Selection =
	| { type: 'builtin'; entry: IntegrationPackage }
	| { type: 'custom' }
	| { type: 'local'; connector: McpConnector }
	| { type: 'remote'; integrationId: string }
	| { type: 'catalog'; entry: CatalogConnector };

const localPackages = integrationCatalog.filter((entry) => entry.installer);

function integrationLogo(entry: IntegrationPackage) {
	switch (entry.id) {
		case 'github':
			return <GitHubMark />;
		case 'vercel':
			return <VercelMark />;
		case 'kicad':
			return <KiCadLogo />;
		default:
			return <McpLogo iconUrl={entry.iconUrl} />;
	}
}

function integrationEnabled(
	preferences: IntegrationPreference[] | undefined,
	id: string,
	fallback: boolean
) {
	return preferences?.find((preference) => preference.id === id)?.enabled ?? fallback;
}

function selectionId(selection: Selection | null, servers: RemoteMcpServer[] | undefined) {
	switch (selection?.type) {
		case 'builtin':
			return selection.entry.id;
		case 'local':
			return selection.connector.id;
		case 'remote':
			return selection.integrationId;
		case 'catalog': {
			const server = servers?.find((server) => server.catalogId === selection.entry.id);

			return server ? remoteMcpConnector(server).id : null;
		}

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

	const preferenceId = selectionId(selection, mcp.remote);

	const enabled = preferenceId
		? integrationEnabled(
				preferences,
				preferenceId,
				selection?.type === 'builtin' ? (bundle?.enabled ?? false) : true
			)
		: false;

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
						<div className="space-y-5">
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
											userId={userId}
											localApi={localApi}
											id={preferenceId}
											name={selection.type === 'builtin' ? selection.entry.name : 'integration'}
											enabled={enabled}
											loading={preferences === undefined && bundle === undefined}
										/>
									)
								}
							/>
						</div>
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
	userId,
	localApi,
	id,
	name,
	enabled,
	loading
}: {
	userId: string;
	localApi: ConnectorsApi | null;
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
						if (localApi) await localApi.setIntegrationEnabled(userId, id, next);
						else await setEnabled({ id, enabled: next });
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

	const matches = (entry: IntegrationPackage) => {
		const text = [entry.id, entry.name, entry.description, ...(entry.keywords ?? [])]
			.join(' ')
			.toLowerCase();

		return keywords.every((keyword) => text.includes(keyword));
	};

	const addedCatalogIds = new Set(mcp.remote?.map((server) => server.catalogId));

	const local = localPackages.map((entry) => {
		const bundle = bundles?.find((bundle) => bundle.id === entry.id);
		const enabled = integrationEnabled(preferences, entry.id, bundle?.enabled ?? false);

		return { entry, bundle, enabled };
	});

	const addedLocal = local.filter(
		({ bundle, enabled }) => enabled || (bundle && bundle.state !== 'notInstalled')
	);

	const availableLocal = local.filter(
		(integration) => !addedLocal.includes(integration) && matches(integration.entry)
	);

	const availableRemote =
		mcp.remote === undefined
			? []
			: connectorCatalog.filter((entry) => !addedCatalogIds.has(entry.id) && matches(entry));

	const available = [
		...availableLocal.map(({ entry }) => ({ type: 'builtin', entry }) satisfies Selection),
		...availableRemote.map((entry) => ({ type: 'catalog', entry }) satisfies Selection)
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
					{addedLocal.map(({ entry, bundle, enabled }) => (
						<ConnectorRow
							key={entry.id}
							logo={integrationLogo(entry)}
							name={entry.name}
							detail={entry.description}
							actions={
								<>
									<AccountEnablement
										userId={userId}
										localApi={localApi}
										id={entry.id}
										name={entry.name}
										enabled={enabled}
										loading={preferences === undefined && bundle === undefined}
									/>
									<IntegrationSoftwareAction
										userId={userId}
										localApi={localApi}
										id={entry.id}
										name={entry.name}
										bundle={bundle}
										onChange={onChange}
									/>
								</>
							}
							onOpen={() => onSelect({ type: 'builtin', entry })}
						/>
					))}
					{mcp.local?.map((connector) => (
						<ConnectorRow
							key={connector.id}
							logo={<McpLogo />}
							name={connector.name}
							detail={
								connector.transport.type === 'stdio' ? 'MCP server on this computer' : 'MCP server'
							}
							actions={
								<>
									<AccountEnablement
										userId={userId}
										localApi={localApi}
										id={connector.id}
										name={connector.name}
										enabled={integrationEnabled(preferences, connector.id, true)}
										loading={preferences === undefined}
									/>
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
					))}
					{mcp.remote?.map((server) => {
						const catalog = catalogConnector(server.catalogId);
						const { id } = remoteMcpConnector(server);

						return (
							<ConnectorRow
								key={id}
								logo={<McpLogo iconUrl={catalog?.iconUrl} />}
								name={server.name}
								detail={catalog?.description ?? 'Remote MCP server'}
								actions={
									<>
										<AccountEnablement
											userId={userId}
											localApi={localApi}
											id={id}
											name={server.name}
											enabled={integrationEnabled(preferences, id, true)}
											loading={preferences === undefined}
										/>
										{server.status === 'needs_auth' ? (
											<button
												type="button"
												className={secondaryButtonClass}
												onClick={() => onSelect({ type: 'remote', integrationId: id })}
											>
												Connect
											</button>
										) : (
											<McpRemoveButton
												userId={userId}
												localApi={localApi}
												connector={remoteMcpConnector(server)}
												remote={server}
											/>
										)}
									</>
								}
								onOpen={() => onSelect({ type: 'remote', integrationId: id })}
							/>
						);
					})}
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
						placeholder={`Search ${integrationCatalog.length} integrations`}
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
					/>
					<button
						type="button"
						className={`${secondaryButtonClass} h-9`}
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
					{available.map((selection) => (
						<ConnectorRow
							key={selection.entry.id}
							logo={integrationLogo(selection.entry)}
							name={selection.entry.name}
							detail={selection.entry.description}
							actions={
								selection.type === 'builtin' ? (
									<IntegrationSoftwareAction
										userId={userId}
										localApi={localApi}
										id={selection.entry.id}
										name={selection.entry.name}
										bundle={bundles?.find((bundle) => bundle.id === selection.entry.id)}
										onChange={onChange}
									/>
								) : (
									<button
										type="button"
										className={secondaryButtonClass}
										onClick={() => onSelect(selection)}
									>
										Connect
									</button>
								)
							}
							onOpen={() => onSelect(selection)}
						/>
					))}
				</ul>
				{available.length === 0 && (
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
					onRemoved={onRemoved}
					enablement={enablement}
				/>
			);
		case 'catalog':
			return (
				<CatalogConnectorSetup
					userId={userId}
					localApi={localApi}
					entry={selection.entry}
					enablement={enablement}
					onRemoved={onRemoved}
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
								: { type: 'remote', integrationId: `${REMOTE_MCP_PREFIX}${added.integrationId}` }
						)
					}
				/>
			);
		case 'builtin': {
			const { entry } = selection;

			if (!localApi)
				return (
					<ConnectorPanel
						logo={integrationLogo(entry)}
						name={entry.name}
						description="Open Sprocket on your computer to set up this integration."
						actions={enablement}
						error={null}
					/>
				);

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
				>
					{entry.id === 'github'
						? (actions) => <GitHubConnector userId={userId} localApi={localApi} actions={actions} />
						: entry.id === 'vercel'
							? (actions) => (
									<VercelConnector userId={userId} localApi={localApi} actions={actions} />
								)
							: undefined}
				</IntegrationSoftware>
			);
		}
	}
}
