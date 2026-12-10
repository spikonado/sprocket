import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	LocalApi,
	McpConnector
} from '$lib/types/sprocket';
import SettingsConnectors, { type ConnectorsApi } from './settings-connectors';

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function kicad(overrides: Partial<IntegrationBundleStatus> = {}): IntegrationBundleStatus {
	return {
		id: 'kicad',
		name: 'KiCad',
		description: 'Design PCBs',
		state: 'notInstalled',
		error: null,
		updateAvailable: false,
		version: null,
		...overrides
	};
}

const linear: McpConnector = {
	id: 'custom:local:linear',
	name: 'Linear',
	transport: { type: 'stdio', command: 'npx', args: ['-y', 'linear-mcp'], env: ['LINEAR_API_KEY'] }
};

function mount(
	fetchIntegrationBundles: LocalApi['fetchIntegrationBundles'],
	overrides: Partial<ConnectorsApi> = {},
	preferences: IntegrationPreference[] | null = []
) {
	const client = new ConvexTestClient();
	client.registerQuery(api.mcpServers.listMine, []);

	if (preferences !== null) client.registerQuery(api.integrations.listMine, preferences);

	const installIntegration = vi.fn<LocalApi['installIntegration']>(async () =>
		kicad({ state: 'installing' })
	);

	const uninstallIntegration = vi.fn<LocalApi['uninstallIntegration']>(async () => kicad());

	const setEnabled = vi.fn(async (preference: IntegrationPreference) => {
		client.registerQuery(api.integrations.listMine, [preference]);

		return null;
	});

	client.handleMutation(api.integrations.setEnabled, setEnabled);

	const unused = async () => {
		throw new Error('Not used in this test.');
	};

	render(
		<ConvexTestProvider client={client}>
			<SettingsConnectors
				userId="user-a"
				localApi={{
					fetchIntegrationBundles,
					installIntegration,
					uninstallIntegration,
					fetchGitHubStatus: unused,
					fetchVercelStatus: unused,
					updateGitHubSettings: unused,
					fetchConnectorSignIn: unused,
					startConnectorSignIn: unused,
					cancelConnectorSignIn: unused,
					fetchMcpConnectors: async () => [],
					addMcpConnector: unused,
					removeMcpConnector: unused,
					fetchMcpTools: unused,
					setMcpToolPolicy: unused,
					...overrides
				}}
			/>
		</ConvexTestProvider>
	);

	return { client, installIntegration, uninstallIntegration, setEnabled };
}

async function openIntegration(name: string) {
	const list = screen.getByRole('region', { name: 'Installed integrations' });
	const button = await within(list).findByRole('button', { name: new RegExp(`^${name}`) });
	await act(async () => fireEvent.click(button));
}

async function openAvailable(name: string) {
	const list = screen.getByRole('list', { name: 'Available integrations' });
	const button = await within(list).findByRole('button', { name: new RegExp(`^${name}`) });
	await act(async () => fireEvent.click(button));
}

it('keeps account enablement separate from installing and uninstalling software', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let installed = false;

	const calls = mount(async () => [
		kicad(installed ? { state: 'installed', version: '10.0.1' } : {})
	]);

	await openAvailable('KiCad');
	expect(await screen.findByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();

	await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Install' })));
	expect(calls.installIntegration).toHaveBeenCalledWith('user-a', 'kicad');
	expect(
		(await screen.findByRole<HTMLButtonElement>('button', { name: 'Installing…' })).disabled
	).toBe(true);
	installed = true;
	await act(() => vi.advanceTimersByTimeAsync(2000));
	installed = false;
	fireEvent.click(await screen.findByRole('button', { name: 'Uninstall' }));
	expect(calls.uninstallIntegration).toHaveBeenCalledWith('user-a', 'kicad');
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.getByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();
	expect(calls.setEnabled).toHaveBeenCalledTimes(1);

	fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }));
	const list = screen.getByRole('list', { name: 'Available integrations' });
	expect(await within(list).findByRole('button', { name: /^KiCad/ })).toBeTruthy();
});

it('enables a disabled integration when installing it', async () => {
	const calls = mount(async () => [kicad()], {}, [{ id: 'built-in:kicad', enabled: false }]);
	await openAvailable('KiCad');
	expect(await screen.findByRole('switch', { name: 'Enable KiCad', checked: false })).toBeTruthy();
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	await act(async () => fireEvent.click(install));
	expect(calls.installIntegration).toHaveBeenCalledWith('user-a', 'kicad');
	expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveProperty(
		'disabled',
		true
	);
	expect(screen.getByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();
	expect(calls.setEnabled).toHaveBeenCalledWith({ id: 'built-in:kicad', enabled: true });
});

it('waits for account preferences and preserves them when saving fails', async () => {
	const { client } = mount(
		async () => [kicad({ state: 'failed', error: 'Not enough disk space.' })],
		{},
		null
	);

	client.handleMutation(api.integrations.setEnabled, async () => {
		throw new Error('Account unavailable.');
	});

	const list = await screen.findByRole('region', { name: 'Installed integrations' });
	expect(await within(list).findByRole('switch', { name: 'Enable KiCad' })).toHaveProperty(
		'disabled',
		true
	);
	await openIntegration('KiCad');
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.getByText('Not enough disk space.')).toBeTruthy();
	const enable = screen.getByRole('switch', { name: 'Enable KiCad' });
	expect(enable).toHaveProperty('disabled', true);
	await act(async () =>
		client.registerQuery(api.integrations.listMine, [{ id: 'built-in:kicad', enabled: false }])
	);
	expect(enable).toHaveProperty('disabled', false);
	fireEvent.click(enable);
	expect(await screen.findByText('Account unavailable.')).toBeTruthy();
	expect(screen.getByRole('switch', { name: 'Enable KiCad', checked: false })).toBeTruthy();
});

it('saves an MCP tool permission and reverts it when the save fails', async () => {
	const setMcpToolPolicy = vi
		.fn<LocalApi['setMcpToolPolicy']>()
		.mockResolvedValueOnce()
		.mockRejectedValueOnce(new Error('Config is read-only.'));

	mount(async () => [], {
		fetchMcpConnectors: async () => [linear],
		fetchMcpTools: async () => [
			{ name: 'create_issue', readOnly: false, destructive: false, policy: 'ask' }
		],
		setMcpToolPolicy
	});
	await openIntegration('Linear');
	const control = await screen.findByRole('group', { name: 'create_issue permission' });
	await act(async () => {
		fireEvent.click(within(control).getByRole('button', { name: 'Enabled' }));
	});
	expect(setMcpToolPolicy).toHaveBeenCalledWith(
		'user-a',
		'custom:local:linear',
		'create_issue',
		'enabled'
	);
	expect(within(control).getByRole('button', { name: 'Enabled', pressed: true })).toBeTruthy();
	await act(async () => {
		fireEvent.click(within(control).getByRole('button', { name: 'Disabled' }));
	});
	expect(await screen.findByText('Config is read-only.')).toBeTruthy();
	expect(within(control).getByRole('button', { name: 'Enabled', pressed: true })).toBeTruthy();
});

it('installs and uninstalls a hybrid integration through one lifecycle action', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });

	const supabaseBundle = (state: IntegrationBundleStatus['state']): IntegrationBundleStatus => ({
		id: 'supabase',
		name: 'Supabase',
		description: 'Manage Supabase projects and databases.',
		state,
		error: null,
		updateAvailable: false,
		version: state === 'installed' ? '3.5.0' : null
	});

	let bundleState: IntegrationBundleStatus['state'] = 'notInstalled';

	const installIntegration = vi.fn<LocalApi['installIntegration']>(async () => {
		bundleState = 'installed';

		return supabaseBundle(bundleState);
	});

	const uninstallIntegration = vi.fn<LocalApi['uninstallIntegration']>(async () => {
		bundleState = 'notInstalled';

		return supabaseBundle(bundleState);
	});

	const remote = {
		integrationId: 'built-in:supabase',
		name: 'Supabase',
		url: 'https://mcp.supabase.com/mcp',
		auth: 'oauth' as const,
		headerNames: [],
		status: 'needs_auth' as const,
		policies: []
	};

	const { client } = mount(
		async () => [supabaseBundle(bundleState)],
		{ installIntegration, uninstallIntegration },
		[{ id: 'built-in:supabase', enabled: true }]
	);

	const addRemote = vi.fn(async () => {
		client.registerQuery(api.mcpServers.listMine, [remote]);

		return null;
	});

	const removeRemote = vi.fn(async () => {
		client.registerQuery(api.mcpServers.listMine, []);

		return null;
	});

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.supabase.test/authorize'
	}));

	client.handleAction(api.mcpServers.add, addRemote);
	client.handleAction(api.mcpServers.remove, removeRemote);
	client.handleAction(api.mcpServers.startOAuth, startOAuth);
	const replace = vi.fn();
	const close = vi.fn();
	const open = vi.fn(() => ({ location: { replace }, close, opener: window }));
	vi.stubGlobal('sprocketDesktopBridge', undefined);
	vi.stubGlobal('open', open);

	const available = screen.getByRole('list', { name: 'Available integrations' });
	const matches = await within(available).findAllByRole('button', { name: /^Supabase/ });
	expect(matches).toHaveLength(1);

	await act(async () => fireEvent.click(matches[0]));
	expect(await screen.findAllByRole('button', { name: 'Install' })).toHaveLength(1);

	await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Install' })));
	expect(installIntegration).toHaveBeenCalledWith('user-a', 'supabase');
	expect(addRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' })
	);
	expect(installIntegration.mock.invocationCallOrder[0]).toBeLessThan(
		addRemote.mock.invocationCallOrder[0]
	);
	expect(addRemote.mock.invocationCallOrder[0]).toBeLessThan(
		startOAuth.mock.invocationCallOrder[0]
	);
	expect(open).toHaveBeenCalledWith('about:blank', '_blank');
	expect(replace).toHaveBeenCalledWith('https://auth.supabase.test/authorize');

	await act(async () =>
		client.registerQuery(api.mcpServers.listMine, [{ ...remote, status: 'connected' }])
	);
	expect(await screen.findAllByRole('button', { name: 'Uninstall' })).toHaveLength(1);
	expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

	fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }));
	await waitFor(() => {
		expect(uninstallIntegration).toHaveBeenCalledWith('user-a', 'supabase');
		expect(removeRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	});
});

it('rolls back hybrid software when OAuth is cancelled', async () => {
	const supabaseBundle = (state: IntegrationBundleStatus['state']): IntegrationBundleStatus => ({
		id: 'supabase',
		name: 'Supabase',
		description: 'Manage Supabase projects and databases.',
		state,
		error: null,
		updateAvailable: false,
		version: state === 'installed' ? '3.5.0' : null
	});

	const installIntegration = vi.fn<LocalApi['installIntegration']>(async () =>
		supabaseBundle('installed')
	);

	const uninstallIntegration = vi.fn<LocalApi['uninstallIntegration']>(async () =>
		supabaseBundle('notInstalled')
	);

	const { client } = mount(
		async () => [supabaseBundle('notInstalled')],
		{ installIntegration, uninstallIntegration },
		[{ id: 'built-in:supabase', enabled: true }]
	);

	const server = {
		integrationId: 'built-in:supabase',
		name: 'Supabase',
		url: 'https://mcp.supabase.com/mcp',
		auth: 'oauth' as const,
		headerNames: [],
		status: 'needs_auth' as const,
		policies: []
	};

	const addRemote = vi.fn(async () => {
		client.registerQuery(api.mcpServers.listMine, [server]);

		return null;
	});

	const removeRemote = vi.fn(async () => {
		client.registerQuery(api.mcpServers.listMine, []);

		return null;
	});

	client.handleAction(api.mcpServers.add, addRemote);
	client.handleAction(api.mcpServers.remove, removeRemote);

	const startOAuth = vi.fn(async () => ({
		authorizationUrl: 'https://auth.supabase.test/authorize'
	}));

	client.handleAction(api.mcpServers.startOAuth, startOAuth);
	const close = vi.fn();
	const popup = { location: { replace: vi.fn() }, close, opener: window, closed: false };
	vi.stubGlobal('sprocketDesktopBridge', undefined);
	vi.stubGlobal(
		'open',
		vi.fn(() => popup)
	);

	const available = screen.getByRole('list', { name: 'Available integrations' });
	await act(async () =>
		fireEvent.click(await within(available).findByRole('button', { name: /^Supabase/ }))
	);
	fireEvent.click(await screen.findByRole('button', { name: 'Install' }));

	await waitFor(() => {
		expect(installIntegration).toHaveBeenCalledWith('user-a', 'supabase');
		expect(addRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	});
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' })
	);
	popup.closed = true;
	await waitFor(() => {
		expect(uninstallIntegration).toHaveBeenCalledWith('user-a', 'supabase');
	});
	expect(removeRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	expect(close).toHaveBeenCalled();
	expect(await screen.findByText('Sign-in was canceled.')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

function githubBundle(state: IntegrationBundleStatus['state']): IntegrationBundleStatus {
	return {
		id: 'github',
		name: 'GitHub',
		description: 'Use GitHub from this computer.',
		state,
		error: null,
		updateAvailable: false,
		version: state === 'installed' ? '2.81.0' : null
	};
}

it('installs GitHub and starts device sign-in, then rolls both back when sign-in is canceled', async () => {
	vi.stubGlobal('sprocketDesktopBridge', { openExternal: vi.fn(async () => {}) });
	let state: IntegrationBundleStatus['state'] = 'notInstalled';

	const installIntegration = vi.fn<LocalApi['installIntegration']>(async () => {
		state = 'installed';

		return githubBundle(state);
	});

	const uninstallIntegration = vi.fn<LocalApi['uninstallIntegration']>(async () => {
		state = 'notInstalled';

		return githubBundle(state);
	});

	const startConnectorSignIn = vi.fn<LocalApi['startConnectorSignIn']>(async () => ({
		state: 'waiting',
		url: 'https://github.com/login/device',
		code: 'WXYZ-9876'
	}));

	const cancelConnectorSignIn = vi.fn<LocalApi['cancelConnectorSignIn']>(async () => ({
		state: 'idle'
	}));

	mount(async () => [githubBundle(state)], {
		installIntegration,
		uninstallIntegration,
		fetchGitHubStatus: async () => ({
			install: { state: 'installed' },
			cliVersion: '2.81.0',
			hosts: [{ host: 'github.com', enabled: true, source: null, login: null, problem: null }]
		}),
		fetchConnectorSignIn: async () => ({ state: 'idle' }),
		startConnectorSignIn,
		cancelConnectorSignIn
	});

	await openAvailable('GitHub');
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
	fireEvent.click(install);

	expect(await screen.findByText('WXYZ-9876')).toBeTruthy();
	expect(installIntegration).toHaveBeenCalledWith('user-a', 'github');
	expect(startConnectorSignIn).toHaveBeenCalledWith('user-a', {
		connector: 'github',
		host: 'github.com'
	});
	expect(installIntegration.mock.invocationCallOrder[0]).toBeLessThan(
		startConnectorSignIn.mock.invocationCallOrder[0]
	);
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	await waitFor(() => expect(uninstallIntegration).toHaveBeenCalledWith('user-a', 'github'));
	expect(cancelConnectorSignIn).toHaveBeenCalledWith('user-a', {
		connector: 'github',
		host: 'github.com'
	});
	expect(await screen.findByText('Sign-in was cancelled.')).toBeTruthy();
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

it('does not start GitHub sign-in when the account is already signed in', async () => {
	vi.stubGlobal('sprocketDesktopBridge', { openExternal: vi.fn(async () => {}) });

	const installIntegration = vi.fn<LocalApi['installIntegration']>(async () =>
		githubBundle('installed')
	);

	const startConnectorSignIn = vi.fn<LocalApi['startConnectorSignIn']>(async () => ({
		state: 'waiting',
		url: 'https://github.com/login/device',
		code: 'WXYZ-9876'
	}));

	mount(async () => [githubBundle('notInstalled')], {
		installIntegration,
		fetchGitHubStatus: async () => ({
			install: { state: 'installed' },
			cliVersion: '2.81.0',
			hosts: [
				{
					host: 'github.com',
					enabled: true,
					source: 'gitHubCli',
					login: 'octocat',
					problem: null
				}
			]
		}),
		fetchConnectorSignIn: async () => ({ state: 'idle' }),
		startConnectorSignIn
	});

	await openAvailable('GitHub');
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	fireEvent.click(install);
	await waitFor(() => expect(installIntegration).toHaveBeenCalledWith('user-a', 'github'));
	expect(startConnectorSignIn).not.toHaveBeenCalled();
	expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});
