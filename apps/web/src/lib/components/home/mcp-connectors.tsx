import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { Plug, Plus, X } from 'lucide-react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '@convex/_generated/api';
import type { AgentQuestionDetail } from '@convex/lib/agentQuestions';
import { cn } from '$lib/utils';
import { integrationSlug, validIntegrationId } from '../../../../../../integrations/catalog';
import type { LocalApi, McpConnector, McpTool, ToolPolicy } from '$lib/types/sprocket';
import {
	ConnectorPanel,
	ConnectorRow,
	PanelSection,
	inputClass,
	primaryButtonClass,
	secondaryButtonClass,
	useConnectorAction,
	useOnConnected
} from './connector-parts';
import { caughtMessage, usePolledStatus } from './use-connectors';
import {
	IntegrationSetupAction,
	openInstallWindow,
	useInstallOnMount,
	useIntegrationSetup
} from './integration-setup';
import {
	isRemoteMcpUrl,
	remoteMcpConnector,
	useAddMcpConnector,
	type AddedConnector,
	type RemoteMcpServer
} from './mcp-connectors-client';

export type McpApi = Pick<
	LocalApi,
	| 'fetchMcpConnectors'
	| 'addMcpConnector'
	| 'removeMcpConnector'
	| 'fetchMcpTools'
	| 'setMcpToolPolicy'
>;

type RequestedMcpConnector = Exclude<
	Extract<AgentQuestionDetail, { type: 'connector' }>['connector'],
	{ type: 'known' }
>;

const noPolling = () => null;

const policies: { value: ToolPolicy; label: string }[] = [
	{ value: 'enabled', label: 'Enabled' },
	{ value: 'ask', label: 'Ask' },
	{ value: 'disabled', label: 'Disabled' }
];

export function McpLogo({ iconUrl }: { iconUrl?: string }) {
	const [failed, setFailed] = useState(false);

	if (iconUrl && !failed) {
		return (
			<img
				src={iconUrl}
				alt=""
				className="rounded-sm object-contain p-0.5"
				loading="lazy"
				referrerPolicy="no-referrer"
				onError={() => setFailed(true)}
			/>
		);
	}

	return <Plug className="p-[15%]" aria-hidden="true" />;
}

type Transport = McpConnector['transport'] | RequestedMcpConnector;

function commandLine({ command, args }: { command: string; args: string[] }) {
	return [command, ...args]
		.map((part) => (/[\s"']/.test(part) ? JSON.stringify(part) : part))
		.join(' ');
}

function secretNames(transport: Transport) {
	return transport.type === 'stdio' ? transport.env : transport.headers;
}

export function normalizedMcpUrl(value: string) {
	const url = URL.parse(value.trim());

	if (!url) return null;
	url.hash = '';

	return url.href;
}

/** Local servers live in this computer's config; remote ones live in the account. */
export function useMcpConnectorList(userId: string, localApi: McpApi | null) {
	const remote = useQuery(api.mcpServers.listMine, {});

	const fetchConnectors = useCallback(
		() => (localApi ? localApi.fetchMcpConnectors(userId) : Promise.resolve([])),
		[localApi, userId]
	);

	const {
		status: local,
		loadError,
		reload
	} = usePolledStatus(
		fetchConnectors,
		noPolling,
		'Could not check MCP integrations on this computer.'
	);

	return { local, remote, loadError, reload };
}

function useRemoteServerSetup(userId: string, remote: RemoteMcpServer) {
	return useIntegrationSetup({
		target: {
			integrationId: remote.integrationId,
			name: remoteMcpConnector(remote).name,
			softwareId: null,
			remote: true
		},
		userId,
		localApi: null,
		bundle: undefined,
		onBundle: () => {}
	});
}

/** A custom remote MCP server in the integration list. */
export function RemoteServerRow({
	userId,
	remote,
	enablement,
	onOpen
}: {
	userId: string;
	remote: RemoteMcpServer;
	enablement: ReactNode;
	onOpen: () => void;
}) {
	const setup = useRemoteServerSetup(userId, remote);

	return (
		<ConnectorRow
			logo={<McpLogo />}
			name={setup.target.name}
			detail="Remote MCP server"
			actions={
				<>
					{setup.installed && enablement}
					<IntegrationSetupAction setup={setup} />
				</>
			}
			onOpen={onOpen}
		/>
	);
}

function RemoteServerPanel({
	userId,
	localApi,
	remote,
	onConnected,
	enablement,
	installWindow
}: {
	userId: string;
	localApi: McpApi | null;
	remote: RemoteMcpServer;
	onConnected?: () => void;
	enablement?: ReactNode;
	installWindow?: Window | null;
}) {
	const setup = useRemoteServerSetup(userId, remote);
	useInstallOnMount(setup, installWindow);
	useOnConnected(setup.installed, onConnected);

	return (
		<ConnectorPanel
			logo={<McpLogo />}
			name={setup.target.name}
			description="Remote MCP server"
			actions={
				<>
					{setup.installed && enablement}
					<IntegrationSetupAction setup={setup} />
				</>
			}
			error={null}
		>
			{setup.installed && localApi && (
				<PanelSection title="Tools">
					<McpToolList
						userId={userId}
						localApi={localApi}
						integrationId={remote.integrationId}
						remote={remote}
					/>
				</PanelSection>
			)}
		</ConnectorPanel>
	);
}

/** A custom MCP server that runs on this computer. */
export function McpConnectorPanel({
	userId,
	localApi,
	connector,
	onRemoved,
	enablement
}: {
	userId: string;
	localApi: McpApi | null;
	connector: McpConnector;
	onRemoved?: () => void;
	enablement?: ReactNode;
}) {
	const { transport } = connector;
	const line = transport.type === 'stdio' ? commandLine(transport) : null;
	const env = transport.type === 'stdio' ? transport.env : [];

	return (
		<ConnectorPanel
			logo={<McpLogo />}
			name={connector.name}
			description="MCP server on this computer"
			actions={
				<>
					{enablement}
					<McpRemoveButton
						userId={userId}
						localApi={localApi}
						connector={connector}
						onRemoved={onRemoved}
					/>
				</>
			}
			error={null}
			footer={
				line
					? {
							info: (
								<span className="font-mono" title={line}>
									{line}
									{env.length > 0 && ` · env: ${env.join(', ')}`}
								</span>
							)
						}
					: undefined
			}
		>
			{localApi && (
				<PanelSection title="Tools">
					<McpToolList userId={userId} localApi={localApi} integrationId={connector.id} />
				</PanelSection>
			)}
		</ConnectorPanel>
	);
}

export function McpRemoveButton({
	userId,
	localApi,
	connector,
	onRemoved
}: {
	userId: string;
	localApi: McpApi | null;
	connector: McpConnector;
	onRemoved?: () => void;
}) {
	const setEnabled = useMutation(api.integrations.setEnabled);
	const { pending, error, act } = useConnectorAction<'remove'>(connector.name);

	return (
		<div className="flex min-w-0 flex-col items-end gap-1.5">
			<button
				type="button"
				className={secondaryButtonClass}
				disabled={pending !== null || !localApi}
				onClick={() =>
					void act('remove', async () => {
						if (!localApi) return;
						await setEnabled({ id: connector.id, enabled: true });
						await localApi.removeMcpConnector(userId, connector.id);
						onRemoved?.();
					})
				}
			>
				{pending ? 'Uninstalling…' : 'Uninstall'}
			</button>
			{error && (
				<p role="alert" className="text-destructive max-w-64 text-right text-[12px]">
					{error}
				</p>
			)}
		</div>
	);
}

export function McpToolList({
	userId,
	localApi,
	integrationId,
	remote
}: {
	userId: string;
	localApi: McpApi;
	integrationId: string;
	remote?: RemoteMcpServer;
}) {
	const setRemotePolicy = useMutation(api.mcpServers.setPolicy).withOptimisticUpdate(
		(store, { integrationId, tool, policy }) => {
			const servers = store.getQuery(api.mcpServers.listMine, {});

			if (!servers) return;
			store.setQuery(
				api.mcpServers.listMine,
				{},
				servers.map((server) =>
					server.integrationId === integrationId
						? {
								...server,
								policies: [
									...server.policies.filter((entry) => entry.tool !== tool),
									{ tool, policy }
								]
							}
						: server
				)
			);
		}
	);

	const fetchTools = useCallback(
		() => localApi.fetchMcpTools(userId, integrationId),
		[localApi, userId, integrationId]
	);

	const {
		status: tools,
		setStatus: setTools,
		loadError
	} = usePolledStatus(fetchTools, noPolling, 'Could not load tools for this integration.');

	const [saveError, setSaveError] = useState<string | null>(null);

	function withPolicy(name: string, policy: ToolPolicy) {
		setTools(
			(current) =>
				current && current.map((tool) => (tool.name === name ? { ...tool, policy } : tool))
		);
	}

	async function changePolicy(tool: McpTool, policy: ToolPolicy) {
		if (!remote) withPolicy(tool.name, policy);
		setSaveError(null);

		try {
			if (remote)
				await setRemotePolicy({ integrationId: remote.integrationId, tool: tool.name, policy });
			else await localApi.setMcpToolPolicy(userId, integrationId, tool.name, policy);
		} catch (caught) {
			if (!remote) withPolicy(tool.name, tool.policy);
			setSaveError(caughtMessage.parse(caught) || 'Couldn’t save the tool setting.');
		}
	}

	return (
		<div>
			{tools === null ? (
				<p
					role={loadError ? 'alert' : undefined}
					className={cn(
						'px-5 py-3 text-[12px]',
						loadError ? 'text-destructive' : 'text-muted-foreground'
					)}
				>
					{loadError ?? 'Connecting…'}
				</p>
			) : tools.length === 0 ? (
				<p className="text-muted-foreground px-5 py-3 text-[12px]">This server has no tools.</p>
			) : (
				<ul className="divide-border divide-y" aria-label="Tools">
					{tools.map((tool) => (
						<li key={tool.name} className="flex items-center gap-3 px-5 py-2.5">
							<div className="min-w-0 flex-1">
								<p className="text-foreground flex items-center gap-1.5 text-[13px]">
									<span className="truncate font-mono">{tool.name}</span>
									{tool.readOnly && <ToolBadge>Read-only</ToolBadge>}
									{tool.destructive && <ToolBadge>Destructive</ToolBadge>}
								</p>
								{(tool.title ?? tool.description) && (
									<p className="text-muted-foreground mt-0.5 line-clamp-2 text-[12px] leading-5">
										{tool.title ?? tool.description}
									</p>
								)}
							</div>
							<PolicyControl
								tool={tool.name}
								value={
									remote?.policies.find((entry) => entry.tool === tool.name)?.policy ?? tool.policy
								}
								onChange={(policy) => void changePolicy(tool, policy)}
							/>
						</li>
					))}
				</ul>
			)}
			{saveError && (
				<p role="alert" className="text-destructive border-border border-t px-5 py-3 text-[12px]">
					{saveError}
				</p>
			)}
		</div>
	);
}

function ToolBadge({ children }: { children: string }) {
	return (
		<span className="border-border text-muted-foreground shrink-0 rounded-full border px-1.5 text-[11px] leading-4">
			{children}
		</span>
	);
}

function PolicyControl({
	tool,
	value,
	onChange
}: {
	tool: string;
	value: ToolPolicy;
	onChange: (policy: ToolPolicy) => void;
}) {
	return (
		<div
			role="group"
			aria-label={`${tool} permission`}
			className="border-border inline-flex shrink-0 rounded-md border p-0.5"
		>
			{policies.map((policy) => (
				<button
					key={policy.value}
					type="button"
					aria-pressed={value === policy.value}
					className={cn(
						'h-6 rounded px-2 text-[12px] transition',
						value === policy.value
							? 'bg-hover-fill-strong text-foreground'
							: 'text-muted-foreground hover:text-foreground'
					)}
					onClick={() => {
						if (value !== policy.value) onChange(policy.value);
					}}
				>
					{policy.label}
				</button>
			))}
		</div>
	);
}

type SecretRow = { name: string; value: string };

function secretRecord(rows: SecretRow[]) {
	return Object.fromEntries(
		rows.flatMap((row) => (row.name.trim() ? [[row.name.trim(), row.value]] : []))
	);
}

export function CustomConnectorForm({
	userId,
	localApi,
	onAdded
}: {
	userId: string;
	localApi: McpApi | null;
	onAdded: (added: AddedConnector, installWindow?: Window | null) => void;
}) {
	const addConnector = useAddMcpConnector(userId, localApi);
	const [type, setType] = useState<'stdio' | 'http'>(localApi ? 'stdio' : 'http');
	const [name, setName] = useState('');
	const [editedId, setEditedId] = useState<string | null>(null);
	const id = editedId ?? integrationSlug(name);
	const [command, setCommand] = useState('');
	const [args, setArgs] = useState('');
	const [url, setUrl] = useState('');
	const [secrets, setSecrets] = useState<SecretRow[]>([]);
	const { pending, error, act } = useConnectorAction<'add'>('the integration');
	const busy = pending !== null;
	const target = type === 'stdio' ? command.trim() : url.trim();

	function submit(event: FormEvent) {
		event.preventDefault();
		const installWindow = remoteUrl(type === 'http' ? url : null) ? openInstallWindow() : undefined;

		void act('add', async () => {
			const added = await closingOnFailure(
				installWindow,
				addConnector({
					id,
					name: name.trim(),
					transport:
						type === 'stdio'
							? {
									type,
									command: command.trim(),
									args: args.split('\n').filter((arg) => arg.trim()),
									env: secretRecord(secrets)
								}
							: { type, url: url.trim(), headers: secretRecord(secrets) }
				})
			);

			onAdded(added, installWindow);
			setName('');
			setEditedId(null);
			setCommand('');
			setArgs('');
			setUrl('');
			setSecrets([]);
		});
	}

	function updateSecret(index: number, change: Partial<SecretRow>) {
		setSecrets((rows) => rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
	}

	const secretKind = type === 'stdio' ? 'variable' : 'header';

	return (
		<ConnectorPanel
			logo={<Plus className="p-[15%]" aria-hidden="true" />}
			name="Custom MCP server"
			description="Add an MCP server by command or URL"
			error={error}
		>
			<form
				className="border-border space-y-3 border-t p-5"
				onSubmit={submit}
				aria-label="Custom integration"
			>
				<div role="group" aria-label="Connection" className="flex gap-1.5">
					{(
						[
							['stdio', 'Command'],
							['http', 'URL']
						] as const
					).map(([value, label]) => (
						<button
							key={value}
							type="button"
							disabled={busy || (value === 'stdio' && !localApi)}
							aria-pressed={type === value}
							className={cn(
								'h-7 rounded-md border px-2.5 text-[12px] transition',
								type === value
									? 'border-foreground/40 bg-hover-fill-strong text-foreground'
									: 'border-border text-muted-foreground hover:text-foreground'
							)}
							onClick={() => setType(value)}
						>
							{label}
						</button>
					))}
				</div>
				<Field label="Name">
					<input
						className={inputClass}
						value={name}
						onChange={(event) => setName(event.currentTarget.value)}
						placeholder="Linear"
						autoComplete="off"
						disabled={busy}
					/>
				</Field>
				<IntegrationIdField value={id} onChange={setEditedId} disabled={busy} />
				{type === 'stdio' ? (
					<>
						<Field label="Command">
							<input
								className={cn(inputClass, 'font-mono')}
								value={command}
								onChange={(event) => setCommand(event.currentTarget.value)}
								placeholder="npx"
								autoComplete="off"
								spellCheck={false}
								disabled={busy}
							/>
						</Field>
						<Field label="Arguments, one per line">
							<textarea
								className={cn(inputClass, 'h-auto py-2 font-mono')}
								rows={3}
								value={args}
								onChange={(event) => setArgs(event.currentTarget.value)}
								placeholder={'-y\n@modelcontextprotocol/server-everything'}
								spellCheck={false}
								disabled={busy}
							/>
						</Field>
					</>
				) : (
					<Field label="URL" hint="Use HTTPS, except for localhost.">
						<input
							className={cn(inputClass, 'font-mono')}
							value={url}
							onChange={(event) => setUrl(event.currentTarget.value)}
							placeholder="http://127.0.0.1:3000/mcp"
							autoComplete="off"
							spellCheck={false}
							disabled={busy}
						/>
					</Field>
				)}
				<fieldset className="space-y-2" disabled={busy}>
					<legend className="text-foreground mb-1.5 text-[12px]">
						{type === 'stdio' ? 'Environment variables' : 'Headers'}
					</legend>
					{secrets.map((row, index) => (
						<div key={index} className="flex gap-2">
							<input
								className={cn(inputClass, 'font-mono')}
								value={row.name}
								onChange={(event) => updateSecret(index, { name: event.currentTarget.value })}
								aria-label={`${secretKind} ${index + 1} name`}
								placeholder={type === 'stdio' ? 'API_KEY' : 'Authorization'}
								autoComplete="off"
								spellCheck={false}
							/>
							<input
								className={cn(inputClass, 'font-mono')}
								type="password"
								value={row.value}
								onChange={(event) => updateSecret(index, { value: event.currentTarget.value })}
								aria-label={`${secretKind} ${index + 1} value`}
								placeholder="Value"
								autoComplete="off"
							/>
							<button
								type="button"
								className="text-muted-foreground hover:text-foreground hover:bg-hover-fill flex size-9 shrink-0 items-center justify-center rounded-lg transition"
								aria-label={`Remove ${secretKind} ${index + 1}`}
								onClick={() => setSecrets((rows) => rows.filter((_, at) => at !== index))}
							>
								<X className="size-3.5" aria-hidden="true" />
							</button>
						</div>
					))}
					<button
						type="button"
						className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-[12px] transition"
						onClick={() => setSecrets((rows) => [...rows, { name: '', value: '' }])}
					>
						<Plus className="size-3.5" aria-hidden="true" />
						Add {secretKind}
					</button>
				</fieldset>
				<div className="flex justify-end">
					<button
						type="submit"
						className={primaryButtonClass}
						disabled={busy || !name.trim() || !validIntegrationId(id) || !target}
					>
						Install
					</button>
				</div>
			</form>
		</ConnectorPanel>
	);
}

export function RequestedConnectorSetup({
	userId,
	localApi,
	connector,
	onConnected
}: {
	userId: string;
	localApi: McpApi | null;
	connector: RequestedMcpConnector;
	onConnected?: () => void;
}) {
	const addConnector = useAddMcpConnector(userId, localApi);
	const remoteServers = useQuery(api.mcpServers.listMine, connector.type === 'http' ? {} : 'skip');
	const [addedConnector, setAddedConnector] = useState<AddedConnector | null>(null);
	const [installWindow, setInstallWindow] = useState<Window | null>();
	const addedRemoteId = addedConnector?.type === 'remote' ? addedConnector.integrationId : null;
	const requestedUrl = connector.type === 'http' ? normalizedMcpUrl(connector.url) : null;

	const remote = remoteServers?.find((server) =>
		addedRemoteId ? server.integrationId === addedRemoteId : server.url === requestedUrl
	);

	const [sawAdded, setSawAdded] = useState(false);

	if (addedRemoteId && remote && !sawAdded) setSawAdded(true);

	// A failed or canceled sign-in removes the server, so the form can install it again.
	if (sawAdded && remoteServers !== undefined && !remote) {
		setSawAdded(false);
		setAddedConnector(null);
		setInstallWindow(undefined);
	}

	const names = secretNames(connector);
	const [values, setValues] = useState<Record<string, string>>({});
	const [id, setId] = useState(() => integrationSlug(connector.name));
	const { pending, error, act } = useConnectorAction<'add'>(connector.name);
	const busy = pending !== null;

	useOnConnected(addedConnector?.type === 'local', onConnected);

	function submit(event: FormEvent) {
		event.preventDefault();
		const secrets = Object.fromEntries(names.map((name) => [name, values[name] ?? '']));

		const opened = remoteUrl(connector.type === 'http' ? connector.url : null)
			? openInstallWindow()
			: undefined;

		void act('add', async () => {
			const added = await closingOnFailure(
				opened,
				addConnector({
					id,
					name: connector.name,
					transport:
						connector.type === 'stdio'
							? { type: 'stdio', command: connector.command, args: connector.args, env: secrets }
							: { type: 'http', url: connector.url, headers: secrets }
				})
			);

			setAddedConnector(added);
			setInstallWindow(opened);
		});
	}

	if (remote) {
		return (
			<RemoteServerPanel
				userId={userId}
				localApi={localApi}
				remote={remote}
				onConnected={onConnected}
				installWindow={installWindow}
			/>
		);
	}

	return (
		<ConnectorPanel
			logo={<McpLogo />}
			name={connector.name}
			description={
				connector.type === 'stdio' ? 'Runs this command on your computer' : 'Remote MCP server'
			}
			error={error}
		>
			<form
				className="border-border space-y-3 border-t p-5"
				onSubmit={submit}
				aria-label={`Add ${connector.name}`}
			>
				{connector.type === 'stdio' ? (
					<pre className="bg-hover-fill/60 text-foreground overflow-x-auto rounded-lg px-3 py-2 font-mono text-[12px] leading-5 break-all whitespace-pre-wrap">
						{commandLine(connector)}
					</pre>
				) : (
					<Field label="URL" mono>
						<input className={cn(inputClass, 'font-mono')} value={connector.url} readOnly />
					</Field>
				)}
				<IntegrationIdField value={id} onChange={setId} disabled={busy} />
				{names.map((name) => (
					<Field key={name} label={name} mono>
						<input
							className={cn(inputClass, 'font-mono')}
							type="password"
							value={values[name] ?? ''}
							onChange={(event) => {
								const { value } = event.currentTarget;
								setValues((current) => ({ ...current, [name]: value }));
							}}
							required
							autoComplete="off"
							disabled={busy}
						/>
					</Field>
				))}
				{names.length > 0 && (
					<p className="text-muted-foreground text-[12px]">The agent never sees these values.</p>
				)}
				<div className="flex justify-end">
					<button
						type="submit"
						className={primaryButtonClass}
						disabled={busy || addedRemoteId !== null || !validIntegrationId(id)}
					>
						Install
					</button>
				</div>
			</form>
		</ConnectorPanel>
	);
}

export function RemoteConnectorSetup({
	userId,
	localApi,
	integrationId,
	onConnected,
	enablement,
	installWindow
}: {
	userId: string;
	localApi: McpApi | null;
	integrationId: string;
	onConnected?: () => void;
	enablement?: ReactNode;
	installWindow?: Window | null;
}) {
	const servers = useQuery(api.mcpServers.listMine, {});
	const remote = servers?.find((server) => server.integrationId === integrationId);

	if (!remote) {
		return (
			<p className="text-muted-foreground text-[13px]">
				{servers === undefined
					? 'Checking integration…'
					: 'This integration was removed. Add it again in Settings → Integrations.'}
			</p>
		);
	}

	return (
		<RemoteServerPanel
			userId={userId}
			localApi={localApi}
			remote={remote}
			onConnected={onConnected}
			enablement={enablement}
			installWindow={installWindow}
		/>
	);
}

async function closingOnFailure<T>(opened: Window | null | undefined, adding: Promise<T>) {
	try {
		return await adding;
	} catch (caught) {
		opened?.close();
		throw caught;
	}
}

/** Whether a URL the user entered reaches a remote server, which may need a sign-in window. */
function remoteUrl(url: string | null) {
	try {
		return url !== null && isRemoteMcpUrl(url.trim());
	} catch {
		return false;
	}
}

function IntegrationIdField({
	value,
	onChange,
	disabled
}: {
	value: string;
	onChange: (id: string) => void;
	disabled: boolean;
}) {
	return (
		<Field label="ID" hint="Lowercase letters, numbers, and dashes.">
			<input
				className={cn(inputClass, 'font-mono')}
				value={value}
				onChange={(event) => onChange(event.currentTarget.value)}
				placeholder="linear"
				aria-invalid={value !== '' && !validIntegrationId(value)}
				autoComplete="off"
				spellCheck={false}
				disabled={disabled}
			/>
		</Field>
	);
}

function Field({
	label,
	hint,
	mono = false,
	children
}: {
	label: string;
	hint?: string;
	mono?: boolean;
	children: ReactNode;
}) {
	return (
		<div className="space-y-1.5">
			<label className="block space-y-1.5">
				<span className={cn('text-foreground block text-[12px]', mono && 'font-mono')}>
					{label}
				</span>
				{children}
			</label>
			{hint && <span className="text-muted-foreground block text-[12px]">{hint}</span>}
		</div>
	);
}
