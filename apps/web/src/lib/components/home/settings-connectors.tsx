import { useState, type ReactNode } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '@convex/_generated/api';
import {
	builtInId,
	hasLocalAccess,
	hasRemoteMcp,
	integrationCatalog,
	integrationEnabled,
	installsSoftware,
	matchesIntegration,
	remoteMcpCatalog,
	remoteMcpIntegration,
	type IntegrationPackage,
	type RemoteMcpIntegration
} from '../../../../../../integrations/catalog';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	McpConnector
} from '$lib/types/sprocket';
import { cn } from '$lib/utils';
import {
	BuiltinIntegration,
	IntegrationSoftwareAction,
	integrationLogo,
	type IntegrationSoftwareApi
} from './builtin-integration';
import {
	ConnectorPanel,
	ConnectorRow,
	Switch,
	inputClass,
	primaryButtonClass,
	secondaryButtonClass,
	useConnectorAction
} from './connector-parts';
import type { GitHubApi } from './github-connector';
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
import { remoteMcpConnector, type RemoteMcpServer } from './mcp-connectors-client';
import { useIntegrationBundles } from './use-connectors';
import type { VercelApi } from './vercel-connector';

export type ConnectorsApi = GitHubApi & VercelApi & IntegrationSoftwareApi & McpApi;

type Selection =
	| { type: 'builtin'; entry: IntegrationPackage }
	| { type: 'custom' }
	| { type: 'local'; connector: McpConnector }
	| { type: 'remote'; integrationId: string }
	| { type: 'catalog'; entry: RemoteMcpIntegration };

const localPackages = integrationCatalog.filter(
	(entry) => !hasRemoteMcp(entry) && hasLocalAccess(entry)
);

const preferredIntegrations = ['GitHub', 'Blender', 'Godot', 'KiCad', 'SolidCraft'];

function compareIntegrationNames(a: string, b: string) {
	const rank = (name: string) => {
		const index = preferredIntegrations.indexOf(name);

		return index === -1 ? preferredIntegrations.length : index;
	};

	return rank(a) - rank(b) || a.localeCompare(b);
}

function selectionId(
	selection: Selection | null,
	servers: RemoteMcpServer[] | undefined,
	bundle: IntegrationBundleStatus | undefined
) {
	switch (selection?.type) {
		case 'builtin':
			return builtInId(selection.entry);
		case 'local':
			return selection.connector.id;
		case 'remote':
			return selection.integrationId;
		case 'catalog':
			return servers?.some((server) => server.integrationId === selection.entry.integrationId) ||
				(bundle !== undefined && bundle.state !== 'notInstalled')
				? selection.entry.integrationId
				: null;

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
		selection?.type === 'builtin' || selection?.type === 'catalog'
			? bundles?.find((entry) => entry.id === selection.entry.id)
			: selection?.type === 'remote'
				? bundles?.find((entry) => builtInId(entry) === selection.integrationId)
				: undefined;

	const preferenceId = selectionId(selection, mcp.remote, bundle);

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

	const matches = (entry: IntegrationPackage) => matchesIntegration(entry, keywords);

	const addedIntegrationIds = new Set(mcp.remote?.map((server) => server.integrationId));

	const local = localPackages.map((entry) => {
		const bundle = bundles?.find((bundle) => bundle.id === entry.id);
		const enabled = integrationEnabled(preferences, builtInId(entry));

		return { entry, bundle, enabled };
	});

	const addedLocal = local.filter(
		({ entry, bundle }) => !entry.installer || (bundle && bundle.state !== 'notInstalled')
	);

	const availableLocal = local.filter(
		(integration) => !addedLocal.includes(integration) && matches(integration.entry)
	);

	const addedHybrid = remoteMcpCatalog.flatMap((entry) => {
		if (!installsSoftware(entry) || addedIntegrationIds.has(entry.integrationId)) return [];

		const bundle = bundles?.find((candidate) => candidate.id === entry.id);

		if (!bundle || bundle.state === 'notInstalled') return [];

		return [{ entry, bundle, enabled: integrationEnabled(preferences, entry.integrationId) }];
	});

	const addedHybridIds = new Set(addedHybrid.map(({ entry }) => entry.integrationId));

	const availableRemote =
		mcp.remote === undefined
			? []
			: remoteMcpCatalog.filter(
					(entry) =>
						!addedIntegrationIds.has(entry.integrationId) &&
						!addedHybridIds.has(entry.integrationId) &&
						matches(entry)
				);

	const available = [
		...availableLocal.map(({ entry }) => ({ type: 'builtin', entry }) satisfies Selection),
		...availableRemote.map((entry) => ({ type: 'catalog', entry }) satisfies Selection)
	].sort((a, b) => compareIntegrationNames(a.entry.name, b.entry.name));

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
					{[
						...addedLocal.map(({ entry, bundle, enabled }) => (
							<ConnectorRow
								key={entry.id}
								logo={integrationLogo(entry)}
								name={entry.name}
								detail={entry.description}
								actions={
									<>
										<AccountEnablement
											id={builtInId(entry)}
											name={entry.name}
											enabled={enabled}
											loading={preferences === undefined}
										/>
										{installsSoftware(entry) && (
											<IntegrationSoftwareAction
												userId={userId}
												localApi={localApi}
												entry={entry}
												bundle={bundle}
												onChange={onChange}
											/>
										)}
									</>
								}
								onOpen={() => onSelect({ type: 'builtin', entry })}
							/>
						)),
						...addedHybrid.map(({ entry, bundle, enabled }) => (
							<ConnectorRow
								key={entry.integrationId}
								logo={integrationLogo(entry)}
								name={entry.name}
								detail={entry.description}
								actions={
									<>
										<AccountEnablement
											id={entry.integrationId}
											name={entry.name}
											enabled={enabled}
											loading={preferences === undefined}
										/>
										<IntegrationSoftwareAction
											userId={userId}
											localApi={localApi}
											entry={entry}
											bundle={bundle}
											onChange={onChange}
										/>
									</>
								}
								onOpen={() => onSelect({ type: 'catalog', entry })}
							/>
						)),
						...(mcp.local ?? []).map((connector) => (
							<ConnectorRow
								key={connector.id}
								logo={<McpLogo />}
								name={connector.name}
								detail={
									connector.transport.type === 'stdio'
										? 'MCP server on this computer'
										: 'MCP server'
								}
								actions={
									<>
										<AccountEnablement
											id={connector.id}
											name={connector.name}
											enabled={integrationEnabled(preferences, connector.id)}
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
						)),
						...(mcp.remote ?? []).map((server) => {
							const catalog = remoteMcpIntegration(server.integrationId);
							const connector = remoteMcpConnector(server);
							const id = server.integrationId;

							return (
								<ConnectorRow
									key={id}
									logo={<McpLogo iconUrl={catalog?.iconUrl} />}
									name={connector.name}
									detail={catalog?.description ?? 'Remote MCP server'}
									actions={
										<>
											<AccountEnablement
												id={id}
												name={connector.name}
												enabled={integrationEnabled(preferences, id)}
												loading={preferences === undefined}
											/>
											{server.status === 'needs_auth' ? (
												<button
													type="button"
													className={primaryButtonClass}
													onClick={() => onSelect({ type: 'remote', integrationId: id })}
												>
													Install
												</button>
											) : (
												<McpRemoveButton
													userId={userId}
													localApi={localApi}
													connector={connector}
													remote={server}
												/>
											)}
										</>
									}
									onOpen={() => onSelect({ type: 'remote', integrationId: id })}
								/>
							);
						})
					].sort((a, b) => compareIntegrationNames(a.props.name, b.props.name))}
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
					{available.map((selection) => (
						<ConnectorRow
							key={selection.entry.id}
							logo={integrationLogo(selection.entry)}
							name={selection.entry.name}
							detail={selection.entry.description}
							actions={
								selection.type === 'builtin' && installsSoftware(selection.entry) ? (
									<IntegrationSoftwareAction
										userId={userId}
										localApi={localApi}
										entry={selection.entry}
										bundle={bundles?.find((bundle) => bundle.id === selection.entry.id)}
										onChange={onChange}
									/>
								) : (
									<button
										type="button"
										className={primaryButtonClass}
										onClick={() => onSelect(selection)}
									>
										Install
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
	const catalogEntry =
		selection.type === 'catalog'
			? selection.entry
			: selection.type === 'remote'
				? remoteMcpIntegration(selection.integrationId)
				: undefined;

	const softwareAction =
		catalogEntry && installsSoftware(catalogEntry) ? (
			<IntegrationSoftwareAction
				userId={userId}
				localApi={localApi}
				entry={catalogEntry}
				bundle={bundle}
				onChange={onChange}
			/>
		) : null;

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
					softwareAction={softwareAction}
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
					softwareAction={softwareAction}
				/>
			);
		case 'custom':
			return <CustomConnectorForm userId={userId} localApi={localApi} onAdded={onSelect} />;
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
				<BuiltinIntegration
					entry={entry}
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
}
