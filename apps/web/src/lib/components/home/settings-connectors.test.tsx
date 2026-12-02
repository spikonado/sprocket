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
					signOutGitHub: unused,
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

it('renders a hybrid integration once and exposes both remote MCP and CLI actions', async () => {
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

	mount(async () => [supabaseBundle('notInstalled')], { installIntegration });

	const available = screen.getByRole('list', { name: 'Available integrations' });
	const matches = await within(available).findAllByRole('button', { name: /^Supabase/ });
	expect(matches).toHaveLength(1);

	await act(async () => fireEvent.click(matches[0]));
	expect(await screen.findByRole('button', { name: 'Install CLI' })).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();

	await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Install CLI' })));
	expect(installIntegration).toHaveBeenCalledWith('user-a', 'supabase');
	expect(await screen.findByRole('button', { name: 'Uninstall CLI' })).toBeTruthy();
});
