// @vitest-environment-options {"url":"https://sprocket.test/"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { ConvexTestClient, ConvexTestProvider } from '$lib/convex-test-client';
import type {
	ChatGptStatus,
	ClaudeCodeStatus,
	GrokStatus,
	LocalApi,
	MuseStatus
} from '$lib/types/sprocket';
import type { ConnectableProvider } from '$lib/chat/providers';
import SettingsCredentials from './settings-credentials';

const noApiKeysSaved = {
	openai: false,
	anthropic: false,
	vercel: false,
	openrouter: false,
	opencode: false,
	'opencode-go': false,
	morph: false,
	google: false,
	xai: false,
	vertex: false,
	neon: false
};

const loginWindow = {
	opener: window,
	close: vi.fn(),
	location: { replace: vi.fn() }
};

const openLoginWindow = vi.fn<() => typeof loginWindow | null>(() => loginWindow);

beforeEach(() => {
	openLoginWindow.mockReset().mockReturnValue(loginWindow);
	loginWindow.close.mockReset();
	loginWindow.location.replace.mockReset();
	loginWindow.opener = window;
	vi.stubGlobal('open', openLoginWindow);
	vi.stubGlobal('sprocketDesktopBridge', undefined);
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function statusFixture(overrides: Partial<ChatGptStatus> = {}): ChatGptStatus {
	return {
		accounts: [],
		loginAvailable: true,
		...overrides
	};
}

function claudeCodeFixture(overrides: Partial<ClaudeCodeStatus> = {}): ClaudeCodeStatus {
	return {
		state: 'installed',
		version: '2.1.300',
		minimumVersion: '2.1.257',
		installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
		error: null,
		...overrides
	};
}

function museFixture(overrides: Partial<MuseStatus> = {}): MuseStatus {
	return {
		state: 'signedOut',
		version: '1.0.0',
		minimumVersion: '1.0.0',
		installCommand: 'curl -fsSL https://muse.test/install.sh | bash',
		account: null,
		error: null,
		...overrides
	};
}

function grokFixture(overrides: Partial<GrokStatus> = {}): GrokStatus {
	return {
		connected: false,
		account: null,
		loginAvailable: true,
		...overrides
	};
}

function createChatGptApi(overrides: Partial<LocalApi> = {}): LocalApi {
	const unused = () => Promise.reject(new Error('unexpected desktop API call'));

	return {
		ensureBrowser: unused,
		browserDashboardUrl: 'https://sprocket.test/api/browser/dashboard/',
		watchBrowserStatus: unused,
		watchBrowserSession: vi.fn(() => new Promise<void>(() => {})),
		watchRunningCommands: vi.fn(() => new Promise<void>(() => {})),
		terminateCommand: vi.fn(async () => ({ terminated: true })),
		browseFilesystem: unused,
		listLocalFolders: unused,
		listWorkspaceSkills: unused,
		searchWorkspace: unused,
		watchWorkspaceFiles: unused,
		workspaceEntryKind: unused,
		watchWorkspaceFile: unused,
		kicadModels: unused,
		kicadScene: unused,
		kicadSchematic: unused,
		kicadSchematicNets: unused,
		watchKicadSchematic: unused,
		writeWorkspaceFile: unused,
		createWorkspaceFile: unused,
		renameWorkspaceFile: unused,
		deleteWorkspaceFile: unused,
		resolveWorkspacePath: unused,
		listProjectAttachments: unused,
		attachProject: unused,
		removeProject: unused,
		runAgent: unused,
		fetchTranscriptRows: unused,
		fetchTranscriptRow: unused,
		watchTranscript: unused,
		watchTranscriptWork: unused,
		watchTranscriptItem: unused,
		transcriptAttachmentUrl: () => '',
		uploadTranscriptAttachment: unused,
		discardTranscriptAttachment: unused,
		openArtifact: unused,
		deleteArtifact: unused,
		watchArtifactSync: unused,
		requestRunCancellation: unused,
		regenerateThreadTitle: unused,
		listLocalThreadCopies: unused,
		deleteLocalThreadCopy: unused,
		fetchPullRequestStates: unused,
		startAccountSession: unused,
		endAccountSession: unused,
		fetchChatGptStatus: async () => statusFixture(),
		startChatGptBrowserLogin: unused,
		fetchChatGptBrowserLoginResult: unused,
		finishChatGptBrowserLogin: unused,
		cancelChatGptBrowserLogin: async () => {},
		reorderChatGptAccounts: unused,
		disconnectChatGptAccount: unused,
		fetchGitHubStatus: unused,
		updateGitHubSettings: unused,
		cloneRepository: unused,
		createGitHubRepository: unused,
		signOutGitHub: unused,
		fetchConnectorSignIn: unused,
		startConnectorSignIn: unused,
		cancelConnectorSignIn: unused,
		fetchIntegrationBundles: unused,
		fetchIntegrationBundle: unused,
		installIntegration: unused,
		updateIntegration: unused,
		submitIntegrationCode: unused,
		cancelIntegrationSignIn: unused,
		uninstallIntegration: unused,
		fetchMcpConnectors: unused,
		addMcpConnector: unused,
		removeMcpConnector: unused,
		fetchMcpTools: unused,
		setMcpToolPolicy: unused,
		fetchClaudeCodeStatus: async () => claudeCodeFixture(),
		installClaudeCode: unused,
		startClaudeCodeLogin: unused,
		finishClaudeCodeLogin: unused,
		cancelClaudeCodeLogin: async () => {},
		fetchMuseStatus: async () => museFixture(),
		installMuse: unused,
		startMuseLogin: unused,
		cancelMuseLogin: async () => {},
		fetchProviderCliUpdates: async () => [],
		updateProviderCli: unused,
		fetchGrokStatus: async () => grokFixture(),
		startGrokLogin: unused,
		cancelGrokLogin: async () => {},
		disconnectGrok: unused,
		...overrides
	};
}

function mount(
	client: ConvexTestClient,
	{
		provider = 'chatgpt',
		apiKeysSaved = noApiKeysSaved,
		claudeTokenSaved = false,
		claudeCodeStatus = claudeCodeFixture(),
		museStatus = museFixture(),
		grokStatus = grokFixture(),
		chatGptStatus = statusFixture(),
		localApi = createChatGptApi()
	}: {
		provider?: ConnectableProvider;
		apiKeysSaved?: typeof noApiKeysSaved;
		claudeTokenSaved?: boolean;
		claudeCodeStatus?: ClaudeCodeStatus;
		museStatus?: MuseStatus;
		grokStatus?: GrokStatus | null;
		chatGptStatus?: ChatGptStatus;
		localApi?: LocalApi;
	} = {}
) {
	const onConfigurationChange = vi.fn();
	const onProviderConnected = vi.fn();
	const onSignOutWarning = vi.fn();
	const onProviderRemoved = vi.fn();
	const onChatGptStatusChange = vi.fn();
	const onClaudeCodeStatusChange = vi.fn();
	const onMuseStatusChange = vi.fn();
	const onGrokStatusChange = vi.fn();

	function Harness() {
		const [status, setStatus] = useState(chatGptStatus);
		const [claudeStatus, setClaudeStatus] = useState(claudeCodeStatus);
		const [currentMuseStatus, setMuseStatus] = useState(museStatus);
		const [currentGrokStatus, setGrokStatus] = useState(grokStatus);

		return (
			<SettingsCredentials
				provider={provider}
				userId="user-a"
				localApi={localApi}
				apiKeysSaved={apiKeysSaved}
				azureSaved={false}
				models={[]}
				claudeTokenSaved={claudeTokenSaved}
				claudeCodeStatus={claudeStatus}
				claudeCodeStatusError={null}
				museStatus={currentMuseStatus}
				museStatusError={null}
				grokStatus={currentGrokStatus}
				grokLoading={false}
				grokStatusError={null}
				chatGptStatus={status}
				chatGptLoading={false}
				chatGptStatusError={null}
				loading={false}
				loadError={null}
				onChatGptStatusChange={(next) => {
					setStatus(next);
					onChatGptStatusChange(next);
				}}
				onClaudeCodeStatusChange={(next) => {
					setClaudeStatus(next);
					onClaudeCodeStatusChange(next);
				}}
				onMuseStatusChange={(next) => {
					setMuseStatus(next);
					onMuseStatusChange(next);
				}}
				onGrokStatusChange={(next) => {
					setGrokStatus(next);
					onGrokStatusChange(next);
				}}
				onConfigurationChange={onConfigurationChange}
				onProviderConnected={onProviderConnected}
				onSignOutWarning={onSignOutWarning}
				onProviderRemoved={onProviderRemoved}
			/>
		);
	}

	const view = render(
		<ConvexTestProvider client={client}>
			<Harness />
		</ConvexTestProvider>
	);

	return {
		...view,
		onConfigurationChange,
		onProviderConnected,
		onSignOutWarning,
		onProviderRemoved,
		onChatGptStatusChange,
		onClaudeCodeStatusChange,
		onMuseStatusChange,
		onGrokStatusChange
	};
}

it('signs in to Grok with a device code and waits until Grok is connected', async () => {
	vi.useFakeTimers();

	const ready = grokFixture({
		connected: true,
		account: 'a@x.ai',
		login: {
			loginId: 'login-1',
			verificationUrl: 'https://accounts.x.ai/device',
			userCode: 'ABCD-EFGH'
		}
	});

	const fetchGrokStatus = vi
		.fn<() => Promise<GrokStatus>>()
		.mockResolvedValueOnce(grokFixture())
		.mockResolvedValue(ready);

	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		localApi: createChatGptApi({
			startGrokLogin: async () => ({
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			}),
			fetchGrokStatus
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(screen.getByText('ABCD-EFGH')).toBeTruthy();
	expect(loginWindow.location.replace).toHaveBeenCalledWith('https://accounts.x.ai/device');
	expect(loginWindow.opener).toBeNull();
	expect(screen.getByRole('link', { name: 'Open accounts.x.ai' })).toHaveProperty(
		'href',
		'https://accounts.x.ai/device'
	);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(4_000);
	});
	expect(view.onGrokStatusChange).toHaveBeenLastCalledWith(ready);
	expect(view.onProviderConnected).toHaveBeenCalledWith('grok');
	expect(screen.getByText('Connected as a@x.ai')).toBeTruthy();
	expect(screen.queryByText('ABCD-EFGH')).toBeNull();
	expect(screen.getByRole('button', { name: 'Sign out' }).hasAttribute('disabled')).toBe(false);
});

it('opens desktop sign-in without creating a browser popup', async () => {
	vi.useFakeTimers();
	const openExternal = vi.fn(async () => {});
	vi.stubGlobal('sprocketDesktopBridge', { openExternal });

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: async () => ({
			state: 'state-1',
			authorizeUrl: 'https://auth.openai.test/authorize'
		}),
		fetchChatGptBrowserLoginResult: () => new Promise(() => {})
	});

	mount(new ConvexTestClient(), { localApi });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	});
	expect(openExternal).toHaveBeenCalledWith('https://auth.openai.test/authorize');
	expect(openLoginWindow).toHaveBeenCalledTimes(0);
	expect(screen.getByRole('button', { name: 'Finish sign-in' })).toBeTruthy();
});

it('reports a blocked browser popup before starting a server login', async () => {
	openLoginWindow.mockReturnValue(null);
	const start = vi.fn();
	mount(new ConvexTestClient(), {
		localApi: createChatGptApi({ startChatGptBrowserLogin: start })
	});
	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	expect(await screen.findByRole('alert')).toHaveProperty(
		'textContent',
		'Your browser blocked the sign-in window. Allow popups and try again.'
	);
	expect(start).toHaveBeenCalledTimes(0);
});

it('cancels a server login when the desktop browser cannot open', async () => {
	const openExternal = vi.fn(async () => {
		throw new Error('Could not open the browser.');
	});

	vi.stubGlobal('sprocketDesktopBridge', { openExternal });

	const cancel = vi.fn(async () => {});
	mount(new ConvexTestClient(), {
		localApi: createChatGptApi({
			startChatGptBrowserLogin: async () => ({
				state: 'state-1',
				authorizeUrl: 'https://auth.openai.test/authorize'
			}),
			cancelChatGptBrowserLogin: cancel
		})
	});
	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	expect(await screen.findByRole('alert')).toHaveProperty(
		'textContent',
		'Could not open the browser.'
	);
	expect(cancel).toHaveBeenCalledWith({ userId: 'user-a', state: 'state-1' });
});

it('closes the reserved popup when starting sign-in fails', async () => {
	mount(new ConvexTestClient(), {
		localApi: createChatGptApi({
			startChatGptBrowserLogin: async () => {
				throw new Error('Could not start sign-in.');
			}
		})
	});
	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	expect(await screen.findByRole('alert')).toHaveProperty(
		'textContent',
		'Could not start sign-in.'
	);
	expect(loginWindow.close).toHaveBeenCalledOnce();
});

it('reserves the popup before waiting for sign-in and closes a stale start', async () => {
	const started = Promise.withResolvers<{ state: string; authorizeUrl: string }>();
	const cancel = vi.fn(async () => {});

	const view = mount(new ConvexTestClient(), {
		localApi: createChatGptApi({
			startChatGptBrowserLogin: () => started.promise,
			cancelChatGptBrowserLogin: cancel
		})
	});

	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	expect(openLoginWindow).toHaveBeenCalledOnce();
	view.unmount();
	await act(async () => {
		started.resolve({ state: 'state-1', authorizeUrl: 'https://auth.openai.test/authorize' });
	});
	expect(cancel).toHaveBeenCalledWith({ userId: 'user-a', state: 'state-1' });
	expect(loginWindow.close).toHaveBeenCalledOnce();
});

it('cancels a stalled sign-in start and closes its reserved popup once it resolves', async () => {
	const started = Promise.withResolvers<{ state: string; authorizeUrl: string }>();
	const cancel = vi.fn(async () => {});

	mount(new ConvexTestClient(), {
		localApi: createChatGptApi({
			startChatGptBrowserLogin: () => started.promise,
			cancelChatGptBrowserLogin: cancel
		})
	});

	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	expect(screen.getByRole('button', { name: 'Continue with ChatGPT' })).toBeTruthy();
	await act(async () => {
		started.resolve({ state: 'state-1', authorizeUrl: 'https://auth.openai.test/authorize' });
	});
	expect(cancel).toHaveBeenCalledWith({ userId: 'user-a', state: 'state-1' });
	expect(loginWindow.close).toHaveBeenCalledOnce();
});

it('signs an account out on the first click and shows the server warning', async () => {
	const client = new ConvexTestClient();

	const status = statusFixture({
		accounts: [{ connectionId: 'conn-1', label: 'a@example.com', connected: true }]
	});

	const signedOutStatus = statusFixture();
	const disconnect = vi.fn(async () => 'Remote revocation could not be confirmed.');

	const localApi = createChatGptApi({
		disconnectChatGptAccount: disconnect,
		fetchChatGptStatus: async () => signedOutStatus
	});

	const view = mount(client, { chatGptStatus: status, localApi });
	fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
	await waitFor(() => expect(view.onProviderRemoved).toHaveBeenCalledWith('chatgpt'));
	expect(view.onChatGptStatusChange).toHaveBeenCalledWith(signedOutStatus);
	expect(disconnect).toHaveBeenCalledWith({ userId: 'user-a', connectionId: 'conn-1' });
	expect(screen.getByText('Remote revocation could not be confirmed.')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Continue with ChatGPT' })).toBeTruthy();
});

it('keeps the saved account order after a rejected drop and can retry the same move', async () => {
	Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => [] });
	Object.defineProperties(HTMLElement.prototype, {
		getAnimations: { configurable: true, value: () => [] },
		animate: { configurable: true, value: () => ({ finished: Promise.resolve() }) }
	});

	class Observer {
		observe() {}
		unobserve() {}
		disconnect() {}
	}

	vi.stubGlobal('ResizeObserver', Observer);
	vi.stubGlobal('IntersectionObserver', Observer);
	vi.stubGlobal('matchMedia', () => ({ matches: false }));

	const status = statusFixture({
		accounts: [
			{ connectionId: 'conn-a', label: 'Account A', connected: true },
			{ connectionId: 'conn-b', label: 'Account B', connected: true }
		]
	});

	const save = Promise.withResolvers<void>();
	const reorder = vi.fn(() => save.promise);

	const view = mount(new ConvexTestClient(), {
		chatGptStatus: status,
		localApi: createChatGptApi({
			reorderChatGptAccounts: reorder,
			fetchChatGptStatus: async () => ({ ...status, accounts: [...status.accounts].reverse() })
		})
	});

	const list = screen.getByRole('list', { name: 'ChatGPT account order' });

	const geometry = vi
		.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
		.mockImplementation(function (this: HTMLElement) {
			const index = Array.from(list.children).indexOf(this);

			return new DOMRect(0, Math.max(index, 0) * 50, 300, this === list ? 100 : 40);
		});

	const accountOrder = () =>
		within(list)
			.getAllByRole('button', { name: /^Reorder / })
			.map((button) => button.ariaLabel);

	async function moveAccountDown() {
		const handle = screen.getByRole('button', { name: 'Reorder Account A' });
		handle.focus();
		await act(async () => {
			fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
		});
		await act(async () => {
			fireEvent.keyDown(handle, { key: 'ArrowDown', code: 'ArrowDown' });
		});
		await act(async () => {
			fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
		});
	}

	try {
		await moveAccountDown();
		await waitFor(() => expect(reorder).toHaveBeenCalledTimes(1));
		await act(async () => save.reject(new Error('Couldn’t save ChatGPT account order.')));
		expect(await screen.findByRole('alert')).toHaveProperty(
			'textContent',
			'Couldn’t save ChatGPT account order.'
		);
		expect(accountOrder()).toEqual(['Reorder Account A', 'Reorder Account B']);
		reorder.mockImplementation(async () => {});
		await moveAccountDown();
		await waitFor(() => expect(view.onChatGptStatusChange).toHaveBeenCalledTimes(1));
		expect(reorder).toHaveBeenLastCalledWith({
			userId: 'user-a',
			connectionIds: ['conn-b', 'conn-a']
		});
		expect(accountOrder()).toEqual(['Reorder Account B', 'Reorder Account A']);
	} finally {
		view.unmount();
		geometry.mockRestore();
		Reflect.deleteProperty(document, 'getAnimations');
		Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
		Reflect.deleteProperty(HTMLElement.prototype, 'animate');
	}
});

it('forgets a signed-out account before a follow-up status check settles', async () => {
	const pending = Promise.withResolvers<ChatGptStatus>();

	const status = statusFixture({
		accounts: [{ connectionId: 'conn-1', label: 'Account A', connected: true }]
	});

	const view = mount(new ConvexTestClient(), {
		chatGptStatus: status,
		localApi: createChatGptApi({
			disconnectChatGptAccount: async () => null,
			fetchChatGptStatus: () => pending.promise
		})
	});

	fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
	await waitFor(() => expect(view.onChatGptStatusChange).toHaveBeenCalledWith(statusFixture()));
	expect(
		within(screen.getByText('ChatGPT Subscription').parentElement!).getByText('Not connected')
	).toBeTruthy();
	await act(async () => {
		pending.reject(new Error('Could not load remaining account status.'));
	});
	expect(await screen.findByRole('alert')).toHaveProperty(
		'textContent',
		'Could not load remaining account status.'
	);
	expect(screen.getByRole('button', { name: 'Continue with ChatGPT' })).toBeTruthy();
});
