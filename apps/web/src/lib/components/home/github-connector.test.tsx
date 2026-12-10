import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { GitHubStatus } from '$lib/types/sprocket';
import GitHubConnector, { type GitHubApi } from './github-connector';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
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

	render(<GitHubConnector userId="user-a" localApi={api} />);

	return api;
}

it('shows how each host signs in', async () => {
	mount();

	expect(await screen.findByText('Signed in as octocat · gh login')).toBeTruthy();
	expect(screen.getByText('Not signed in')).toBeTruthy();
	expect(screen.getByText('Signed in as robot · environment token')).toBeTruthy();
	expect(screen.getAllByRole('switch')).toHaveLength(3);
});

it('shows a CLI installation failure as an alert', async () => {
	mount({ ...signedIn, install: { state: 'failed', error: 'Could not install GitHub CLI.' } });

	expect((await screen.findByRole('alert')).textContent).toBe('Could not install GitHub CLI.');
});

it('adds an Enterprise host with a device code and refreshes once it finishes', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const replace = vi.fn();
	vi.stubGlobal(
		'open',
		vi.fn(() => ({
			closed: false,
			close: vi.fn(),
			location: { replace },
			opener: null
		}))
	);
	const api = mount();

	fireEvent.click(await screen.findByRole('button', { name: 'Add a GitHub Enterprise host' }));
	fireEvent.change(screen.getByLabelText('Enterprise host'), {
		target: { value: ' GitHub.Acme.com ' }
	});
	fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

	await waitFor(() =>
		expect(api.startConnectorSignIn).toHaveBeenCalledWith('user-a', {
			connector: 'github',
			host: 'github.acme.com'
		})
	);
	expect(await screen.findByText('ABCD-1234')).toBeTruthy();
	expect(replace).toHaveBeenCalledWith('https://github.com/login/device');
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect(api.fetchConnectorSignIn).toHaveBeenCalledWith('user-a', {
		connector: 'github',
		host: 'github.acme.com'
	});
	await waitFor(() => expect(api.fetchGitHubStatus).toHaveBeenCalledTimes(2));
	expect(screen.queryByText('ABCD-1234')).toBeNull();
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
