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
		components: [{ type: 'software', name: 'KiCad' }],
		enabled: false,
		state: 'notInstalled',
		error: null,
		updateAvailable: false,
		version: null,
		...overrides
	};
}

const linear: McpConnector = {
	id: 'linear',
	name: 'Linear',
	transport: { type: 'stdio', command: 'npx', args: ['-y', 'linear-mcp'], env: ['LINEAR_API_KEY'] }
};

function mount(
	fetchIntegrationBundles: LocalApi['fetchIntegrationBundles'],
	overrides: Partial<ConnectorsApi> = {},
	preferences: IntegrationPreference[] = []
) {
	const client = new ConvexTestClient();
	client.registerQuery(api.mcpServers.listMine, []);
	client.registerQuery(api.integrations.listMine, preferences);

	const installIntegration = vi.fn<LocalApi['installIntegration']>(async () =>
		kicad({ state: 'installing' })
	);

	const uninstallIntegration = vi.fn<LocalApi['uninstallIntegration']>(async () =>
		kicad({ enabled: true })
	);

	const setIntegrationEnabled = vi.fn<LocalApi['setIntegrationEnabled']>(
		async (_userId, id, enabled) => {
			client.registerQuery(api.integrations.listMine, [{ id, enabled }]);
		}
	);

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
					setIntegrationEnabled,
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

	return { installIntegration, uninstallIntegration, setIntegrationEnabled };
}

async function openIntegration(name: string) {
	const list = screen.getByRole('region', { name: 'Installed integrations' });
	const button = await within(list).findByRole('button', { name: new RegExp(`^${name}`) });
	await act(async () => fireEvent.click(button));
}

it('keeps account enablement separate from installing and uninstalling software', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let installed = false;
	const calls = mount(async () => [kicad(installed ? { state: 'ready', version: '10.0.1' } : {})]);
	fireEvent.click(
		within(screen.getByRole('list', { name: 'Available integrations' })).getByRole('button', {
			name: /^KiCad/
		})
	);
	fireEvent.click(screen.getByRole('switch', { name: 'Enable KiCad' }));
	expect(calls.setIntegrationEnabled).toHaveBeenCalledWith('user-a', 'kicad', true);
	expect(await screen.findByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();
	expect(calls.installIntegration).not.toHaveBeenCalled();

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
	expect(calls.setIntegrationEnabled).toHaveBeenCalledTimes(2);

	fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }));
	const list = screen.getByRole('region', { name: 'Installed integrations' });
	expect(await within(list).findByRole('button', { name: 'Install' })).toBeTruthy();
});

it('enables the account when installing from the list on another computer', async () => {
	const calls = mount(async () => [kicad()], {}, [{ id: 'kicad', enabled: true }]);
	const list = within(screen.getByRole('region', { name: 'Installed integrations' }));
	const install = await list.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	await act(async () => fireEvent.click(install));
	expect(calls.installIntegration).toHaveBeenCalledWith('user-a', 'kicad');
	expect(await list.findByRole('button', { name: 'Installing…' })).toHaveProperty('disabled', true);
	expect(list.getByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();
	expect(calls.setIntegrationEnabled).toHaveBeenCalledWith('user-a', 'kicad', true);
});

it('shows failed setup and preserves the preference when saving it fails', async () => {
	const setIntegrationEnabled = vi.fn<LocalApi['setIntegrationEnabled']>(async () => {
		throw new Error('Account unavailable.');
	});

	mount(async () => [kicad({ state: 'failed', error: 'Not enough disk space.' })], {
		setIntegrationEnabled
	});
	await openIntegration('KiCad');
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.getByText('Not enough disk space.')).toBeTruthy();
	fireEvent.click(screen.getByRole('switch', { name: 'Enable KiCad' }));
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
	expect(setMcpToolPolicy).toHaveBeenCalledWith('user-a', 'linear', 'create_issue', 'enabled');
	expect(within(control).getByRole('button', { name: 'Enabled', pressed: true })).toBeTruthy();
	await act(async () => {
		fireEvent.click(within(control).getByRole('button', { name: 'Disabled' }));
	});
	expect(await screen.findByText('Config is read-only.')).toBeTruthy();
	expect(within(control).getByRole('button', { name: 'Enabled', pressed: true })).toBeTruthy();
});
