import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type {
	IntegrationBundleStatus,
	IntegrationPreference,
	IntegrationSetupState,
	LocalApi,
	McpConnector
} from '$lib/types/sprocket';
import SettingsConnectors, { type ConnectorsApi } from './settings-connectors';

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

function kicad(
	setup: IntegrationSetupState = { state: 'notInstalled' },
	version: string | null = null
): IntegrationBundleStatus {
	return {
		id: 'kicad',
		name: 'KiCad',
		description: 'Design PCBs',
		updateAvailable: false,
		version,
		...setup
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
					fetchIntegrationBundle: async (userId, id) =>
						(await fetchIntegrationBundles(userId)).find((bundle) => bundle.id === id) ?? kicad(),
					installIntegration,
					uninstallIntegration,
					submitIntegrationCode: unused,
					cancelIntegrationSignIn: unused,
					fetchGitHubStatus: unused,
					updateGitHubSettings: unused,
					signOutGitHub: unused,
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

it('enables a disabled integration on install and keeps the preference after uninstall', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let installed = false;

	const calls = mount(
		async () => [installed ? kicad({ state: 'installed' }, '10.0.1') : kicad()],
		{},
		[{ id: 'built-in:kicad', enabled: false }]
	);

	await openAvailable('KiCad');
	expect(screen.queryByRole('switch', { name: 'Enable KiCad' })).toBeNull();
	const install = await screen.findByRole('button', { name: 'Install' });
	await waitFor(() => expect(install).toHaveProperty('disabled', false));
	await act(async () => fireEvent.click(install));
	expect(calls.setEnabled).toHaveBeenCalledWith({ id: 'built-in:kicad', enabled: true });
	expect(calls.installIntegration).toHaveBeenCalledWith('user-a', 'kicad');
	expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveProperty(
		'disabled',
		true
	);
	installed = true;
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(await screen.findByRole('switch', { name: 'Enable KiCad', checked: true })).toBeTruthy();

	installed = false;
	fireEvent.click(screen.getByRole('button', { name: 'Uninstall' }));
	expect(calls.uninstallIntegration).toHaveBeenCalledWith('user-a', 'kicad');
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(calls.setEnabled).toHaveBeenCalledTimes(1);

	fireEvent.click(screen.getByRole('button', { name: 'Back to integrations' }));
	const list = screen.getByRole('list', { name: 'Available integrations' });
	expect(await within(list).findByRole('button', { name: /^KiCad/ })).toBeTruthy();
});

it('waits for account preferences and preserves them when saving fails', async () => {
	const { client } = mount(async () => [kicad({ state: 'installed' }, '10.0.1')], {}, null);

	client.handleMutation(api.integrations.setEnabled, async () => {
		throw new Error('Account unavailable.');
	});

	const list = await screen.findByRole('region', { name: 'Installed integrations' });
	expect(await within(list).findByRole('switch', { name: 'Enable KiCad' })).toHaveProperty(
		'disabled',
		true
	);
	await openIntegration('KiCad');
	expect(await screen.findByRole('button', { name: 'Uninstall' })).toBeTruthy();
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

it('signs in right after installing, with a pasted code, and reports a failed sign-in', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.spyOn(window, 'open').mockReturnValue(null);

	const googleCloud = (setup: IntegrationSetupState): IntegrationBundleStatus => ({
		id: 'google-cloud',
		name: 'Google Cloud',
		description: 'Deploy Google Cloud services.',
		updateAvailable: false,
		version: setup.state === 'installed' ? '550.0.0' : null,
		...setup
	});

	const waiting = googleCloud({
		state: 'signingIn',
		prompt: {
			kind: 'link',
			url: 'https://accounts.google.com/o/oauth2/auth',
			code: null,
			acceptsCode: true
		}
	});

	let status = googleCloud({ state: 'notInstalled' });

	const submitIntegrationCode = vi.fn<LocalApi['submitIntegrationCode']>(async () => {
		status = googleCloud({ state: 'failed', error: 'Invalid authorization code.' });

		return status;
	});

	mount(async () => [status], {
		fetchIntegrationBundle: async () => status,
		installIntegration: async () => {
			status = waiting;

			return status;
		},
		submitIntegrationCode
	});

	await openAvailable('Google Cloud');
	const buttons = await screen.findAllByRole('button', { name: /Install|Sign in/ });
	expect(buttons.map((button) => button.textContent)).toEqual(['Install']);
	await act(async () => fireEvent.click(buttons[0]));

	expect(await screen.findByRole('button', { name: 'Signing in…' })).toHaveProperty(
		'disabled',
		true
	);
	fireEvent.change(screen.getByLabelText('Paste the code from accounts.google.com'), {
		target: { value: '4/0Ab-code' }
	});
	await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue' })));
	expect(submitIntegrationCode).toHaveBeenCalledWith('user-a', 'google-cloud', '4/0Ab-code');

	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(await screen.findByRole('button', { name: 'Install' })).toBeTruthy();
	expect(screen.getByRole('alert').textContent).toBe('Invalid authorization code.');
});
