import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConvexError } from 'convex/values';
import { getFunctionName, type FunctionArgs } from 'convex/server';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	IntegrationSetup,
	McpConnector
} from '$lib/types/sprocket';
import { remoteMcpIntegration } from '../../../../../../integrations/catalog';
import { RequestedConnectorSetup, type McpApi } from './mcp-connectors';
import { waitForMcpAuthorization, type RemoteMcpServer } from './mcp-connectors-client';
import { reserveSignInBrowser } from './sign-in-browser';
import SettingsConnectors, { type ConnectorsApi } from './settings-connectors';
import AgentQuestion from './agent-question';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function remoteServer(overrides: Partial<RemoteMcpServer> = {}): RemoteMcpServer {
	return {
		integrationId: 'custom:linear',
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
		startIntegrationSetup: unused,
		fetchIntegrationSetup: async () => null,
		completeIntegrationSetup: unused,
		cancelIntegrationSetup: unused,
		submitIntegrationSetupInput: unused,
		uninstallIntegration: unused,
		fetchGitHubStatus: unused,
		updateGitHubSettings: unused,
		fetchVercelStatus: unused,
		fetchConnectorSignIn: async () => ({ state: 'idle' }),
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
	convex.handleAction(api.mcpServers.remove, async () => null);

	return convex;
}

function stubPopup() {
	const popup = {
		closed: false,
		close: vi.fn(),
		location: { replace: vi.fn() },
		opener: window
	};

	vi.stubGlobal('sprocketDesktopBridge', undefined);
	vi.stubGlobal(
		'open',
		vi.fn(() => popup)
	);

	return popup;
}

function stubDesktop() {
	const openExternal = vi.fn(async () => {});
	vi.stubGlobal('sprocketDesktopBridge', { openExternal });

	return openExternal;
}

it.each(['complete', 'cancel'] as const)(
	'lets Stripe authorization %s after COOP detaches its popup',
	async (outcome) => {
		vi.useFakeTimers();
		const popup = stubPopup();
		const browser = reserveSignInBrowser();
		const url = 'https://access.stripe.com/stripecli/oauth2/device?user_code=XXXX-XXXX';
		await browser.openSignIn(url);
		expect(popup.location.replace).toHaveBeenCalledWith(url);
		expect(browser.window).toBeNull();
		popup.closed = true;
		await browser.openSignIn(url);
		expect(window.open).toHaveBeenCalledTimes(1);
		expect(browser.window).toBeNull();
		const oauthPopup = { ...popup, closed: false };
		vi.stubGlobal(
			'open',
			vi.fn(() => oauthPopup)
		);
		const authorizationUrl = 'https://dashboard.stripe.com/oauth/authorize';
		await browser.openSignIn(authorizationUrl);
		expect(window.open).toHaveBeenLastCalledWith(authorizationUrl, '_blank');
		expect(browser.window).toBeNull();
		const server = remoteServer({ integrationId: 'built-in:stripe' });
		const convex = client([server]);
		const controller = new AbortController();
		const settled = vi.fn();

		const authorization = waitForMcpAuthorization(
			convex,
			server.integrationId,
			browser.window,
			controller.signal
		).then(
			() => settled('connected'),
			(error: Error) => settled(error.message)
		);

		oauthPopup.closed = true;
		await vi.advanceTimersByTimeAsync(1000);
		expect(settled).not.toHaveBeenCalled();

		if (outcome === 'complete') {
			convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }]);
		} else {
			controller.abort();
		}

		await authorization;
		expect(settled).toHaveBeenCalledWith(
			outcome === 'complete' ? 'connected' : 'Sign-in was canceled.'
		);
	}
);

function handleSetEnabled(convex: ConvexTestClient) {
	const setEnabled = vi.fn<(preference: IntegrationPreference) => Promise<null>>(async () => null);
	convex.handleMutation(api.integrations.setEnabled, setEnabled);

	return setEnabled;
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

	if (remote) stubPopup();
	const addRemote = vi.fn(async () => null);
	convex.handleAction(api.mcpServers.add, addRemote);

	const addLocal = vi.fn<McpApi['addMcpConnector']>(async () => ({
		id: 'custom:local:team-linear',
		name: 'Team Linear',
		transport: { type: 'http', url, headers: ['Authorization'] }
	}));

	const setEnabled = handleSetEnabled(convex);
	renderConnectors(convex, localApi({ addMcpConnector: addLocal }));
	fireEvent.click(screen.getByRole('button', { name: /^Custom MCP server/ }));
	const form = within(screen.getByRole('form', { name: 'Custom integration' }));
	const urlButton = form.getByRole('button', { name: 'URL' });
	fireEvent.click(urlButton);
	fireEvent.change(form.getByLabelText('Name'), {
		target: { value: 'Team Linear' }
	});
	fireEvent.change(form.getByLabelText('URL'), { target: { value: url } });
	fireEvent.click(form.getByRole('button', { name: 'Add header' }));
	fireEvent.change(form.getByLabelText('header 1 name'), {
		target: { value: 'Authorization' }
	});
	fireEvent.change(form.getByLabelText('header 1 value'), {
		target: { value: 'Bearer secret' }
	});
	fireEvent.click(form.getByRole('button', { name: 'Install' }));

	if (remote) {
		await waitFor(() =>
			expect(addRemote).toHaveBeenCalledWith({
				integrationId: 'custom:team-linear',
				name: 'Team Linear',
				url,
				headers: { Authorization: 'Bearer secret' }
			})
		);
		expect(addLocal).not.toHaveBeenCalled();
		await act(async () =>
			convex.registerQuery(api.mcpServers.listMine, [
				remoteServer({
					integrationId: 'custom:team-linear',
					name: 'Team Linear',
					status: 'connected',
					auth: 'headers',
					url,
					headerNames: ['Authorization']
				})
			])
		);
		expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
		expect(setEnabled).toHaveBeenCalledWith({ id: 'custom:team-linear', enabled: true });
		expect(addRemote.mock.invocationCallOrder[0]).toBeLessThan(
			setEnabled.mock.invocationCallOrder[0]
		);
	} else {
		await waitFor(() =>
			expect(addLocal).toHaveBeenCalledWith('user-a', {
				id: 'team-linear',
				name: 'Team Linear',
				transport: {
					type: 'http',
					url,
					headers: { Authorization: 'Bearer secret' }
				}
			})
		);
		expect(addRemote).not.toHaveBeenCalled();
		expect(setEnabled).not.toHaveBeenCalled();
	}
});

it('removes remote connections through Convex and local integrations from this computer', async () => {
	const server = remoteServer({ integrationId: 'built-in:linear', name: undefined });
	const convex = client([server]);
	convex.registerQuery(api.integrations.listMine, [{ id: 'built-in:linear', enabled: true }]);

	const local: McpConnector = {
		id: 'custom:local:linear',
		name: 'Local Linear',
		transport: { type: 'stdio', command: 'linear-mcp', args: [], env: [] }
	};

	const removeRemote = vi.fn(async () => null);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	let localConnectors = [local];

	const removeLocal = vi.fn<McpApi['removeMcpConnector']>(async () => {
		localConnectors = [];
	});

	const setEnabled = handleSetEnabled(convex);

	renderConnectors(
		convex,
		localApi({
			fetchMcpConnectors: async () => localConnectors,
			removeMcpConnector: removeLocal
		})
	);
	expect(await yourConnectors().findByText('Local Linear')).toBeTruthy();
	expect(yourConnectors().getByText('Linear')).toBeTruthy();
	expect(yourConnectors().queryByRole('button', { name: 'Sign in' })).toBeNull();
	expect(yourConnectors().getAllByRole('button', { name: 'Uninstall' })).toHaveLength(2);

	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(yourConnectors().getAllByRole('button', { name: 'Uninstall' })).toHaveLength(2);

	const remoteRow = within(
		yourConnectors()
			.getByRole('button', { name: /^Linear/ })
			.closest('li')!
	);

	fireEvent.click(remoteRow.getByRole('switch', { name: 'Enable Linear' }));
	await waitFor(() =>
		expect(setEnabled).toHaveBeenCalledWith({ id: 'built-in:linear', enabled: false })
	);
	fireEvent.click(remoteRow.getByRole('button', { name: 'Uninstall' }));
	await waitFor(() =>
		expect(removeRemote).toHaveBeenCalledWith({ integrationId: 'built-in:linear' })
	);
	expect(removeLocal).not.toHaveBeenCalled();
	await act(async () => convex.registerQuery(api.mcpServers.listMine, []));
	expect(await yourConnectors().findByText('Local Linear')).toBeTruthy();
	expect(yourConnectors().queryByText('Linear')).toBeNull();
	fireEvent.click(yourConnectors().getByRole('button', { name: 'Uninstall' }));
	await waitFor(() => expect(removeLocal).toHaveBeenCalledWith('user-a', local.id));
	await waitFor(() => expect(yourConnectors().queryByText('Local Linear')).toBeNull());
	expect(setEnabled.mock.calls).toEqual([
		[{ id: 'built-in:linear', enabled: false }],
		[{ id: 'custom:local:linear', enabled: true }]
	]);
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
	expect(fetchMcpTools).toHaveBeenCalledWith('user-a', 'custom:linear');
	expect(control.getByRole('button', { name: 'Disabled' }).getAttribute('aria-pressed')).toBe(
		'true'
	);
	fireEvent.click(control.getByRole('button', { name: 'Enabled' }));
	await waitFor(() =>
		expect(mutation).toHaveBeenCalledWith(
			api.mcpServers.setPolicy,
			{
				integrationId: 'custom:linear',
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
	const addRemote = vi.fn(async () => null);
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
	fireEvent.click(setup.getByRole('button', { name: 'Install' }));
	await waitFor(() =>
		expect(addRemote).toHaveBeenCalledWith({
			integrationId: 'custom:linear',
			name: 'Linear',
			url: server.url,
			headers: {}
		})
	);
	expect(onConnected).not.toHaveBeenCalled();
	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	expect(await screen.findByLabelText('Client ID')).toBeTruthy();
	fireEvent.change(screen.getByLabelText('Client ID'), {
		target: { value: 'my-client' }
	});
	fireEvent.change(screen.getByLabelText('Client secret (optional)'), {
		target: { value: 'my-secret' }
	});
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() =>
		expect(openExternal).toHaveBeenCalledWith('https://auth.linear.test/authorize')
	);
	expect(startOAuth).toHaveBeenLastCalledWith({
		integrationId: 'custom:linear',
		client: { clientId: 'my-client', clientSecret: 'my-secret' }
	});
	expect(onConnected).not.toHaveBeenCalled();
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(onConnected).toHaveBeenCalledTimes(1);
});

it('opens a browser popup before starting OAuth and follows the returned authorization URL', async () => {
	const entry = remoteMcpIntegration('built-in:linear');

	if (!entry) throw new Error('Missing catalog entry.');

	const server = remoteServer({
		integrationId: entry.integrationId,
		name: undefined,
		url: entry.url
	});

	const convex = client();
	const replace = vi.fn();
	const close = vi.fn();
	const loginWindow = { location: { replace }, close, opener: window };
	vi.stubGlobal('sprocketDesktopBridge', undefined);
	const open = vi.fn(() => loginWindow);
	vi.stubGlobal('open', open);

	const addRemote = vi.fn(async () => {
		convex.registerQuery(api.mcpServers.listMine, [server]);

		return null;
	});

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.startOAuth, async () => {
		expect(open).toHaveBeenCalledWith('about:blank', '_blank');
		expect(loginWindow.opener).toBeNull();

		return { authorizationUrl: 'https://auth.linear.test/authorize' };
	});
	renderConnectors(convex, null);
	fireEvent.change(screen.getByRole('searchbox', { name: 'Search integrations' }), {
		target: { value: entry.name }
	});
	fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${entry.name}`) }));
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() => expect(replace).toHaveBeenCalledWith('https://auth.linear.test/authorize'));
	expect(addRemote).toHaveBeenCalledWith({ integrationId: entry.integrationId });
	expect(screen.getByText(/Finish connecting in your browser/)).toBeTruthy();
});

it('rolls back a custom remote server when its OAuth window is closed', async () => {
	const convex = client();
	const popup = stubPopup();

	const server = remoteServer({
		integrationId: 'custom:team-linear',
		name: 'Team Linear',
		status: 'needs_auth'
	});

	const addRemote = vi.fn(async () => {
		convex.registerQuery(api.mcpServers.listMine, [server]);

		return null;
	});

	const removeRemote = vi.fn(async () => {
		convex.registerQuery(api.mcpServers.listMine, []);

		return null;
	});

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.linear.test/authorize'
	}));

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	convex.handleAction(api.mcpServers.startOAuth, startOAuth);
	renderConnectors(
		convex,
		localApi({
			addMcpConnector: vi.fn(async () => {
				throw new Error('A remote URL should not be stored on this computer.');
			})
		})
	);
	fireEvent.click(screen.getByRole('button', { name: /^Custom MCP server/ }));
	const form = within(screen.getByRole('form', { name: 'Custom integration' }));
	fireEvent.click(form.getByRole('button', { name: 'URL' }));
	fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Team Linear' } });
	fireEvent.change(form.getByLabelText('URL'), {
		target: { value: 'https://mcp.linear.test/mcp' }
	});
	fireEvent.click(form.getByRole('button', { name: 'Install' }));

	await waitFor(() =>
		expect(addRemote).toHaveBeenCalledWith({
			integrationId: 'custom:team-linear',
			name: 'Team Linear',
			url: 'https://mcp.linear.test/mcp',
			headers: {}
		})
	);
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'custom:team-linear' })
	);
	expect(addRemote.mock.invocationCallOrder[0]).toBeLessThan(
		startOAuth.mock.invocationCallOrder[0]
	);
	expect(popup.location.replace).toHaveBeenCalledWith('https://auth.linear.test/authorize');
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

	popup.closed = true;
	await waitFor(() =>
		expect(removeRemote).toHaveBeenCalledWith({ integrationId: 'custom:team-linear' })
	);
	expect(screen.getByRole('alert').textContent).toContain('Sign-in was canceled.');
	expect(screen.queryByRole('button', { name: 'Uninstall' })).toBeNull();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

it('reuses a connected server by normalized URL when its request card is reopened', async () => {
	const server = remoteServer({ status: 'connected' });
	const convex = client([server]);
	const onConnected = vi.fn();
	const addRemote = vi.fn(async () => null);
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

it('enables before reconnecting', async () => {
	const server = remoteServer({ integrationId: 'custom:team-linear' });
	const convex = client([server]);
	convex.registerQuery(api.integrations.listMine, [{ id: 'custom:team-linear', enabled: false }]);
	const enabled = Promise.withResolvers<void>();
	const setEnabled = handleSetEnabled(convex);

	setEnabled
		.mockRejectedValueOnce(new Error('Could not enable integration.'))
		.mockReturnValueOnce(enabled.promise.then(() => null));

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
					connector: { type: 'known', id: 'custom:team-linear' }
				}}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={onAnswer}
				connectorSetup={{ userId: 'user-a', localApi: null }}
			/>
		</ConvexTestProvider>
	);
	fireEvent.click(screen.getByRole('button', { name: 'Enable for your account' }));
	expect(await screen.findByText('Could not enable integration.')).toBeTruthy();
	expect(startOAuth).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Enable for your account' }));
	await waitFor(() => {
		expect(setEnabled).toHaveBeenCalledTimes(2);
		expect(setEnabled).toHaveBeenLastCalledWith({ id: 'custom:team-linear', enabled: true });
	});
	expect(startOAuth).not.toHaveBeenCalled();
	await act(async () => {
		enabled.resolve();
		convex.registerQuery(api.integrations.listMine, [{ id: 'custom:team-linear', enabled: true }]);
	});
	fireEvent.click(await screen.findByRole('button', { name: 'Install' }));
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'custom:team-linear' })
	);
	expect(onAnswer).not.toHaveBeenCalled();
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(onAnswer).toHaveBeenCalledWith('connected');
});

it.each(['notInstalled', 'failed'] as const)(
	'waits for host-managed Vercel setup from %s before answering',
	async (state) => {
		const id = 'vercel';
		const onAnswer = vi.fn();
		let signedIn = false;
		vi.useFakeTimers({ shouldAdvanceTime: true });
		stubDesktop();
		const convex = client();
		const enabled = Promise.withResolvers<void>();
		const setEnabled = handleSetEnabled(convex);

		setEnabled
			.mockRejectedValueOnce(new Error('Account unavailable.'))
			.mockReturnValueOnce(enabled.promise.then(() => null));

		const bundle: IntegrationBundleStatus = {
			id,
			name: id,
			description: '',
			state,
			error: state === 'failed' ? 'Download failed.' : null,
			updateAvailable: false,
			version: null
		};

		let setup: IntegrationSetup = { id: 'setup-vercel', state: 'installing' };
		const startIntegrationSetup = vi.fn<ConnectorsApi['startIntegrationSetup']>(async () => setup);

		const fetchIntegrationSetup = vi.fn<ConnectorsApi['fetchIntegrationSetup']>(async () =>
			startIntegrationSetup.mock.calls.length ? setup : null
		);

		const uninstallIntegration = vi.fn<ConnectorsApi['uninstallIntegration']>(async () => ({
			...bundle,
			state: 'notInstalled',
			error: null
		}));

		render(
			<ConvexTestProvider client={convex}>
				<AgentQuestion
					question="Set up integration"
					options={[]}
					detail={{ type: 'connector', connector: { type: 'known', id: `built-in:${id}` } }}
					runEnded={false}
					selectedOptionId={null}
					onToggleOption={vi.fn()}
					onAnswer={onAnswer}
					connectorSetup={{
						userId: 'user-a',
						localApi: localApi({
							fetchIntegrationBundles: async () => [
								setup.state === 'completed'
									? { ...bundle, state: 'installed', error: null }
									: bundle
							],
							startIntegrationSetup,
							fetchIntegrationSetup,
							uninstallIntegration,
							fetchVercelStatus: async () => ({
								install: { state: 'installed' },
								version: '50.1',
								account: signedIn
									? {
											state: 'signedIn',
											login: 'test-user',
											source: 'cli'
										}
									: { state: 'signedOut' }
							})
						})
					}}
				/>
			</ConvexTestProvider>
		);
		const install = await screen.findByRole('button', { name: 'Install' });
		await waitFor(() => expect(install).toHaveProperty('disabled', false));

		if (state === 'failed') expect(await screen.findByText('Download failed.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
		fireEvent.click(install);
		await screen.findByText('Account unavailable.');
		expect(startIntegrationSetup).not.toHaveBeenCalled();
		expect(uninstallIntegration).not.toHaveBeenCalled();
		fireEvent.click(install);
		expect(setEnabled).toHaveBeenLastCalledWith({ id: `built-in:${id}`, enabled: true });
		expect(startIntegrationSetup).not.toHaveBeenCalled();
		await act(async () => enabled.resolve());
		expect(startIntegrationSetup).toHaveBeenCalledExactlyOnceWith('user-a', id);
		expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
		setup = {
			id: setup.id,
			state: 'waiting',
			url: 'https://vercel.com/oauth/device',
			code: 'ABCD-1234'
		};
		await act(() => vi.advanceTimersByTimeAsync(1000));
		expect(fetchIntegrationSetup).toHaveBeenCalledWith('user-a', id);
		expect(screen.getByText('ABCD-1234')).toBeTruthy();
		expect(uninstallIntegration).not.toHaveBeenCalled();
		expect(onAnswer).not.toHaveBeenCalled();
		signedIn = true;
		setup = { id: setup.id, state: 'completed' };
		await act(() => vi.advanceTimersByTimeAsync(1000));
		expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
		await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('connected'));
		expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
	}
);

it('cancels host-managed Vercel setup when device sign-in is canceled', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	stubDesktop();
	const convex = client();

	const bundle = {
		id: 'vercel',
		name: 'Vercel',
		description: '',
		state: 'notInstalled' as const,
		error: null,
		updateAvailable: false,
		version: null
	};

	const uninstallIntegration = vi.fn<ConnectorsApi['uninstallIntegration']>(async () => bundle);

	const startIntegrationSetup = vi.fn<ConnectorsApi['startIntegrationSetup']>(async () => ({
		id: 'setup-vercel',
		state: 'waiting',
		url: 'https://vercel.com/oauth/device',
		code: 'ABCD-1234'
	}));

	const cancelIntegrationSetup = vi.fn<ConnectorsApi['cancelIntegrationSetup']>(async () => ({
		id: 'setup-vercel',
		state: 'failed',
		error: 'Sign-in was canceled.'
	}));

	const onAnswer = vi.fn();

	render(
		<ConvexTestProvider client={convex}>
			<AgentQuestion
				question="Set up Vercel"
				options={[{ id: 'connected', label: 'Connected' }]}
				detail={{ type: 'connector', connector: { type: 'known', id: 'built-in:vercel' } }}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={onAnswer}
				connectorSetup={{
					userId: 'user-a',
					localApi: localApi({
						fetchIntegrationBundles: async () => [bundle],
						startIntegrationSetup,
						uninstallIntegration,
						cancelIntegrationSetup,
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
	fireEvent.click(install);
	expect(await screen.findByText('ABCD-1234')).toBeTruthy();
	expect(startIntegrationSetup).toHaveBeenCalledExactlyOnceWith('user-a', 'vercel');
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
	expect(onAnswer).not.toHaveBeenCalled();

	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	await waitFor(() =>
		expect(cancelIntegrationSetup).toHaveBeenCalledWith('user-a', 'vercel', 'setup-vercel')
	);
	expect(uninstallIntegration).not.toHaveBeenCalled();
	await act(() => vi.advanceTimersByTimeAsync(1000));
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
	expect(onAnswer).not.toHaveBeenCalled();
});

it('resumes hybrid setup without duplicating the remote server or answering before host completion', async () => {
	const entry = remoteMcpIntegration('built-in:supabase');

	if (!entry) throw new Error('Missing catalog entry.');

	const convex = client();
	convex.registerQuery(api.integrations.listMine, [{ id: entry.integrationId, enabled: true }]);
	const addRemote = vi.fn(async () => null);
	const removeRemote = vi.fn(async () => null);

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.supabase.test/authorize'
	}));

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	convex.handleAction(api.mcpServers.startOAuth, startOAuth);
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const popup = stubPopup();
	let setup: IntegrationSetup = { id: 'setup-supabase', state: 'installing' };
	const startIntegrationSetup = vi.fn<ConnectorsApi['startIntegrationSetup']>(async () => setup);

	const fetchIntegrationSetup = vi.fn<ConnectorsApi['fetchIntegrationSetup']>(async () =>
		startIntegrationSetup.mock.calls.length ? setup : null
	);

	const completed = Promise.withResolvers<IntegrationSetup>();

	const completeIntegrationSetup = vi.fn<ConnectorsApi['completeIntegrationSetup']>(
		() => completed.promise
	);

	const cancelIntegrationSetup = vi.fn<ConnectorsApi['cancelIntegrationSetup']>(async () => ({
		id: setup.id,
		state: 'failed'
	}));

	const fetchMcpTools = vi.fn<McpApi['fetchMcpTools']>(async () => {
		if (setup.state !== 'completed') throw new Error('Integration setup is still running.');

		return [{ name: 'list_tables', readOnly: true, destructive: false, policy: 'ask' }];
	});

	const onAnswer = vi.fn();

	const question = (
		<ConvexTestProvider client={convex}>
			<AgentQuestion
				question="Set up Supabase"
				options={[{ id: 'connected', label: 'Connected' }]}
				detail={{ type: 'connector', connector: { type: 'known', id: entry.integrationId } }}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={onAnswer}
				connectorSetup={{
					userId: 'user-a',
					localApi: localApi({
						fetchIntegrationBundles: async () => [
							{
								id: 'supabase',
								name: 'Supabase',
								description: entry.description,
								state: setup.state === 'completed' ? 'installed' : 'notInstalled',
								error: null,
								updateAvailable: false,
								version: null
							}
						],
						startIntegrationSetup,
						fetchIntegrationSetup,
						completeIntegrationSetup,
						cancelIntegrationSetup,
						fetchMcpTools
					})
				}}
			/>
		</ConvexTestProvider>
	);

	const initial = render(question);

	expect(await screen.findAllByRole('button', { name: 'Install' })).toHaveLength(1);
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() => expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase'));
	setup = {
		id: setup.id,
		state: 'waiting',
		url: 'https://supabase.test/cli/login',
		code: 'ABCD-1234'
	};
	await act(() => vi.advanceTimersByTimeAsync(1000));
	expect(fetchIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase');
	expect(screen.getByText('ABCD-1234')).toBeTruthy();
	expect(popup.location.replace).toHaveBeenCalledWith(setup.url);
	expect(addRemote).not.toHaveBeenCalled();
	expect(onAnswer).not.toHaveBeenCalled();
	setup = { id: setup.id, state: 'awaitingRemote' };
	await act(() => vi.advanceTimersByTimeAsync(1000));
	expect(addRemote).toHaveBeenCalledWith({ integrationId: entry.integrationId });
	expect(onAnswer).not.toHaveBeenCalled();

	const server = remoteServer({
		integrationId: entry.integrationId,
		name: undefined,
		url: entry.url,
		status: 'needs_auth'
	});

	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: entry.integrationId })
	);
	expect(window.open).toHaveBeenCalledTimes(1);
	expect(popup.location.replace).toHaveBeenLastCalledWith('https://auth.supabase.test/authorize');
	await act(async () => initial.unmount());
	expect(cancelIntegrationSetup).not.toHaveBeenCalled();
	expect(removeRemote).not.toHaveBeenCalled();

	const awaitingAuthorization = render(question);
	await waitFor(() => expect(startOAuth).toHaveBeenCalledTimes(2));
	expect(addRemote).toHaveBeenCalledTimes(1);
	expect(completeIntegrationSetup).not.toHaveBeenCalled();
	await act(async () => awaitingAuthorization.unmount());
	expect(cancelIntegrationSetup).not.toHaveBeenCalled();
	expect(removeRemote).not.toHaveBeenCalled();
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	render(question);
	await waitFor(() =>
		expect(completeIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase', setup.id)
	);
	expect(addRemote).toHaveBeenCalledTimes(1);
	expect(startOAuth).toHaveBeenCalledTimes(2);
	expect(onAnswer).not.toHaveBeenCalled();
	expect(await screen.findByText('Integration setup is still running.')).toBeTruthy();
	await act(async () => {
		setup = { id: setup.id, state: 'completed' };
		completed.resolve(setup);
	});
	await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('connected'));
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(fetchMcpTools).toHaveBeenCalledWith('user-a', entry.integrationId);
	expect(screen.getByRole('group', { name: 'list_tables permission' })).toBeTruthy();
	expect(cancelIntegrationSetup).not.toHaveBeenCalled();
	expect(removeRemote).not.toHaveBeenCalled();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

it('cancels host setup and removes the remote server when hybrid OAuth is canceled', async () => {
	const entry = remoteMcpIntegration('built-in:supabase');

	if (!entry) throw new Error('Missing catalog entry.');

	const popup = stubPopup();
	const convex = client();
	convex.registerQuery(api.integrations.listMine, [{ id: entry.integrationId, enabled: true }]);

	const server = remoteServer({
		integrationId: entry.integrationId,
		name: undefined,
		url: entry.url,
		status: 'needs_auth'
	});

	const addRemote = vi.fn(async () => {
		convex.registerQuery(api.mcpServers.listMine, [server]);

		return null;
	});

	const removeRemote = vi.fn(async () => {
		convex.registerQuery(api.mcpServers.listMine, []);

		return null;
	});

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.supabase.test/authorize'
	}));

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	convex.handleAction(api.mcpServers.startOAuth, startOAuth);

	const bundle = {
		id: 'supabase',
		name: 'Supabase',
		description: entry.description,
		state: 'notInstalled' as const,
		error: null,
		updateAvailable: false,
		version: null
	};

	const startIntegrationSetup = vi.fn<ConnectorsApi['startIntegrationSetup']>(async () => ({
		id: 'setup-supabase',
		state: 'awaitingRemote'
	}));

	const uninstallIntegration = vi.fn<ConnectorsApi['uninstallIntegration']>(async () => bundle);

	const cancelIntegrationSetup = vi.fn<ConnectorsApi['cancelIntegrationSetup']>(async () => ({
		id: 'setup-supabase',
		state: 'failed',
		error: 'Sign-in was canceled.'
	}));

	const onAnswer = vi.fn();

	render(
		<ConvexTestProvider client={convex}>
			<AgentQuestion
				question="Set up Supabase"
				options={[{ id: 'connected', label: 'Connected' }]}
				detail={{ type: 'connector', connector: { type: 'known', id: entry.integrationId } }}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={onAnswer}
				connectorSetup={{
					userId: 'user-a',
					localApi: localApi({
						fetchIntegrationBundles: async () => [bundle],
						startIntegrationSetup,
						cancelIntegrationSetup,
						uninstallIntegration
					})
				}}
			/>
		</ConvexTestProvider>
	);

	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	fireEvent.click(install);
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: entry.integrationId })
	);
	expect(startIntegrationSetup.mock.invocationCallOrder[0]).toBeLessThan(
		addRemote.mock.invocationCallOrder[0]
	);
	expect(addRemote.mock.invocationCallOrder[0]).toBeLessThan(
		startOAuth.mock.invocationCallOrder[0]
	);
	expect(onAnswer).not.toHaveBeenCalled();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

	popup.closed = true;
	await waitFor(() => {
		expect(cancelIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase', 'setup-supabase');
		expect(removeRemote).toHaveBeenCalledWith({ integrationId: entry.integrationId });
	});
	expect(uninstallIntegration).not.toHaveBeenCalled();
	await screen.findAllByText('Sign-in was canceled.');
	expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
	expect(onAnswer).not.toHaveBeenCalled();
});

it('does not open hybrid OAuth when software installation fails', async () => {
	const entry = remoteMcpIntegration('built-in:supabase');

	if (!entry) throw new Error('Missing catalog entry.');

	stubPopup();
	const convex = client();
	const addRemote = vi.fn(async () => null);
	const removeRemote = vi.fn(async () => null);

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.supabase.test/authorize'
	}));

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	convex.handleAction(api.mcpServers.startOAuth, startOAuth);

	const startIntegrationSetup = vi.fn<ConnectorsApi['startIntegrationSetup']>(async () => ({
		id: 'setup-supabase',
		state: 'failed',
		error: 'Download failed.'
	}));

	const uninstallIntegration = vi.fn<ConnectorsApi['uninstallIntegration']>(async () => ({
		id: 'supabase',
		name: 'Supabase',
		description: entry.description,
		state: 'notInstalled',
		error: null,
		updateAvailable: false,
		version: null
	}));

	render(
		<ConvexTestProvider client={convex}>
			<AgentQuestion
				question="Set up Supabase"
				options={[]}
				detail={{ type: 'connector', connector: { type: 'known', id: entry.integrationId } }}
				runEnded={false}
				selectedOptionId={null}
				onToggleOption={vi.fn()}
				onAnswer={vi.fn()}
				connectorSetup={{
					userId: 'user-a',
					localApi: localApi({
						fetchIntegrationBundles: async () => [
							{
								id: 'supabase',
								name: 'Supabase',
								description: entry.description,
								state: 'notInstalled',
								error: null,
								updateAvailable: false,
								version: null
							}
						],
						startIntegrationSetup,
						uninstallIntegration
					})
				}}
			/>
		</ConvexTestProvider>
	);

	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	fireEvent.click(install);
	await screen.findAllByText('Download failed.');
	expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase');
	expect(uninstallIntegration).not.toHaveBeenCalled();
	expect(addRemote).not.toHaveBeenCalled();
	expect(startOAuth).not.toHaveBeenCalled();
	expect(removeRemote).toHaveBeenCalledWith({ integrationId: entry.integrationId });
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

it.each([
	'built-in:github',
	'built-in:vercel',
	'built-in:kicad',
	'custom:team-linear',
	'built-in:linear'
])('waits for explicit account enablement before completing a ready %s request', async (id) => {
	const remote = id === 'custom:team-linear' || id === 'built-in:linear';
	const server = remoteServer({ integrationId: id, status: 'connected' });

	const convex = client(remote ? [server] : []);
	convex.registerQuery(api.integrations.listMine, [{ id, enabled: false }]);
	const saved = Promise.withResolvers<void>();
	const setEnabled = handleSetEnabled(convex);

	setEnabled
		.mockRejectedValueOnce(new Error('Account unavailable.'))
		.mockReturnValueOnce(saved.promise.then(() => null));

	const bundle: IntegrationBundleStatus = {
		id: id.replace('built-in:', ''),
		name: id,
		description: 'Design PCBs',
		state: 'installed',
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
						fetchIntegrationBundles: async () => [bundle],
						fetchGitHubStatus: async () => ({
							install: { state: 'installed' },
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
						fetchMcpTools: async () => []
					})
				}}
			/>
		</ConvexTestProvider>
	);
	await screen.findByRole('button', { name: 'Enable for your account' });
	expect(onAnswer).not.toHaveBeenCalled();
	expect(setEnabled).not.toHaveBeenCalled();

	if (remote) {
		await act(async () => convex.registerQuery(api.mcpServers.listMine, []));
		expect(onAnswer).not.toHaveBeenCalled();
		await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	}

	fireEvent.click(screen.getByRole('button', { name: 'Enable for your account' }));
	expect(await screen.findByText('Account unavailable.')).toBeTruthy();
	expect(onAnswer).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Enable for your account' }));
	expect(setEnabled).toHaveBeenLastCalledWith({ id, enabled: true });
	await act(async () => convex.registerQuery(api.integrations.listMine, [{ id, enabled: true }]));
	expect(onAnswer).not.toHaveBeenCalled();
	await act(async () => saved.resolve());

	await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('connected'));
});

it.each(['catalog', 'http'])(
	'waits for remote identity to load before completing a ready %s request',
	async (kind) => {
		const server = remoteServer({
			integrationId: 'built-in:linear',
			name: undefined,
			status: 'connected'
		});

		const convex = client([server]);
		convex.registerQuery(api.integrations.listMine, [{ id: 'built-in:linear', enabled: false }]);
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
								? { type: 'known', id: 'built-in:linear' }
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
			convex.registerQuery(api.integrations.listMine, [{ id: 'built-in:linear', enabled: true }]);
		});
		expect(onAnswer).not.toHaveBeenCalled();
		loading = false;
		await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
		expect(onAnswer).toHaveBeenCalledExactlyOnceWith('connected');
	}
);

it('connects a catalog entry in one click and keeps OAuth client input after the server syncs', async () => {
	const entry = remoteMcpIntegration('built-in:linear');

	if (!entry) throw new Error('Missing catalog entry.');
	const convex = client();

	const server = remoteServer({
		integrationId: entry.integrationId,
		name: undefined,
		url: entry.url
	});

	const replace = vi.fn();
	const close = vi.fn();
	const open = vi.fn(() => ({ location: { replace }, close, opener: window }));
	vi.stubGlobal('open', open);
	vi.stubGlobal('sprocketDesktopBridge', undefined);

	const addRemote = vi.fn(async () => {
		expect(open).toHaveBeenCalledWith('about:blank', '_blank');

		return null;
	});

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
				message: 'Enter your client ID.',
				callbackUrl: 'https://sprocket-test.convex.site/oauth/mcp/callback'
			})
		)
		.mockResolvedValue({ authorizationUrl: 'https://auth.linear.test/authorize' });

	convex.handleAction(api.mcpServers.startOAuth, startOAuth);

	renderConnectors(convex, null);
	fireEvent.change(screen.getByRole('searchbox', { name: 'Search integrations' }), {
		target: { value: entry.name }
	});
	fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${entry.name}`) }));
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() => expect(addRemote).toHaveBeenCalledTimes(1));
	expect(startOAuth).not.toHaveBeenCalled();
	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	expect(await screen.findByLabelText('Client ID')).toBeTruthy();
	expect(screen.getByText('https://sprocket-test.convex.site/oauth/mcp/callback')).toBeTruthy();
	expect(addRemote).toHaveBeenCalledWith({ integrationId: entry.integrationId });
	expect(startOAuth).toHaveBeenCalledWith({ integrationId: server.integrationId });
	expect(screen.getAllByText(entry.name)).toHaveLength(1);
	fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'my-client' } });
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() => expect(replace).toHaveBeenCalledWith('https://auth.linear.test/authorize'));
	expect(addRemote).toHaveBeenCalledTimes(1);

	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(screen.getByRole('button', { name: 'Uninstall' })).toBeTruthy();
	await act(async () =>
		fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }))
	);
	expect(yourConnectors().getByText(entry.name)).toBeTruthy();
	expect(
		within(screen.getByRole('list', { name: 'Available integrations' })).queryByText(entry.name)
	).toBeNull();
});

it('connects X with a Native App client ID and no client secret', async () => {
	const writeText = vi.fn(async () => {});
	vi.stubGlobal('navigator', { clipboard: { writeText } });
	const entry = remoteMcpIntegration('built-in:x');

	if (!entry) throw new Error('Missing catalog entry.');

	const convex = client();

	const server = remoteServer({
		integrationId: entry.integrationId,
		name: undefined,
		url: entry.url
	});

	const addRemote = vi.fn(async () => null);
	const removeRemote = vi.fn(async () => null);

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.remove, removeRemote);

	const startOAuth = vi
		.fn<
			(
				args: FunctionArgs<typeof api.mcpServers.startOAuth>
			) => Promise<{ authorizationUrl: string }>
		>()
		.mockRejectedValueOnce(
			new ConvexError({
				code: 'client_required',
				message: 'Enter your client ID.',
				callbackUrl: 'https://sprocket-test.convex.site/oauth/mcp/callback'
			})
		)
		.mockResolvedValue({ authorizationUrl: 'https://x.com/i/oauth2/authorize' });

	convex.handleAction(api.mcpServers.startOAuth, startOAuth);
	const replace = vi.fn();
	vi.stubGlobal(
		'open',
		vi.fn(() => ({ location: { replace }, close: vi.fn(), opener: window }))
	);
	vi.stubGlobal('sprocketDesktopBridge', undefined);

	renderConnectors(convex, null);
	fireEvent.change(screen.getByRole('searchbox', { name: 'Search integrations' }), {
		target: { value: 'twitter' }
	});
	fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${entry.name}`) }));
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() => expect(addRemote).toHaveBeenCalledTimes(1));
	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));

	expect(await screen.findByRole('link', { name: 'X Developer Console' })).toHaveProperty(
		'href',
		'https://developer.x.com/'
	);
	expect(screen.getByText(/Native App/)).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Copy callback URL' }));
	});
	expect(writeText).toHaveBeenCalledWith('https://sprocket-test.convex.site/oauth/mcp/callback');
	expect(screen.getByRole('button', { name: 'Copied callback URL' })).toBeTruthy();
	expect(screen.queryByLabelText('Client secret (optional)')).toBeNull();
	expect(screen.queryByRole('alert')).toBeNull();
	fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: ' my-x-client ' } });
	fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
	await waitFor(() => expect(replace).toHaveBeenCalledWith('https://x.com/i/oauth2/authorize'));
	expect(startOAuth).toHaveBeenLastCalledWith({
		integrationId: entry.integrationId,
		client: { clientId: 'my-x-client', clientSecret: undefined }
	});
	expect(removeRemote).not.toHaveBeenCalled();
	expect(addRemote).toHaveBeenCalledTimes(1);
	await act(async () =>
		convex.registerQuery(api.mcpServers.listMine, [{ ...server, status: 'connected' }])
	);
	expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
	expect(screen.getByRole('button', { name: 'Uninstall' })).toBeTruthy();
});

it('rolls back a catalog server when a later OAuth attempt cannot open a popup', async () => {
	const entry = remoteMcpIntegration('built-in:linear');

	if (!entry) throw new Error('Missing catalog entry.');

	const convex = client();

	const server = remoteServer({
		integrationId: entry.integrationId,
		name: undefined,
		url: entry.url
	});

	const addRemote = vi.fn(async () => null);

	const removeRemote = vi.fn(async () => {
		convex.registerQuery(api.mcpServers.listMine, []);

		return null;
	});

	convex.handleAction(api.mcpServers.add, addRemote);
	convex.handleAction(api.mcpServers.remove, removeRemote);
	convex.handleAction(api.mcpServers.startOAuth, async () => {
		throw new ConvexError({
			code: 'client_required',
			message: 'Enter your client ID.',
			callbackUrl: 'https://sprocket-test.convex.site/oauth/mcp/callback'
		});
	});

	const open = vi.fn<() => { close: ReturnType<typeof vi.fn>; opener: Window } | null>(() => ({
		location: { replace: vi.fn() },
		close: vi.fn(),
		opener: window
	}));

	vi.stubGlobal('open', open);
	vi.stubGlobal('sprocketDesktopBridge', undefined);

	renderConnectors(convex, null);
	fireEvent.change(screen.getByRole('searchbox', { name: 'Search integrations' }), {
		target: { value: entry.name }
	});
	fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${entry.name}`) }));
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() => expect(addRemote).toHaveBeenCalledTimes(1));
	await act(async () => convex.registerQuery(api.mcpServers.listMine, [server]));
	expect(
		await screen.findByText('https://sprocket-test.convex.site/oauth/mcp/callback')
	).toBeTruthy();
	expect(removeRemote).not.toHaveBeenCalled();

	fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'my-client' } });
	open.mockImplementation(() => null);
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() =>
		expect(removeRemote).toHaveBeenCalledWith({ integrationId: entry.integrationId })
	);
	expect(screen.getByRole('alert').textContent).toContain('Allow popups');
	expect(screen.queryByText('https://sprocket-test.convex.site/oauth/mcp/callback')).toBeNull();
	expect(screen.queryByLabelText('Client ID')).toBeNull();
	expect(addRemote).toHaveBeenCalledTimes(1);
});

it.each(['oauth', 'none'] as const)(
	'settles a catalog request after its %s connection completes',
	async (auth) => {
		const entry = remoteMcpIntegration('built-in:linear');

		if (!entry) throw new Error('Missing catalog entry.');

		const server = remoteServer({
			integrationId: entry.integrationId,
			name: undefined,
			url: entry.url,
			auth,
			status: auth === 'none' ? 'connected' : 'needs_auth'
		});

		const convex = client();
		const onAnswer = vi.fn();

		const addRemote = vi.fn(async () => null);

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
						connector: { type: 'known', id: entry.integrationId }
					}}
					runEnded={false}
					selectedOptionId={null}
					onToggleOption={vi.fn()}
					onAnswer={onAnswer}
					connectorSetup={{ userId: 'user-a', localApi: null }}
				/>
			</ConvexTestProvider>
		);
		fireEvent.click(screen.getByRole('button', { name: 'Install' }));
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
