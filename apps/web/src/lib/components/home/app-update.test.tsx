import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { ConvexTestClient, ConvexTestProvider, fixtureId } from '$lib/convex-test-client';
import { stubWebSocket } from '$lib/local/socket-test-support';
import type { IntegrationBundleStatus, ProviderCliUpdate } from '$lib/types/sprocket';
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

it('installs a package update on the first click and prevents another request while busy', async () => {
	const installation = Promise.withResolvers<Response>();
	const fetcher = vi.fn().mockReturnValueOnce(installation.promise);

	vi.stubGlobal('fetch', fetcher);
	mount(false)(available);

	const button = await screen.findByRole('button', { name: 'Update available' });

	fireEvent.click(button);
	expect(fetcher).toHaveBeenCalledWith(
		expect.stringContaining('/api/update/install'),
		expect.objectContaining({ method: 'POST' })
	);
	expect(button).toHaveProperty('disabled', true);
	fireEvent.click(button);
	expect(fetcher).toHaveBeenCalledTimes(1);

	await act(async () => installation.resolve(Response.json({ ...available, status: 'installed' })));
	expect(screen.getByRole('button', { name: 'Restart Sprocket' })).toHaveProperty(
		'disabled',
		false
	);
});

const outdatedKiCad: IntegrationBundleStatus = {
	id: 'kicad',
	name: 'KiCad',
	description: 'Design PCBs',
	state: 'installed',
	updateAvailable: true,
	version: '10.0.1'
};

const outdatedConnectors = [
	{
		...outdatedKiCad,
		id: 'github',
		name: 'GitHub',
		state: 'failed',
		error: 'GitHub CLI download failed',
		updateAvailable: false,
		version: null
	},
	{ ...outdatedKiCad, id: 'vercel', name: 'Vercel', version: null },
	outdatedKiCad
] satisfies IntegrationBundleStatus[];

function outdatedConnector(id: string) {
	const connector = outdatedConnectors.find((connector) => connector.id === id);

	if (!connector) throw new Error(`Unexpected integration: ${id}`);

	return connector;
}

function connectorApi() {
	return {
		fetchIntegrationBundles: vi.fn().mockResolvedValue(outdatedConnectors),
		updateIntegration: vi
			.fn<IntegrationUpdatesApi['updateIntegration']>()
			.mockImplementation(async (_userId, id) => ({
				...outdatedConnector(id),
				state: 'installing'
			})),
		fetchProviderCliUpdates: vi.fn().mockResolvedValue([] satisfies ProviderCliUpdate[]),
		updateProviderCli: vi
			.fn<IntegrationUpdatesApi['updateProviderCli']>()
			.mockImplementation(async (_userId, id) => ({
				...outdatedClaudeCode,
				id,
				installing: true
			}))
	};
}

const outdatedClaudeCode: ProviderCliUpdate = {
	id: 'claude-code',
	name: 'Claude Code',
	installing: false,
	updateAvailable: true,
	error: null
};

it.each(['outdated', 'failed'])(
	'updates every %s integration and provider CLI when Sprocket itself is current',
	async (state) => {
		const localApi = connectorApi();

		localApi.fetchProviderCliUpdates.mockResolvedValue([
			{ ...outdatedClaudeCode, error: state === 'failed' ? 'Installer failed' : null },
			{ ...outdatedClaudeCode, id: 'muse', name: 'Muse Code', updateAvailable: false }
		]);

		if (state === 'failed') {
			localApi.fetchIntegrationBundles.mockResolvedValue(
				outdatedConnectors.map((connector) => ({
					...connector,
					state: 'failed',
					error: 'Update failed',
					updateAvailable: true,
					version: null
				}))
			);
		}

		localApi.updateIntegration.mockImplementation(async (_userId, id) => ({
			...outdatedConnector(id),
			state: 'installing',
			updateAvailable: false
		}));

		mount(true, false, localApi)({ ...available, status: 'idle', version: null });

		const button = await screen.findByRole('button', {
			name: state === 'failed' ? 'Retry update' : 'Update available'
		});

		await waitFor(() =>
			expect(button.title).toBe('Vercel integration, KiCad integration, Claude Code')
		);

		await act(async () => fireEvent.click(button));
		expect(localApi.updateIntegration.mock.calls).toEqual([
			['user-test', 'vercel'],
			['user-test', 'kicad']
		]);
		expect(localApi.updateProviderCli.mock.calls).toEqual([['user-test', 'claude-code']]);
		expect(screen.getByRole('button', { name: 'Installing update…' })).toHaveProperty(
			'disabled',
			true
		);
	}
);

it('updates Sprocket and integrations together and restarts only after all finish', async () => {
	const fetcher = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ ...available, status: 'installing' }))
		.mockRejectedValueOnce(new Error('Restart failed'));

	vi.stubGlobal('fetch', fetcher);
	const localApi = connectorApi();
	const publish = mount(true, false, localApi);
	publish(available);
	const button = await screen.findByRole('button', { name: 'Update available' });
	await waitFor(() =>
		expect(button.title).toBe('Sprocket 1.1.0, Vercel integration, KiCad integration')
	);

	vi.useFakeTimers();
	await act(async () => fireEvent.click(button));
	expect(fetcher).toHaveBeenCalledWith(
		expect.stringContaining('/api/update/install'),
		expect.objectContaining({ method: 'POST' })
	);
	expect(localApi.updateIntegration).toHaveBeenCalledTimes(2);

	publish({ ...available, status: 'installed' });
	expect(screen.getByRole('button', { name: 'Installing update…' })).toBeTruthy();
	expect(fetcher).toHaveBeenCalledTimes(1);

	const accountLoad = Promise.withResolvers<IntegrationBundleStatus[]>();
	localApi.fetchIntegrationBundles.mockReturnValueOnce(accountLoad.promise);
	await act(async () => publish.switchAccount('user-next'));
	expect(screen.getByRole('button', { name: 'Restart Sprocket' })).toHaveProperty('disabled', true);
	expect(fetcher).toHaveBeenCalledTimes(1);
	await act(async () =>
		accountLoad.resolve(
			outdatedConnectors.map((connector) => ({ ...connector, state: 'installing' }))
		)
	);

	localApi.fetchIntegrationBundles.mockResolvedValue(
		outdatedConnectors.map((connector) => ({
			...connector,
			state: connector.id === 'kicad' ? 'installing' : 'installed',
			updateAvailable: connector.id === 'kicad'
		}))
	);
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(screen.getByRole('button', { name: 'Installing update…' })).toHaveProperty(
		'disabled',
		true
	);
	expect(fetcher).toHaveBeenCalledTimes(1);

	localApi.fetchIntegrationBundles.mockResolvedValue(
		outdatedConnectors.map((connector) => ({
			...connector,
			updateAvailable: false
		}))
	);
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(fetcher).toHaveBeenNthCalledWith(
		2,
		expect.stringContaining('/api/update/restart'),
		expect.objectContaining({ method: 'POST' })
	);
	expect(screen.getByRole('alert').textContent).toBe('Restart failed');
	expect(screen.getByRole('button', { name: 'Restart Sprocket' })).toHaveProperty(
		'disabled',
		false
	);
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(fetcher).toHaveBeenCalledTimes(2);
});

it('keeps restart blocked after an integration load fails until a refresh succeeds', async () => {
	const fetcher = vi.fn().mockRejectedValue(new Error('Restart failed'));
	vi.stubGlobal('fetch', fetcher);
	const localApi = connectorApi();
	localApi.fetchIntegrationBundles.mockRejectedValueOnce(new Error('Integrations unavailable'));
	vi.useFakeTimers();
	const publish = mount(true, false, localApi);
	await act(async () => publish({ ...available, status: 'installed' }));
	expect(screen.getByRole('alert').textContent).toBe('Integrations unavailable');
	const button = screen.getByRole('button', { name: 'Restart Sprocket' });
	expect(button).toHaveProperty('disabled', true);

	localApi.fetchIntegrationBundles.mockResolvedValue([]);
	await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
	expect(screen.queryByRole('alert')).toBeNull();
	expect(button).toHaveProperty('disabled', false);
	await act(async () => fireEvent.click(button));
	expect(fetcher).toHaveBeenCalledWith(
		expect.stringContaining('/api/update/restart'),
		expect.objectContaining({ method: 'POST' })
	);
});

it('installs outdated integrations before restarting into an installed update', async () => {
	const fetcher = vi.fn();
	vi.stubGlobal('fetch', fetcher);
	const localApi = connectorApi();
	mount(false, false, localApi)({ ...available, status: 'installed' });
	const button = await screen.findByRole('button', { name: 'Update available' });

	await act(async () => fireEvent.click(button));
	expect(screen.queryByRole('dialog')).toBeNull();
	expect(localApi.updateIntegration).toHaveBeenCalledTimes(2);
	expect(fetcher).not.toHaveBeenCalled();
});

it.each([
	['request', 'vercel'],
	['installation', 'kicad']
] as const)(
	'waits for concurrent updates before retrying %s errors for %s',
	async (failure, failedId) => {
		const localApi = connectorApi();
		const installation = Promise.withResolvers<IntegrationBundleStatus>();
		const pendingId = failedId === 'kicad' ? 'vercel' : 'kicad';
		localApi.updateIntegration.mockImplementation(async (_userId, id) => {
			if (id === pendingId) return installation.promise;

			if (id !== failedId) return { ...outdatedConnector(id), updateAvailable: false };

			if (failure === 'request') throw new Error('Download failed');

			return {
				...outdatedConnector(id),
				state: 'failed',
				error: 'Download failed',
				updateAvailable: true
			};
		});
		mount(true, false, localApi)({ ...available, status: 'idle', version: null });
		const button = await screen.findByRole('button', { name: 'Update available' });
		await act(async () => fireEvent.click(button));
		expect(button).toHaveProperty('disabled', true);
		fireEvent.click(button);
		expect(localApi.updateIntegration).toHaveBeenCalledTimes(2);

		await act(async () =>
			installation.resolve({ ...outdatedConnector(pendingId), updateAvailable: false })
		);
		expect(screen.getByRole('alert').textContent).toBe('Download failed');

		const retry = screen.getByRole('button', {
			name: failure === 'request' ? 'Update available' : 'Retry update'
		});

		expect(retry.title).toBe(`${outdatedConnector(failedId).name} integration`);
		expect(retry).toHaveProperty('disabled', false);

		localApi.updateIntegration.mockResolvedValue({
			...outdatedConnector(failedId),
			updateAvailable: false
		});
		await act(async () => fireEvent.click(retry));
		expect(localApi.updateIntegration.mock.calls).toEqual([
			['user-test', 'vercel'],
			['user-test', 'kicad'],
			['user-test', failedId]
		]);
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.queryByRole('alert')).toBeNull();
	}
);

it('offers the Sprocket restart once an integration update has failed', async () => {
	const localApi = connectorApi();
	localApi.fetchIntegrationBundles.mockResolvedValue([
		{ ...outdatedKiCad, state: 'failed', error: 'Download failed', updateAvailable: true }
	]);
	mount(true, false, localApi)({ ...available, status: 'installed' });
	expect(await screen.findByText('Download failed')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Restart Sprocket' })).toBeTruthy();
});

it('restarts once the update installs when automatic continuation is on', async () => {
	const restarted = Promise.withResolvers<Response>();

	const fetcher = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ ...available, status: 'installing' }))
		.mockReturnValueOnce(restarted.promise);

	vi.stubGlobal('fetch', fetcher);
	const publish = mount(true);
	publish(available);
	await act(async () =>
		fireEvent.click(await screen.findByRole('button', { name: 'Update available' }))
	);
	publish({ ...available, status: 'installed' });
	expect(fetcher).toHaveBeenNthCalledWith(
		2,
		expect.stringContaining('/api/update/restart'),
		expect.objectContaining({ method: 'POST' })
	);
	expect(screen.queryByRole('dialog')).toBeNull();
	await act(async () => restarted.reject(new Error('Restart failed')));
	expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([undefined, true])(
	'restarts without confirmation when automatic continuation is %s',
	async (enabled) => {
		const restarted = Promise.withResolvers<Response>();
		const fetcher = vi.fn().mockReturnValueOnce(restarted.promise);

		vi.stubGlobal('fetch', fetcher);
		mount(enabled)({ ...available, status: 'installed' });
		const button = await screen.findByRole('button', { name: 'Restart Sprocket' });
		await act(async () => fireEvent.click(button));
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(fetcher).toHaveBeenCalledWith(
			expect.stringContaining('/api/update/restart'),
			expect.objectContaining({ method: 'POST' })
		);
		expect(button).toHaveProperty('disabled', true);
		expect(button.textContent).toBe('Restarting Sprocket...');
		fireEvent.click(button);
		expect(fetcher).toHaveBeenCalledTimes(1);
		await act(async () => restarted.reject(new Error('Restart failed')));
		expect(screen.getByRole('alert').textContent).toBe('Restart failed');
	}
);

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

it.each([
	['the install reports an error', true, { ...available, status: 'error' as const }],
	['automatic continuation is turned on after the click', false, null]
])('waits for a click to restart when %s', async (_, enabled, failure) => {
	const fetcher = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ ...available, status: 'installing' }));

	vi.stubGlobal('fetch', fetcher);
	const publish = mount(enabled);
	publish(available);
	await act(async () =>
		fireEvent.click(await screen.findByRole('button', { name: 'Update available' }))
	);

	if (failure) publish(failure);

	publish({ ...available, status: 'installed' });
	publish.setContinuation(true);
	expect(screen.getByRole('button', { name: 'Restart Sprocket' })).toBeTruthy();
	expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
	['off', false, false],
	['loading', undefined, true]
])(
	'confirms restart while automatic continuation is %s and lets the user cancel',
	async (_, enabled, loading) => {
		const fetcher = vi.fn().mockRejectedValueOnce(new Error('Restart failed'));

		vi.stubGlobal('fetch', fetcher);
		mount(enabled, loading)({ ...available, status: 'installed' });
		const button = await screen.findByRole('button', { name: 'Restart Sprocket' });
		await act(async () => fireEvent.click(button));
		const dialog = screen.getByRole('dialog', { name: 'Restart Sprocket?' });
		expect(dialog.textContent).toContain('Restarting interrupts active agents');
		expect(fetcher).not.toHaveBeenCalled();
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(fetcher).not.toHaveBeenCalled();
		await act(async () => fireEvent.click(button));
		await act(async () =>
			fireEvent.click(
				within(screen.getByRole('dialog')).getByRole('button', { name: 'Restart Sprocket' })
			)
		);
		expect(fetcher).toHaveBeenCalledTimes(1);
	}
);

it('uses the same confirmation before a desktop restart', async () => {
	const install = vi
		.fn()
		.mockResolvedValue({ ...available, method: 'desktop', status: 'installing' });

	window.sprocketDesktopBridge = {
		takeWorkspaceLaunch: async () => null,
		onWorkspaceLaunch: () => () => {},
		openExternal: async () => {},
		focusWindow: async () => true,
		setUnsavedChanges: async () => {},
		updates: {
			getState: async () => ({ ...available, method: 'desktop', status: 'downloaded' }),
			download: vi.fn(),
			install,
			onState: () => () => {}
		}
	};
	mount(false);
	const button = await screen.findByRole('button', { name: 'Restart to update' });
	await act(async () => fireEvent.click(button));
	expect(install).not.toHaveBeenCalled();
	await act(async () =>
		fireEvent.click(
			within(screen.getByRole('dialog')).getByRole('button', { name: 'Restart Sprocket' })
		)
	);
	expect(install).toHaveBeenCalledTimes(1);
});
