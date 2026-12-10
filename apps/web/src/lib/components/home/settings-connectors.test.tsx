import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	IntegrationSetup,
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

	const startIntegrationSetup = vi.fn<LocalApi['startIntegrationSetup']>(async () => ({
		id: 'setup-a',
		state: 'installing'
	}));

	const fetchIntegrationSetup = vi.fn<LocalApi['fetchIntegrationSetup']>(async () => null);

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
					startIntegrationSetup,
					fetchIntegrationSetup,
					submitIntegrationSetupInput: unused,
					completeIntegrationSetup: unused,
					cancelIntegrationSetup: unused,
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

	return { client, startIntegrationSetup, fetchIntegrationSetup, uninstallIntegration, setEnabled };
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
	vi.stubGlobal('sprocketDesktopBridge', { openExternal: vi.fn(async () => {}) });
	let installed = false;

	const fetchIntegrationSetup = vi.fn<LocalApi['fetchIntegrationSetup']>(async () =>
		installed ? { id: 'setup-a', state: 'completed' } : null
	);

	const calls = mount(
		async () => [kicad(installed ? { state: 'installed', version: '10.0.1' } : {})],
		{ fetchIntegrationSetup }
	);

	await openAvailable('KiCad');
	expect(await screen.findByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();

	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	await act(async () => fireEvent.click(install));
	expect(calls.startIntegrationSetup).toHaveBeenCalledWith('user-a', 'kicad');
	expect(
		(await screen.findByRole<HTMLButtonElement>('button', { name: 'Installing…' })).disabled
	).toBe(true);
	installed = true;
	await act(() => vi.advanceTimersByTimeAsync(1000));
	expect(fetchIntegrationSetup).toHaveBeenLastCalledWith('user-a', 'kicad');
	expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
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
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.stubGlobal('sprocketDesktopBridge', { openExternal: vi.fn(async () => {}) });
	const calls = mount(async () => [kicad()], {}, [{ id: 'built-in:kicad', enabled: false }]);
	await openAvailable('KiCad');
	expect(await screen.findByRole('switch', { name: 'Enable KiCad', checked: false })).toBeTruthy();
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	await act(async () => fireEvent.click(install));
	expect(calls.startIntegrationSetup).toHaveBeenCalledWith('user-a', 'kicad');
	expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveProperty(
		'disabled',
		true
	);
	expect(screen.getByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();
	expect(calls.setEnabled).toHaveBeenCalledWith({ id: 'built-in:kicad', enabled: true });
});

it.each(['completed', 'failed'] as const)(
	'resumes native setup and polls until %s',
	async (state) => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let installed = false;

		const active = {
			id: 'existing-setup',
			state: 'waiting' as const,
			inputPrompt: 'Enter the authentication token'
		};

		let current: IntegrationSetup = active;
		const startIntegrationSetup = vi.fn<LocalApi['startIntegrationSetup']>(async () => active);

		const submission =
			Promise.withResolvers<Awaited<ReturnType<LocalApi['submitIntegrationSetupInput']>>>();

		const submitIntegrationSetupInput = vi
			.fn<LocalApi['submitIntegrationSetupInput']>()
			.mockImplementationOnce(() => submission.promise)
			.mockImplementation(async () => {
				current = { id: active.id, state, ...(state === 'failed' && { error: 'Disk is full.' }) };

				return { id: active.id, state: 'signingIn' };
			});

		const fetchIntegrationSetup = vi.fn<LocalApi['fetchIntegrationSetup']>(async () => {
			installed = current.state === 'completed';

			return current;
		});

		const { uninstallIntegration } = mount(
			async () => [kicad(installed ? { state: 'installed' } : {})],
			{ startIntegrationSetup, fetchIntegrationSetup, submitIntegrationSetupInput }
		);

		await openAvailable('KiCad');
		await waitFor(() => expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', 'kicad'));
		expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveProperty(
			'disabled',
			true
		);
		const input = await screen.findByLabelText<HTMLInputElement>(active.inputPrompt);
		expect(input.type).toBe('password');
		expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
		fireEvent.change(input, { target: { value: 'first-secret' } });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue' })));
		expect(submitIntegrationSetupInput).toHaveBeenCalledWith(
			'user-a',
			'kicad',
			active.id,
			'first-secret'
		);
		expect(input.value).toBe('');
		await act(async () => submission.reject(new Error('Invalid authentication token.')));
		expect(await screen.findByText('Invalid authentication token.')).toBeTruthy();
		expect(input.value).toBe('');
		fireEvent.change(input, { target: { value: 'replacement-secret' } });
		await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue' })));
		expect(submitIntegrationSetupInput).toHaveBeenLastCalledWith(
			'user-a',
			'kicad',
			active.id,
			'replacement-secret'
		);
		await act(() => vi.advanceTimersByTimeAsync(1000));
		expect(fetchIntegrationSetup).toHaveBeenLastCalledWith('user-a', 'kicad');

		if (state === 'failed') expect(await screen.findByText('Disk is full.')).toBeTruthy();
		expect(
			await screen.findByRole('button', { name: installed ? 'Uninstall' : 'Install' })
		).toHaveProperty('disabled', false);
		expect(uninstallIntegration).not.toHaveBeenCalled();
	}
);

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

	const startIntegrationSetup = vi.fn<LocalApi['startIntegrationSetup']>(async () => {
		bundleState = 'installed';

		return { id: 'supabase-setup', state: 'installing' };
	});

	const fetchIntegrationSetup = vi
		.fn<LocalApi['fetchIntegrationSetup']>()
		.mockResolvedValueOnce(null)
		.mockResolvedValue({ id: 'supabase-setup', state: 'awaitingRemote' });

	const completeIntegrationSetup = vi.fn<LocalApi['completeIntegrationSetup']>(async () => ({
		id: 'supabase-setup',
		state: 'completed'
	}));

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
		{
			startIntegrationSetup,
			fetchIntegrationSetup,
			completeIntegrationSetup,
			uninstallIntegration
		},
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
	expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase');
	expect(addRemote).not.toHaveBeenCalled();
	await act(() => vi.advanceTimersByTimeAsync(1000));
	expect(fetchIntegrationSetup).toHaveBeenLastCalledWith('user-a', 'supabase');
	expect(addRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' })
	);
	expect(startIntegrationSetup.mock.invocationCallOrder[0]).toBeLessThan(
		addRemote.mock.invocationCallOrder[0]
	);
	expect(addRemote.mock.invocationCallOrder[0]).toBeLessThan(
		startOAuth.mock.invocationCallOrder[0]
	);
	expect(open).toHaveBeenCalledWith('about:blank', '_blank');
	expect(replace).toHaveBeenCalledWith('https://auth.supabase.test/authorize');
	expect(completeIntegrationSetup).not.toHaveBeenCalled();

	await act(async () =>
		client.registerQuery(api.mcpServers.listMine, [{ ...remote, status: 'connected' }])
	);
	await waitFor(() =>
		expect(completeIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase', 'supabase-setup')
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

it('asks the host to cancel hybrid setup when OAuth is cancelled', async () => {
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

	const startIntegrationSetup = vi.fn<LocalApi['startIntegrationSetup']>(async () => ({
		id: 'supabase-setup',
		state: 'awaitingRemote'
	}));

	const cancelIntegrationSetup = vi.fn<LocalApi['cancelIntegrationSetup']>(async () => ({
		id: 'supabase-setup',
		state: 'failed',
		error: 'Sign-in was canceled.'
	}));

	const completeIntegrationSetup = vi.fn<LocalApi['completeIntegrationSetup']>();

	const uninstallIntegration = vi.fn<LocalApi['uninstallIntegration']>(async () =>
		supabaseBundle('notInstalled')
	);

	const { client } = mount(
		async () => [supabaseBundle('notInstalled')],
		{
			startIntegrationSetup,
			cancelIntegrationSetup,
			completeIntegrationSetup,
			uninstallIntegration
		},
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

	await openAvailable('Supabase');
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	await act(async () => fireEvent.click(install));

	await waitFor(() => {
		expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase');
		expect(addRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	});
	await waitFor(() =>
		expect(startOAuth).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' })
	);
	popup.closed = true;
	await act(() => vi.advanceTimersByTimeAsync(500));
	await waitFor(() => {
		expect(cancelIntegrationSetup).toHaveBeenCalledWith('user-a', 'supabase', 'supabase-setup');
	});
	expect(uninstallIntegration).not.toHaveBeenCalled();
	expect(completeIntegrationSetup).not.toHaveBeenCalled();
	expect(removeRemote).toHaveBeenCalledWith({ integrationId: 'built-in:supabase' });
	expect(close).toHaveBeenCalled();
	expect(await screen.findAllByText('Sign-in was canceled.')).not.toHaveLength(0);
	expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

function cliBundle(
	id: 'github' | 'vercel',
	state: IntegrationBundleStatus['state']
): IntegrationBundleStatus {
	return {
		id,
		name: id === 'github' ? 'GitHub' : 'Vercel',
		description: 'Use the CLI from this computer.',
		state,
		error: null,
		updateAvailable: false,
		version: state === 'installed' ? '2.81.0' : null
	};
}

it.each(['github', 'vercel'] as const)('cancels %s setup through the host', async (id) => {
	vi.stubGlobal('sprocketDesktopBridge', { openExternal: vi.fn(async () => {}) });

	const startIntegrationSetup = vi.fn<LocalApi['startIntegrationSetup']>(async () => ({
		id: 'cli-setup',
		state: 'waiting',
		url: `https://${id}.com/login/device`,
		code: 'WXYZ-9876'
	}));

	const cancelIntegrationSetup = vi.fn<LocalApi['cancelIntegrationSetup']>(async () => ({
		id: 'cli-setup',
		state: 'failed',
		error: 'Sign-in was cancelled.'
	}));

	const { uninstallIntegration } = mount(async () => [cliBundle(id, 'notInstalled')], {
		startIntegrationSetup,
		cancelIntegrationSetup,
		fetchGitHubStatus: async () => ({
			install: { state: 'installed' },
			cliVersion: '2.81.0',
			hosts: [{ host: 'github.com', enabled: true, source: null, login: null, problem: null }]
		}),
		fetchVercelStatus: async () => ({
			install: { state: 'installed' },
			version: '1.0.0',
			account: { state: 'signedOut' }
		})
	});

	await openAvailable(id === 'github' ? 'GitHub' : 'Vercel');
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
	fireEvent.click(install);

	expect(await screen.findByText('WXYZ-9876')).toBeTruthy();
	expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', id);
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	await waitFor(() =>
		expect(cancelIntegrationSetup).toHaveBeenCalledWith('user-a', id, 'cli-setup')
	);
	expect(uninstallIntegration).not.toHaveBeenCalled();
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});

it.each([
	['github', 'completed'],
	['vercel', 'completed'],
	['github', 'waiting'],
	['vercel', 'waiting']
] as const)('handles %s popup closure with host setup %s', async (id, state) => {
	const popup = { location: { replace: vi.fn() }, close: vi.fn(), opener: window, closed: false };
	vi.stubGlobal(
		'open',
		vi.fn(() => popup)
	);
	let installed = false;

	const waiting: IntegrationSetup = {
		id: 'cli-setup',
		state: 'waiting',
		url: `https://${id}.com/login/device`,
		code: 'WXYZ-9876'
	};

	const startIntegrationSetup = vi.fn<LocalApi['startIntegrationSetup']>(async () => {
		installed = state === 'completed';
		popup.closed = true;

		return waiting;
	});

	const fetchIntegrationSetup = vi
		.fn<LocalApi['fetchIntegrationSetup']>(async () =>
			installed ? { id: 'cli-setup', state: 'completed' } : waiting
		)
		.mockResolvedValueOnce(null);

	const cancelIntegrationSetup = vi.fn<LocalApi['cancelIntegrationSetup']>(async () => ({
		id: 'cli-setup',
		state: 'failed',
		error: 'Sign-in was cancelled.'
	}));

	mount(async () => [cliBundle(id, installed ? 'installed' : 'notInstalled')], {
		startIntegrationSetup,
		fetchIntegrationSetup,
		cancelIntegrationSetup,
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
		fetchVercelStatus: async () => ({
			install: { state: 'installed' },
			version: '1.0.0',
			account: { state: 'signedIn', source: 'cli', login: 'octocat' }
		})
	});

	await openAvailable(id === 'github' ? 'GitHub' : 'Vercel');
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	fireEvent.click(install);
	await waitFor(() => expect(startIntegrationSetup).toHaveBeenCalledWith('user-a', id));

	if (state === 'completed') {
		expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
		expect(cancelIntegrationSetup).not.toHaveBeenCalled();
		expect(screen.queryByText('The sign-in window was closed.')).toBeNull();
	} else {
		expect(await screen.findByText('The sign-in window was closed.')).toBeTruthy();
		expect(cancelIntegrationSetup).toHaveBeenCalledWith('user-a', id, 'cli-setup');
		expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	}

	expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
});
