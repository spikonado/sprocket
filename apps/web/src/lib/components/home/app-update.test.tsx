import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { ConvexTestClient, ConvexTestProvider, fixtureId } from '$lib/convex-test-client';
import { stubWebSocket } from '$lib/local/socket-test-support';
import type { UpdateState } from '$lib/updates';
import AppUpdate, { type IntegrationUpdatesApi } from './app-update';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	delete window.sprocketDesktopBridge;
});

const available: UpdateState = {
	method: 'package',
	status: 'available',
	currentVersion: '1.0.0',
	version: '1.1.0',
	error: null
};

function preferences(automaticAgentContinuation?: boolean): Partial<Doc<'uiPreferences'>> {
	return automaticAgentContinuation === undefined
		? {}
		: {
				_id: fixtureId<'uiPreferences'>('preferences-test'),
				_creationTime: 1,
				userId: 'user-test',
				theme: 'light',
				automaticAgentContinuation
			};
}

function mount(
	automaticAgentContinuation?: boolean,
	loading = false,
	localApi: IntegrationUpdatesApi | null = null
) {
	const client = new ConvexTestClient();

	if (!loading) {
		client.registerQuery(api.uiPreferences.getMine, preferences(automaticAgentContinuation));
	}

	vi.stubEnv('VITE_LOCAL_API_URL', 'http://127.0.0.1:7300');
	const sockets = stubWebSocket();

	const view = (userId: string) => (
		<ConvexTestProvider client={client}>
			<AppUpdate userId={userId} localApi={localApi} />
		</ConvexTestProvider>
	);

	const { rerender } = render(view('user-test'));
	sockets[0]?.open();

	const publish = (state: UpdateState) =>
		act(() => {
			sockets[0]?.receive({ type: 'event', id: 1, data: state });
		});

	const setContinuation = (enabled: boolean) =>
		act(() => client.registerQuery(api.uiPreferences.getMine, preferences(enabled)));

	return Object.assign(publish, {
		setContinuation,
		switchAccount: (id: string) => rerender(view(id))
	});
}

it('drops an install error and waits for a click once the server pushes the installed update', async () => {
	const fetcher = vi.fn().mockRejectedValueOnce(new Error('Connection lost'));
	vi.stubGlobal('fetch', fetcher);
	const publish = mount(true);
	publish(available);
	fireEvent.click(await screen.findByRole('button', { name: 'Update available' }));
	expect(await screen.findByText('Connection lost')).toBeTruthy();

	publish({ ...available, status: 'installed' });
	expect(screen.getByRole('button', { name: 'Restart Sprocket' })).toBeTruthy();
	expect(screen.queryByText('Connection lost')).toBeNull();
	expect(fetcher).toHaveBeenCalledTimes(1);
});
