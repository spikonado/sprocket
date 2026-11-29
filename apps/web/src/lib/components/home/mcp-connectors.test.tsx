import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConvexError } from 'convex/values';
import { getFunctionName, type FunctionArgs } from 'convex/server';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type { IntegrationBundleStatus, McpConnector } from '$lib/types/sprocket';
import { catalogConnector } from '$lib/connectors/catalog';
import { RequestedConnectorSetup, type McpApi } from './mcp-connectors';
import type { RemoteMcpServer } from './mcp-connectors-client';
import SettingsConnectors, { type ConnectorsApi } from './settings-connectors';
import AgentQuestion from './agent-question';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function remoteServer(overrides: Partial<RemoteMcpServer> = {}): RemoteMcpServer {
	return {
		integrationId: 'linear',
		catalogId: undefined,
		name: 'Linear',
		url: 'https://mcp.linear.test/mcp',
		auth: 'oauth',
		headerNames: [],
		status: 'needs_auth',
		policies: [],
		...overrides
	};
}

function localApi(overrides: Partial<ConnectorsApi> = {}): ConnectorsApi {
	const unused = async () => {
		throw new Error('Unexpected integration call.');
	};

	return {
		fetchIntegrationBundles: async () => [],
		installIntegration: unused,
		uninstallIntegration: unused,
		setIntegrationEnabled: unused,
		fetchGitHubStatus: unused,
		updateGitHubSettings: unused,
		signOutGitHub: unused,
		fetchVercelStatus: unused,
		signOutVercel: unused,
		fetchConnectorSignIn: unused,
		startConnectorSignIn: unused,
		cancelConnectorSignIn: unused,
		fetchMcpConnectors: async () => [],
		addMcpConnector: unused,
		removeMcpConnector: unused,
		fetchMcpTools: unused,
		setMcpToolPolicy: unused,
		...overrides
	};
}

function client(servers: RemoteMcpServer[] = []) {
	const convex = new ConvexTestClient();
	convex.registerQuery(api.mcpServers.listMine, servers);
	convex.registerQuery(api.integrations.listMine, []);
	convex.registerMutation(api.integrations.setEnabled, null);

	return convex;
}

function renderConnectors(convex: ConvexTestClient, localApi: ConnectorsApi | null) {
	render(
		<ConvexTestProvider client={convex}>
			<SettingsConnectors userId="user-a" localApi={localApi} />
		</ConvexTestProvider>
	);
}

const yourConnectors = () => within(screen.getByRole('region', { name: 'Installed integrations' }));

function openConnector(name: string) {
	fireEvent.click(yourConnectors().getByRole('button', { name: new RegExp(`^${name}`) }));
}

it.each([
	{ url: 'https://mcp.linear.test/mcp', remote: true },
	{ url: 'http://mcp.linear.test/mcp', remote: true },
	{ url: 'https://127.example.test/mcp', remote: true },
	{ url: 'http://localhost:3000/mcp', remote: false },
	{ url: 'http://127.0.0.2:3000/mcp', remote: false },
	{ url: 'http://127.1:3000/mcp', remote: false },
	{ url: 'http://[::1]:3000/mcp', remote: false }
])('adds $url through the correct credential store', async ({ url, remote }) => {
	const convex = client();
	const addRemote = vi.fn(async () => 'linear');
	convex.handleAction(api.mcpServers.add, addRemote);

	const addLocal = vi.fn<McpApi['addMcpConnector']>(async () => ({
		id: 'linear',
		name: 'Linear',
		transport: { type: 'http', url, headers: ['Authorization'] }
	}));

	const setIntegrationEnabled = vi.fn<ConnectorsApi['setIntegrationEnabled']>(async () => {});

	renderConnectors(convex, localApi({ addMcpConnector: addLocal, setIntegrationEnabled }));
	fireEvent.click(screen.getByRole('button', { name: /^Custom MCP server/ }));
	const form = within(screen.getByRole('form', { name: 'Custom integration' }));
	const urlButton = form.getByRole('button', { name: 'URL' });
	fireEvent.click(urlButton);
	fireEvent.change(form.getByLabelText('Name'), {
		target: { value: 'Linear' }
	});
	fireEvent.change(form.getByLabelText('URL'), { target: { value: url } });
	fireEvent.click(form.getByRole('button', { name: 'Add header' }));
	fireEvent.change(form.getByLabelText('header 1 name'), {
		target: { value: 'Authorization' }
	});
	fireEvent.change(form.getByLabelText('header 1 value'), {
		target: { value: 'Bearer secret' }
	});
	fireEvent.click(form.getByRole('button', { name: 'Add integration' }));

	if (remote) {
		await waitFor(() =>
			expect(addRemote).toHaveBeenCalledWith({
				name: 'Linear',
				url,
				headers: { Authorization: 'Bearer secret' }
			})
		);
		expect(addLocal).not.toHaveBeenCalled();
		await act(async () =>
			convex.registerQuery(api.mcpServers.listMine, [
				remoteServer({ status: 'connected', auth: 'headers', url, headerNames: ['Authorization'] })
			])
		);
		expect(await screen.findByRole('button', { name: 'Remove' })).toBeTruthy();
	} else {
		await waitFor(() =>
			expect(addLocal).toHaveBeenCalledWith('user-a', {
				name: 'Linear',
				transport: {
					type: 'http',
					url,
					headers: { Authorization: 'Bearer secret' }
				}
			})
		);
		expect(addRemote).not.toHaveBeenCalled();
	}

	expect(setIntegrationEnabled).not.toHaveBeenCalled();
});

it('removes remote connections through Convex and local integrations from this computer', async () => {
	const server = remoteServer({ integrationId: 'team-linear', catalogId: 'linear' });
	const convex = client([server]);
	convex.registerQuery(api.integrations.listMine, [{ id: 'remote:team-linear', enabled: true }]);

	const local: McpConnector = {
		id: 'linear',
		name: 'Local Linear',
		transport: { type: 'stdio', command: 'linear-mcp', args: [], env: [] }
	};

	const removeRemote = vi.fn(async () => null);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	let localConnectors = [local];

	const removeLocal = vi.fn<McpApi['removeMcpConnector']>(async () => {
		localConnectors = [];
	});

	const setIntegrationEnabled = vi.fn<ConnectorsApi['setIntegrationEnabled']>(async () => {});

	renderConnectors(
		convex,
		localApi({
			fetchMcpConnectors: async () => localConnectors,
			removeMcpConnector: removeLocal,
			setIntegrationEnabled
		})
	);
	expect(await yourConnectors().findByText('Local Linear')).toBeTruthy();
	expect(yourConnectors().getByText('Linear')).toBeTruthy();
	expect(yourConnectors().getByRole('button', { name: 'Connect' })).toBeTruthy();

	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(yourConnectors().getAllByRole('button', { name: 'Remove' })).toHaveLength(2);

	const remoteRow = within(
		yourConnectors()
			.getByRole('button', { name: /^Linear/ })
			.closest('li')!
	);

	fireEvent.click(remoteRow.getByRole('switch', { name: 'Enable Linear' }));
	await waitFor(() =>
		expect(setIntegrationEnabled).toHaveBeenCalledWith('user-a', 'remote:team-linear', false)
	);
	fireEvent.click(remoteRow.getByRole('button', { name: 'Remove' }));
	await waitFor(() => expect(removeRemote).toHaveBeenCalledWith({ integrationId: 'team-linear' }));
	expect(removeLocal).not.toHaveBeenCalled();
	await act(async () => convex.registerQuery(api.mcpServers.listMine, []));
	expect(await yourConnectors().findByText('Local Linear')).toBeTruthy();
	expect(yourConnectors().queryByText('Linear')).toBeNull();
	fireEvent.click(yourConnectors().getByRole('button', { name: 'Remove' }));
	await waitFor(() => expect(removeLocal).toHaveBeenCalledWith('user-a', local.id));
	await waitFor(() => expect(yourConnectors().queryByText('Local Linear')).toBeNull());
	expect(setIntegrationEnabled).toHaveBeenCalledExactlyOnceWith(
		'user-a',
		'remote:team-linear',
		false
	);
});

it('loads canonical remote tool IDs and saves account policies reactively', async () => {
	const server = remoteServer({
		status: 'connected',
		policies: [{ tool: 'create_issue', policy: 'disabled' }]
	});

	const convex = client([server]);
	convex.registerMutation(api.mcpServers.setPolicy, null);
	const mutation = vi.spyOn(convex, 'mutation');

	const fetchMcpTools = vi.fn<McpApi['fetchMcpTools']>(async () => [
		{
			name: 'create_issue',
			readOnly: false,
			destructive: false,
			policy: 'ask'
		}
	]);

	renderConnectors(convex, localApi({ fetchMcpTools }));
	openConnector('Linear');
	const control = within(await screen.findByRole('group', { name: 'create_issue permission' }));
	expect(fetchMcpTools).toHaveBeenCalledWith('user-a', 'remote:linear');
	expect(control.getByRole('button', { name: 'Disabled' }).getAttribute('aria-pressed')).toBe(
		'true'
	);
	fireEvent.click(control.getByRole('button', { name: 'Enabled' }));
	await waitFor(() =>
		expect(mutation).toHaveBeenCalledWith(
			api.mcpServers.setPolicy,
			{
				integrationId: 'linear',
				tool: 'create_issue',
				policy: 'enabled'
			},
			expect.anything()
		)
	);
	expect(control.getByRole('button', { name: 'Enabled' }).getAttribute('aria-pressed')).toBe(
		'true'
	);
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [
			{ ...server, policies: [{ tool: 'create_issue', policy: 'ask' }] }
		])
	);
	expect(control.getByRole('button', { name: 'Ask' }).getAttribute('aria-pressed')).toBe('true');
});

it('asks for an OAuth client and answers a remote request only after authorization', async () => {
	const convex = client();
	const server = remoteServer();
	const addRemote = vi.fn(async () => 'linear');
	convex.handleAction(api.mcpServers.add, addRemote);

	const startOAuth = vi
		.fn<
			(
				args: FunctionArgs<typeof api.mcpServers.startOAuth>
			) => Promise<{ authorizationUrl: string }>
		>()
		.mockRejectedValueOnce(
			new ConvexError({
				code: 'client_required',
				message: 'Register an OAuth client with Linear.'
			})
		)
		.mockResolvedValue({
			authorizationUrl: 'https://auth.linear.test/authorize'
		});

	convex.handleAction(api.mcpServers.startOAuth, startOAuth);
	const openExternal = vi.fn(async () => {});
	vi.stubGlobal('sprocketDesktopBridge', { openExternal });
	const onConnected = vi.fn();

	render(
		<ConvexTestProvider client={convex}>
			<RequestedConnectorSetup
				userId="user-a"
				localApi={null}
				connector={{
					type: 'http',
					name: 'Linear',
					url: server.url,
					headers: []
				}}
				onConnected={onConnected}
			/>
		</ConvexTestProvider>
	);
	const setup = within(screen.getByRole('form', { name: 'Add Linear' }));
	fireEvent.click(setup.getByRole('button', { name: 'Add integration' }));
	await waitFor(() =>
		expect(addRemote).toHaveBeenCalledWith({
			name: 'Linear',
			url: server.url,
			headers: {}
		})
	);
	expect(onConnected).not.toHaveBeenCalled();
	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	expect(await screen.findByText('Register an OAuth client with Linear.')).toBeTruthy();
	fireEvent.change(screen.getByLabelText('Client ID'), {
		target: { value: 'my-client' }
	});
	fireEvent.change(screen.getByLabelText('Client secret (optional)'), {
		target: { value: 'my-secret' }
	});
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	await waitFor(() =>
		expect(openExternal).toHaveBeenCalledWith('https://auth.linear.test/authorize')
	);
	expect(startOAuth).toHaveBeenLastCalledWith({
		integrationId: 'linear',
		client: { clientId: 'my-client', clientSecret: 'my-secret' }
	});
	expect(onConnected).not.toHaveBeenCalled();
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(onConnected).toHaveBeenCalledTimes(1);
});

it('opens a browser popup before starting OAuth and follows the returned authorization URL', async () => {
	const convex = client([remoteServer()]);
	const replace = vi.fn();
	const close = vi.fn();
	const loginWindow = { location: { replace }, close, opener: window };
	vi.stubGlobal('sprocketDesktopBridge', undefined);
	const open = vi.fn(() => loginWindow);
	vi.stubGlobal('open', open);
	convex.handleAction(api.mcpServers.startOAuth, async () => {
		expect(open).toHaveBeenCalledWith('about:blank', '_blank');
		expect(loginWindow.opener).toBeNull();

		return { authorizationUrl: 'https://auth.linear.test/authorize' };
	});
	renderConnectors(convex, null);
	openConnector('Linear');
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	await waitFor(() => expect(replace).toHaveBeenCalledWith('https://auth.linear.test/authorize'));
	expect(screen.getByText(/Finish connecting in your browser/)).toBeTruthy();
});

it('reuses a connected server by normalized URL when its request card is reopened', async () => {
	const server = remoteServer({ status: 'connected' });
	const convex = client([server]);
	const onConnected = vi.fn();
	const addRemote = vi.fn(async () => 'linear-2');
	convex.handleAction(api.mcpServers.add, addRemote);

	render(
		<ConvexTestProvider client={convex}>
			<RequestedConnectorSetup
				userId="user-a"
				localApi={null}
				connector={{
					type: 'http',
					name: 'Linear',
					url: ' HTTPS://MCP.LINEAR.TEST:443/./mcp#request ',
					headers: []
				}}
				onConnected={onConnected}
			/>
		</ConvexTestProvider>
	);
	await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
	expect(addRemote).not.toHaveBeenCalled();
});

it.each([true, false])('enables before reconnecting (local API: %s)', async (useLocalApi) => {
	const server = remoteServer({ integrationId: 'team-linear', catalogId: 'linear' });
	const convex = client([server]);
	convex.registerQuery(api.integrations.listMine, [{ id: 'remote:team-linear', enabled: false }]);
	const enabled = Promise.withResolvers<void>();

	const setIntegrationEnabled = vi
		.fn<ConnectorsApi['setIntegrationEnabled']>()
		.mockRejectedValueOnce(new Error('Could not enable integration.'))
		.mockImplementation(async () => enabled.promise);

	convex.registerMutation(
		api.integrations.setEnabled,
		enabled.promise.then(() => null)
	);
	const mutation = vi.spyOn(convex, 'mutation');

	if (!useLocalApi) mutation.mockRejectedValueOnce(new Error('Could not enable integration.'));
	const onAnswer = vi.fn();

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.linear.test/authorize'
	}));

	convex.handleAction(api.mcpServers.startOAuth, startOAuth);
	vi.stubGlobal('sprocketDesktopBridge', {
		openExternal: vi.fn(async () => {})
	});

	render(
		<ConvexTestProvider client={convex}>
			<AgentQuestion
				question="Reconnect Linear"
				options={[{ id: 'connected', label: 'Connected' }]}
				detail={{
					type: 'connector',
					connector: { type: 'known', id: 'remote:team-linear' }
				}}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={onAnswer}
				connectorSetup={{
					userId: 'user-a',
					localApi: useLocalApi ? localApi({ setIntegrationEnabled }) : null
				}}
			/>
		</ConvexTestProvider>
	);
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	expect(await screen.findByText('Could not enable integration.')).toBeTruthy();
	expect(startOAuth).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	await waitFor(() => {
		if (useLocalApi) {
			expect(setIntegrationEnabled).toHaveBeenCalledTimes(2);
			expect(setIntegrationEnabled).toHaveBeenLastCalledWith('user-a', 'remote:team-linear', true);
		} else {
			expect(mutation).toHaveBeenCalledTimes(2);
			expect(mutation).toHaveBeenLastCalledWith(
				api.integrations.setEnabled,
				{ id: 'remote:team-linear', enabled: true },
				expect.anything()
			);
		}
	});
	expect(startOAuth).not.toHaveBeenCalled();
	await act(async () => {
		enabled.resolve();
		convex.registerQuery(api.integrations.listMine, [{ id: 'remote:team-linear', enabled: true }]);
	});
	await waitFor(() => expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'team-linear' }));
	expect(onAnswer).not.toHaveBeenCalled();
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(onAnswer).toHaveBeenCalledWith('connected');
});

it.each([
	{ id: 'github', state: 'notInstalled' },
	{ id: 'github', state: 'failed' },
	{ id: 'vercel', state: 'notInstalled' },
	{ id: 'vercel', state: 'failed' }
] as const)('installs requested $id software from $state before sign-in', async ({ id, state }) => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const convex = client();
	const enabled = Promise.withResolvers<void>();

	const setIntegrationEnabled = vi
		.fn<ConnectorsApi['setIntegrationEnabled']>()
		.mockRejectedValueOnce(new Error('Account unavailable.'))
		.mockReturnValueOnce(enabled.promise);

	let bundle: IntegrationBundleStatus = {
		id,
		name: id,
		description: '',
		components: [],
		enabled: false,
		state,
		error: state === 'failed' ? 'Download failed.' : null,
		updateAvailable: false,
		version: null
	};

	const installIntegration = vi.fn<ConnectorsApi['installIntegration']>(async () => ({
		...bundle,
		state: 'installing',
		error: null
	}));

	render(
		<ConvexTestProvider client={convex}>
			<AgentQuestion
				question="Set up integration"
				options={[]}
				detail={{ type: 'connector', connector: { type: 'known', id } }}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={vi.fn()}
				connectorSetup={{
					userId: 'user-a',
					localApi: localApi({
						fetchIntegrationBundles: async () => [bundle],
						setIntegrationEnabled,
						installIntegration,
						fetchGitHubStatus: async () => ({
							install: { state: 'installed' },
							enabled: true,
							cliVersion: '2.81',
							hosts: []
						}),
						fetchVercelStatus: async () => ({
							install: { state: 'installed' },
							version: '50.1',
							account: { state: 'signedOut' }
						})
					})
				}}
			/>
		</ConvexTestProvider>
	);
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));

	if (state === 'failed') expect(await screen.findByText('Download failed.')).toBeTruthy();
	fireEvent.click(install);
	await screen.findByText('Account unavailable.');
	expect(installIntegration).not.toHaveBeenCalled();
	fireEvent.click(install);
	expect(setIntegrationEnabled).toHaveBeenLastCalledWith('user-a', id, true);
	expect(installIntegration).not.toHaveBeenCalled();
	await act(async () => enabled.resolve());
	expect(installIntegration).toHaveBeenCalledExactlyOnceWith('user-a', id);
	expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveProperty(
		'disabled',
		true
	);
	bundle = { ...bundle, state: 'needsAuth', error: null };
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(
		await screen.findByRole('button', {
			name: id === 'github' ? 'Add a GitHub Enterprise host' : 'Sign in'
		})
	).toHaveProperty('disabled', false);
});

it.each(['github', 'vercel', 'kicad', 'remote:team-linear', 'linear'])(
	'waits for explicit account enablement before completing a ready %s request',
	async (id) => {
		const preferenceId = id === 'linear' ? 'remote:team-linear' : id;

		const server = remoteServer({
			integrationId: 'team-linear',
			catalogId: 'linear',
			status: 'connected'
		});

		const convex = client([server]);
		convex.registerQuery(api.integrations.listMine, [{ id: preferenceId, enabled: false }]);
		const saved = Promise.withResolvers<void>();

		const setIntegrationEnabled = vi
			.fn<ConnectorsApi['setIntegrationEnabled']>()
			.mockRejectedValueOnce(new Error('Account unavailable.'))
			.mockImplementation(async () => saved.promise);

		const bundle: IntegrationBundleStatus = {
			id,
			name: id,
			description: 'Design PCBs',
			components: [],
			enabled: false,
			state: 'ready',
			error: null,
			updateAvailable: false,
			version: '10.0'
		};

		const onAnswer = vi.fn();

		render(
			<ConvexTestProvider client={convex}>
				<AgentQuestion
					question="Set up integration"
					options={[{ id: 'connected', label: 'Connected' }]}
					detail={{ type: 'connector', connector: { type: 'known', id } }}
					runEnded={false}
					selectedOptionId={null}
					onToggleOption={vi.fn()}
					onAnswer={onAnswer}
					connectorSetup={{
						userId: 'user-a',
						localApi: localApi({
							setIntegrationEnabled,
							fetchIntegrationBundles: async () => [bundle],
							fetchGitHubStatus: async () => ({
								install: { state: 'installed' },
								enabled: true,
								cliVersion: '2.81',
								hosts: [
									{
										host: 'github.com',
										enabled: true,
										source: 'gitHubCli',
										login: 'robot',
										problem: null
									}
								]
							}),
							fetchVercelStatus: async () => ({
								install: { state: 'installed' },
								version: '50.1',
								account: { state: 'signedIn', login: 'robot', source: 'cli' }
							}),
							signOutVercel: async () => ({
								install: { state: 'installed' },
								version: '50.1',
								account: { state: 'signedOut' }
							}),
							fetchMcpTools: async () => []
						})
					}}
				/>
			</ConvexTestProvider>
		);
		await screen.findByRole('button', { name: 'Enable for your account' });
		expect(onAnswer).not.toHaveBeenCalled();
		expect(setIntegrationEnabled).not.toHaveBeenCalled();

		if (id === 'linear' || id === 'remote:team-linear') {
			await act(async () => convex.registerQuery(api.mcpServers.listMine, []));
			expect(onAnswer).not.toHaveBeenCalled();
			await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
		}

		if (id === 'vercel') {
			fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
			await screen.findByRole('button', { name: 'Sign in' });
		}

		fireEvent.click(screen.getByRole('button', { name: 'Enable for your account' }));
		expect(await screen.findByText('Account unavailable.')).toBeTruthy();
		expect(onAnswer).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Enable for your account' }));
		expect(setIntegrationEnabled).toHaveBeenLastCalledWith('user-a', preferenceId, true);
		await act(async () =>
			convex.registerQuery(api.integrations.listMine, [{ id: preferenceId, enabled: true }])
		);
		expect(onAnswer).not.toHaveBeenCalled();
		await act(async () => saved.resolve());

		if (id === 'vercel') {
			expect(onAnswer).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
			await screen.findByRole('button', { name: 'Sign out' });
		}

		expect(onAnswer).toHaveBeenCalledExactlyOnceWith('connected');
	}
);

it.each(['catalog', 'http'])(
	'waits for remote identity to load before completing a ready %s request',
	async (kind) => {
		const server = remoteServer({
			integrationId: 'team-linear',
			catalogId: 'linear',
			status: 'connected'
		});

		const convex = client([server]);
		convex.registerQuery(api.integrations.listMine, [{ id: 'remote:team-linear', enabled: false }]);
		let loading = false;
		const watchQuery = convex.watchQuery.bind(convex);

		vi.spyOn(convex, 'watchQuery').mockImplementation((query, ...args) => {
			const watch = watchQuery(query, args[0], args[1]);

			return {
				...watch,
				localQueryResult: () =>
					loading && getFunctionName(query) === getFunctionName(api.mcpServers.listMine)
						? undefined
						: watch.localQueryResult()
			};
		});
		const onAnswer = vi.fn();

		render(
			<ConvexTestProvider client={convex}>
				<AgentQuestion
					question="Set up integration"
					options={[]}
					detail={{
						type: 'connector',
						connector:
							kind === 'catalog'
								? { type: 'known', id: 'linear' }
								: { type: 'http', name: 'Linear', url: server.url, headers: [] }
					}}
					runEnded={false}
					selectedOptionId={null}
					onToggleOption={vi.fn()}
					onAnswer={onAnswer}
					connectorSetup={{ userId: 'user-a', localApi: null }}
				/>
			</ConvexTestProvider>
		);
		await screen.findByRole('button', { name: 'Enable for your account' });
		loading = true;
		await act(async () => {
			convex.registerQuery(api.mcpServers.listMine, [server]);
			convex.registerQuery(api.integrations.listMine, [
				{ id: 'remote:team-linear', enabled: true }
			]);
		});
		expect(onAnswer).not.toHaveBeenCalled();
		loading = false;
		await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
		expect(onAnswer).toHaveBeenCalledExactlyOnceWith('connected');
	}
);

it('connects a catalog entry in one click and keeps OAuth client input after the server syncs', async () => {
	const entry = catalogConnector('linear');

	if (!entry) throw new Error('Missing catalog entry.');
	const convex = client();
	const server = remoteServer({ integrationId: 'linear-2', catalogId: entry.id, url: entry.url });
	const replace = vi.fn();
	const close = vi.fn();
	const open = vi.fn(() => ({ location: { replace }, close, opener: window }));
	vi.stubGlobal('open', open);
	vi.stubGlobal('sprocketDesktopBridge', undefined);

	const addRemote = vi.fn(async () => {
		expect(open).toHaveBeenCalledWith('about:blank', '_blank');

		return server.integrationId;
	});

	convex.handleAction(api.mcpServers.add, addRemote);

	const startOAuth = vi
		.fn<
			(
				args: FunctionArgs<typeof api.mcpServers.startOAuth>
			) => Promise<{ authorizationUrl: string }>
		>()
		.mockRejectedValueOnce(
			new ConvexError({ code: 'client_required', message: 'Enter your client ID.' })
		)
		.mockResolvedValue({ authorizationUrl: 'https://auth.linear.test/authorize' });

	convex.handleAction(api.mcpServers.startOAuth, startOAuth);

	renderConnectors(convex, null);
	fireEvent.change(screen.getByRole('searchbox', { name: 'Search integrations' }), {
		target: { value: entry.name }
	});
	fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${entry.name}`) }));
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	await waitFor(() => expect(addRemote).toHaveBeenCalledTimes(1));
	expect(startOAuth).not.toHaveBeenCalled();
	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	expect(await screen.findByLabelText('Client ID')).toBeTruthy();
	expect(addRemote).toHaveBeenCalledWith({ name: entry.name, url: entry.url, catalogId: entry.id });
	expect(startOAuth).toHaveBeenCalledWith({ integrationId: server.integrationId });
	expect(screen.getAllByText(entry.name)).toHaveLength(1);
	fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'my-client' } });
	fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
	await waitFor(() => expect(replace).toHaveBeenCalledWith('https://auth.linear.test/authorize'));
	expect(addRemote).toHaveBeenCalledTimes(1);

	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
	await act(async () =>
		fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }))
	);
	expect(yourConnectors().getByText(entry.name)).toBeTruthy();
	expect(
		within(screen.getByRole('list', { name: 'Available integrations' })).queryByText(entry.name)
	).toBeNull();
});

it.each(['oauth', 'none'] as const)(
	'settles a catalog request after its %s connection completes',
	async (auth) => {
		const entry = catalogConnector('linear');

		if (!entry) throw new Error('Missing catalog entry.');

		const server = remoteServer({
			integrationId: 'team-linear',
			catalogId: entry.id,
			url: entry.url,
			auth,
			status: auth === 'none' ? 'connected' : 'needs_auth'
		});

		const convex = client();
		const onAnswer = vi.fn();

		const addRemote = vi.fn(async () => server.integrationId);

		convex.handleAction(api.mcpServers.add, addRemote);

		const startOAuth = vi.fn(async () => ({
			authorizationUrl: 'https://auth.linear.test/authorize'
		}));

		convex.handleAction(api.mcpServers.startOAuth, startOAuth);
		vi.stubGlobal('sprocketDesktopBridge', { openExternal: vi.fn(async () => {}) });

		render(
			<ConvexTestProvider client={convex}>
				<AgentQuestion
					question="Connect Linear"
					options={[{ id: 'connected', label: 'Connected' }]}
					detail={{
						type: 'connector',
						connector: { type: 'known', id: entry.id }
					}}
					runEnded={false}
					selectedOptionId={null}
					onToggleOption={vi.fn()}
					onAnswer={onAnswer}
					connectorSetup={{ userId: 'user-a', localApi: null }}
				/>
			</ConvexTestProvider>
		);
		fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
		await waitFor(() => expect(addRemote).toHaveBeenCalledTimes(1));
		await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));

		if (auth === 'oauth') {
			await waitFor(() =>
				expect(startOAuth).toHaveBeenCalledWith({ integrationId: server.integrationId })
			);
			expect(onAnswer).not.toHaveBeenCalled();
			await act(async () =>
				convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
			);
		}

		await waitFor(() => expect(onAnswer).toHaveBeenCalledWith('connected'));
	}
);
