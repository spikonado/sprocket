import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api as convexApi } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type { GitHubStatus, IntegrationPreference } from '$lib/types/sprocket';
import GitHubConnector, { type GitHubApi } from './github-connector';

afterEach(() => {
	vi.useRealTimers();
});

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
			<GitHubConnector userId="user-a" localApi={api} />
		</ConvexTestProvider>
	);

	return { ...api, setEnabled };
}

it('shows how each host signs in', async () => {
	mount();

	expect(await screen.findByText('Signed in as octocat · gh login')).toBeTruthy();
	expect(screen.getByText('Not signed in')).toBeTruthy();
	expect(screen.getByText('Signed in as robot · environment token')).toBeTruthy();
	expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1);
	expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
});

it('shows a CLI installation failure as an alert', async () => {
	mount({ ...signedIn, install: { state: 'failed', error: 'Could not install GitHub CLI.' } });

	expect((await screen.findByRole('alert')).textContent).toBe('Could not install GitHub CLI.');
});

it('turns GitHub on, signs in to a host with a device code, and refreshes once it finishes', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const api = mount();

	fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));

	expect(api.setEnabled).toHaveBeenCalledWith({ id: 'built-in:github', enabled: true });
	await waitFor(() =>
		expect(api.startConnectorSignIn).toHaveBeenCalledWith('user-a', {
			connector: 'github',
			host: 'ghe.example.com'
		})
	);
	expect(await screen.findByText('ABCD-1234')).toBeTruthy();
	expect(screen.getByRole('link', { name: 'Open github.com' })).toHaveProperty(
		'href',
		'https://github.com/login/device'
	);
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(api.fetchConnectorSignIn).toHaveBeenCalledWith('user-a', {
		connector: 'github',
		host: 'ghe.example.com'
	});
	await waitFor(() => expect(api.fetchGitHubStatus).toHaveBeenCalledTimes(2));
	expect(screen.queryByText('ABCD-1234')).toBeNull();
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
