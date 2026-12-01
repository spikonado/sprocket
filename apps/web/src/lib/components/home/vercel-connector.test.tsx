import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api as convexApi } from '@convex/_generated/api';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type { VercelStatus } from '$lib/types/sprocket';
import VercelConnector, { type VercelApi } from './vercel-connector';

afterEach(() => {
	vi.useRealTimers();
});

function vercel(account: VercelStatus['account']): VercelStatus {
	return { install: { state: 'installed' }, version: '50.1.0', account };
}

function mount(status: VercelStatus) {
	const convex = new ConvexTestClient();
	convex.registerMutation(convexApi.integrations.setEnabled, null);

	const api = {
		fetchVercelStatus: vi.fn<VercelApi['fetchVercelStatus']>(async () => status),
		signOutVercel: vi.fn<VercelApi['signOutVercel']>(async () => vercel({ state: 'signedOut' })),
		fetchConnectorSignIn: vi.fn<VercelApi['fetchConnectorSignIn']>(async () => ({ state: 'idle' })),
		startConnectorSignIn: vi.fn<VercelApi['startConnectorSignIn']>(),
		cancelConnectorSignIn: vi.fn<VercelApi['cancelConnectorSignIn']>()
	};

	render(
		<ConvexTestProvider client={convex}>
			<VercelConnector userId="user-a" localApi={api} />
		</ConvexTestProvider>
	);

	return api;
}

it('shows a CLI installation failure as an alert', async () => {
	mount({
		...vercel({ state: 'signedOut' }),
		install: { state: 'failed', error: 'Could not install Vercel CLI.' }
	});

	expect((await screen.findByRole('alert')).textContent).toBe('Could not install Vercel CLI.');
});

it('shows the sign-in failure once the device flow fails', async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });

	const api = mount(vercel({ state: 'signedOut' }));
	api.startConnectorSignIn.mockResolvedValue({
		state: 'waiting',
		url: 'https://vercel.com/oauth/device?user_code=WXYZ',
		code: null
	});
	api.fetchConnectorSignIn.mockResolvedValue({
		state: 'failed',
		error: 'The sign-in timed out.'
	});

	fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
	expect(await screen.findByText('Finish signing in on vercel.com')).toBeTruthy();
	await act(() => vi.advanceTimersByTimeAsync(2000));
	expect((await screen.findByRole('alert')).textContent).toBe('The sign-in timed out.');
	expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
});

it('signs out of a Vercel CLI login', async () => {
	const api = mount(vercel({ state: 'signedIn', login: 'ada', source: 'cli' }));

	expect(await screen.findByText(/Signed in as ada$/)).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

	expect(api.signOutVercel).toHaveBeenCalledWith('user-a');
	await waitFor(() => expect(screen.getByText(/Not signed in$/)).toBeTruthy());
});
