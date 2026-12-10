import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api as convexApi } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type { GitHubStatus, IntegrationPreference } from '$lib/types/sprocket';
import { GitHubHosts, type GitHubApi } from './github-connector';

const signedIn: GitHubStatus = {
	install: { state: 'installed' },
	cliVersion: '2.81.0',
	hosts: [
		{ host: 'github.com', enabled: true, source: 'gitHubCli', login: 'octocat', problem: null },
		{ host: 'ghe.example.com', enabled: true, source: null, login: null, problem: null },
		{ host: 'ghe.env.test', enabled: true, source: 'environment', login: 'robot', problem: null }
	]
};

function mount(status: GitHubStatus = signedIn) {
	const convex = new ConvexTestClient();
	const setEnabled = vi.fn<(preference: IntegrationPreference) => Promise<null>>(async () => null);
	convex.handleMutation(convexApi.integrations.setEnabled, setEnabled);

	const api = {
		fetchGitHubStatus: vi.fn<GitHubApi['fetchGitHubStatus']>(async () => status),
		updateGitHubSettings: vi.fn<GitHubApi['updateGitHubSettings']>(async (_userId, update) => {
			status = {
				...status,
				hosts: status.hosts.map((host) =>
					host.host === update.host.host ? { ...host, enabled: update.host.enabled } : host
				)
			};

			return status;
		}),
		signOutGitHub: vi.fn<GitHubApi['signOutGitHub']>(async () => status),
		fetchConnectorSignIn: vi.fn<GitHubApi['fetchConnectorSignIn']>(async () => ({
			state: 'idle'
		})),
		startConnectorSignIn: vi.fn<GitHubApi['startConnectorSignIn']>(async () => ({
			state: 'waiting',
			url: 'https://github.com/login/device',
			code: 'ABCD-1234'
		})),
		cancelConnectorSignIn: vi.fn<GitHubApi['cancelConnectorSignIn']>(async () => ({
			state: 'idle'
		}))
	};

	render(
		<ConvexTestProvider client={convex}>
			<GitHubHosts userId="user-a" localApi={api} />
		</ConvexTestProvider>
	);

	return { ...api, setEnabled };
}

it('removes signed-in Enterprise hosts but leaves github.com to Uninstall', async () => {
	const api = mount({
		...signedIn,
		hosts: [
			...signedIn.hosts,
			{ host: 'ghe.acme.com', enabled: true, source: 'gitHubCli', login: 'hubot', problem: null }
		]
	});

	expect(await screen.findByText('Signed in as octocat · gh login')).toBeTruthy();
	expect(screen.getByText('Not signed in')).toBeTruthy();
	expect(screen.getByText('Signed in as robot · environment token')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
	await waitFor(() => expect(api.signOutGitHub).toHaveBeenCalledWith('user-a', 'ghe.acme.com'));
});

it('signs in to a new Enterprise host', async () => {
	const api = mount();

	fireEvent.click(await screen.findByRole('button', { name: 'Add a GitHub Enterprise host' }));
	fireEvent.change(screen.getByLabelText('Enterprise host'), {
		target: { value: ' GitHub.Acme.com ' }
	});
	fireEvent.submit(screen.getByLabelText('Enterprise host'));

	await waitFor(() =>
		expect(api.startConnectorSignIn).toHaveBeenCalledWith('user-a', {
			connector: 'github',
			host: 'github.acme.com'
		})
	);
	expect(await screen.findByText('ABCD-1234')).toBeTruthy();
});

it('turns one host off and back on', async () => {
	const api = mount();
	const hostSwitch = await screen.findByRole('switch', { name: 'Use github.com' });

	fireEvent.click(hostSwitch);
	await waitFor(() => {
		expect(api.updateGitHubSettings).toHaveBeenLastCalledWith('user-a', {
			host: { host: 'github.com', enabled: false }
		});
		expect(hostSwitch.getAttribute('aria-checked')).toBe('false');
	});
	fireEvent.click(hostSwitch);
	await waitFor(() => {
		expect(api.updateGitHubSettings).toHaveBeenLastCalledWith('user-a', {
			host: { host: 'github.com', enabled: true }
		});
		expect(hostSwitch.getAttribute('aria-checked')).toBe('true');
	});
});
