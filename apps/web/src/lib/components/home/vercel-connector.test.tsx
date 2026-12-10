import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { VercelStatus } from '$lib/types/sprocket';
import VercelConnector, { type VercelApi } from './vercel-connector';

function vercel(account: VercelStatus['account']): VercelStatus {
	return { install: { state: 'installed' }, version: '50.1.0', account };
}

function mount(status: VercelStatus) {
	const api = {
		fetchVercelStatus: vi.fn<VercelApi['fetchVercelStatus']>(async () => status),
		fetchConnectorSignIn: vi.fn<VercelApi['fetchConnectorSignIn']>(async () => ({ state: 'idle' })),
		startConnectorSignIn: vi.fn<VercelApi['startConnectorSignIn']>(),
		cancelConnectorSignIn: vi.fn<VercelApi['cancelConnectorSignIn']>()
	};

	render(<VercelConnector userId="user-a" localApi={api} />);

	return api;
}

it('shows a CLI installation failure as an alert', async () => {
	mount({
		...vercel({ state: 'signedOut' }),
		install: { state: 'failed', error: 'Could not install Vercel CLI.' }
	});

	expect((await screen.findByRole('alert')).textContent).toBe('Could not install Vercel CLI.');
});

it('shows the Vercel CLI account', async () => {
	mount(vercel({ state: 'signedIn', login: 'ada', source: 'cli' }));

	expect(await screen.findByText(/Signed in as ada$/)).toBeTruthy();
});
