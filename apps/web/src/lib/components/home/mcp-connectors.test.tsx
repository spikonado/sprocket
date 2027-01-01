import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConvexError } from 'convex/values';
import { type FunctionArgs } from 'convex/server';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import { RequestedConnectorSetup } from './mcp-connectors';
import type { RemoteMcpServer } from './mcp-connectors-client';
import SettingsConnectors, { type ConnectorsApi } from './settings-connectors';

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
	fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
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

it('opens only the authorization URL in a new tab', async () => {
	const convex = client([remoteServer()]);
	vi.stubGlobal('sprocketDesktopBridge', undefined);
	const open = vi.fn(() => null);
	vi.stubGlobal('open', open);
	convex.handleAction(api.mcpServers.startOAuth, async () => ({
		authorizationUrl: 'https://auth.linear.test/authorize'
	}));
	renderConnectors(convex, null);
	openConnector('Linear');
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));
	await waitFor(() =>
		expect(open).toHaveBeenCalledExactlyOnceWith(
			'https://auth.linear.test/authorize',
			'_blank',
			'noopener'
		)
	);
	expect(screen.getByText(/Finish signing in to Linear in your browser/)).toBeTruthy();
});
