// @vitest-environment-options {"url":"https://sprocket.test/"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { api } from '@convex/_generated/api';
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
import GrokSubscriptionCard from './grok-subscription-card';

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

it('saves an API key, clears the input, and reports the configured provider', async () => {
	const client = new ConvexTestClient();
	const save = vi.fn(async () => null);
	client.handleAction(api.providerCredentials.saveApiKey, save);
	const view = mount(client, { provider: 'vercel' });
	const card = within(screen.getByRole('region', { name: 'Vercel AI Gateway' }));
	fireEvent.change(card.getByLabelText('API key'), { target: { value: 'vck_not-a-secret' } });
	fireEvent.click(card.getByRole('button', { name: 'Connect API key' }));
	await waitFor(() =>
		expect(view.onConfigurationChange).toHaveBeenCalledWith({
			provider: 'vercel',
			configured: true
		})
	);
	expect(save).toHaveBeenCalledWith({ provider: 'vercel', apiKey: 'vck_not-a-secret' });
	expect(card.getByLabelText('API key')).toHaveProperty('value', '');
});

it('shows the Claude Code install command and installs it from the button', async () => {
	const installing = claudeCodeFixture({ state: 'installing', version: null });
	const install = vi.fn(async () => installing);

	const view = mount(new ConvexTestClient(), {
		provider: 'claude',
		claudeCodeStatus: claudeCodeFixture({ state: 'notInstalled', version: null }),
		localApi: createChatGptApi({ installClaudeCode: install })
	});

	expect(screen.getByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Install Claude Code' }));
	expect(await screen.findByRole('button', { name: 'Installing…' })).toHaveProperty(
		'disabled',
		true
	);
	expect(install).toHaveBeenCalledWith('user-a');
	expect(view.onClaudeCodeStatusChange).toHaveBeenCalledWith(installing);
	expect(screen.queryByRole('button', { name: 'Sign in with Claude' })).toBeNull();
});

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

it('clears a newly published Grok login when the desktop browser fails to open', async () => {
	vi.stubGlobal('sprocketDesktopBridge', {
		openExternal: async () => {
			throw new Error('Browser unavailable.');
		}
	});
	const cancelGrokLogin = vi.fn(async () => {});

	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		grokStatus: null,
		localApi: createChatGptApi({
			startGrokLogin: async () => ({
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			}),
			cancelGrokLogin
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(cancelGrokLogin).toHaveBeenCalledWith('user-a', 'login-1');
	expect(view.onGrokStatusChange).toHaveBeenLastCalledWith(grokFixture());
	expect(screen.getByRole('button', { name: 'Sign in with Grok' }).hasAttribute('disabled')).toBe(
		false
	);
	expect(screen.getByRole('alert').textContent).toBe('Browser unavailable.');
});

it('shows a completed Grok connection when cancellation loses the race with authorization', async () => {
	const ready = grokFixture({ connected: true, account: 'a@x.ai' });

	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		grokStatus: grokFixture({
			login: {
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			}
		}),
		localApi: createChatGptApi({ fetchGrokStatus: async () => ready })
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	});
	expect(screen.getByText('Connected as a@x.ai')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Sign out' }).hasAttribute('disabled')).toBe(false);
	expect(view.onProviderConnected).toHaveBeenCalledWith('grok');
});

it('keeps cancellation status scoped to the Grok card that requested it', async () => {
	let finishStatus!: (status: GrokStatus) => void;

	const pendingStatus = new Promise<GrokStatus>((resolve) => {
		finishStatus = resolve;
	});

	const cancelGrokLogin = vi.fn(async () => {});

	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		grokStatus: grokFixture({
			login: {
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			}
		}),
		localApi: createChatGptApi({ cancelGrokLogin, fetchGrokStatus: () => pendingStatus })
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	});
	view.unmount();
	await act(async () => finishStatus(grokFixture({ connected: true })));
	expect(cancelGrokLogin).toHaveBeenCalledWith('user-a', 'login-1');
	expect(view.onGrokStatusChange).toHaveBeenCalledTimes(1);
	expect(view.onGrokStatusChange).toHaveBeenLastCalledWith(grokFixture({ error: undefined }));
});

it('releases Grok refresh after adopting a login while its request is in flight', async () => {
	let finishRefresh!: (status: GrokStatus) => void;

	const refresh = new Promise<GrokStatus>((resolve) => {
		finishRefresh = resolve;
	});

	const props = {
		userId: 'user-a',
		localApi: createChatGptApi({ fetchGrokStatus: () => refresh }),
		loading: false,
		statusError: null,
		onStatusChange: vi.fn(),
		onConnected: vi.fn(),
		onSignOutWarning: vi.fn(),
		onDisconnected: vi.fn()
	};

	const view = render(<GrokSubscriptionCard {...props} status={grokFixture()} />);
	fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
	view.rerender(
		<GrokSubscriptionCard
			{...props}
			status={grokFixture({
				login: {
					loginId: 'login-1',
					verificationUrl: 'https://accounts.x.ai/device',
					userCode: 'ABCD-EFGH'
				}
			})}
		/>
	);
	await act(async () => finishRefresh(grokFixture()));
	view.rerender(<GrokSubscriptionCard {...props} status={grokFixture({ connected: true })} />);
	expect(screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')).toBe(false);
	expect(screen.getByRole('button', { name: 'Sign out' }).hasAttribute('disabled')).toBe(false);
});

it('opens Grok sign-in in the desktop browser', async () => {
	const openExternal = vi.fn(async () => {});
	vi.stubGlobal('sprocketDesktopBridge', { openExternal });
	mount(new ConvexTestClient(), {
		provider: 'grok',
		localApi: createChatGptApi({
			startGrokLogin: async () => ({
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			})
		})
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(openExternal).toHaveBeenCalledWith('https://accounts.x.ai/device');
	expect(openLoginWindow).not.toHaveBeenCalled();
});

it('finishes cancelling Grok startup before allowing a replacement login', async () => {
	let finishStart!: (login: { loginId: string; verificationUrl: string; userCode: string }) => void;

	const start = new Promise<{ loginId: string; verificationUrl: string; userCode: string }>(
		(resolve) => {
			finishStart = resolve;
		}
	);

	let finishCancel!: () => void;

	const cancellation = new Promise<void>((resolve) => {
		finishCancel = resolve;
	});

	const cancelGrokLogin = vi.fn(() => cancellation);

	const replacement = {
		loginId: 'login-2',
		verificationUrl: 'https://accounts.x.ai/device',
		userCode: 'BBBB-BBBB'
	};

	const startGrokLogin = vi.fn().mockReturnValueOnce(start).mockResolvedValue(replacement);
	mount(new ConvexTestClient(), {
		provider: 'grok',
		localApi: createChatGptApi({ startGrokLogin, cancelGrokLogin })
	});
	fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	expect(screen.getByRole('status').textContent).toBe('Cancelling sign-in…');
	await act(async () => {
		finishStart({
			loginId: 'login-1',
			verificationUrl: 'https://accounts.x.ai/device',
			userCode: 'ABCD-EFGH'
		});
	});
	expect(cancelGrokLogin).toHaveBeenCalledWith('user-a', 'login-1');
	expect(loginWindow.close).toHaveBeenCalled();
	expect(loginWindow.location.replace).not.toHaveBeenCalled();
	expect(screen.getByRole('status').textContent).toBe('Cancelling sign-in…');
	await act(async () => finishCancel());
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(startGrokLogin).toHaveBeenCalledTimes(2);
	expect(screen.getByText('BBBB-BBBB')).toBeTruthy();
});

it('resumes a pending Grok login from the current status', async () => {
	vi.useFakeTimers();
	const ready = grokFixture({ connected: true, account: 'a@x.ai' });
	const fetchGrokStatus = vi.fn<() => Promise<GrokStatus>>().mockResolvedValue(ready);

	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		grokStatus: grokFixture({
			login: {
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			}
		}),
		localApi: createChatGptApi({ fetchGrokStatus })
	});

	expect(screen.getByText('ABCD-EFGH')).toBeTruthy();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(4_000);
	});
	expect(fetchGrokStatus).toHaveBeenCalled();
	expect(view.onGrokStatusChange).toHaveBeenLastCalledWith(ready);
	expect(view.onProviderConnected).toHaveBeenCalledWith('grok');
});

it('clears a Grok login when status polling fails', async () => {
	vi.useFakeTimers();
	const cancelGrokLogin = vi.fn(async () => {});

	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		localApi: createChatGptApi({
			startGrokLogin: async () => ({
				loginId: 'login-1',
				verificationUrl: 'https://accounts.x.ai/device',
				userCode: 'ABCD-EFGH'
			}),
			fetchGrokStatus: async () => {
				throw new Error('Couldn’t check Grok sign-in.');
			},
			cancelGrokLogin
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(screen.getByText('ABCD-EFGH')).toBeTruthy();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(4_000);
	});
	expect(cancelGrokLogin).toHaveBeenCalledWith('user-a', 'login-1');
	expect(view.onGrokStatusChange).toHaveBeenLastCalledWith({
		connected: false,
		account: null,
		loginAvailable: true
	});
	expect(screen.queryByText('ABCD-EFGH')).toBeNull();
	expect(screen.getByRole('button', { name: 'Sign in with Grok' })).toBeTruthy();
});

it('keeps a replacement Grok login cancellable after a stale recovery fetch', async () => {
	vi.useFakeTimers();

	let releaseRecovery!: (status: GrokStatus) => void;

	const recovery = new Promise<GrokStatus>((resolve) => {
		releaseRecovery = resolve;
	});

	const cancelGrokLogin = vi.fn(async () => {});

	const fetchGrokStatus = vi
		.fn<() => Promise<GrokStatus>>()
		.mockRejectedValueOnce(new Error('Couldn’t check Grok sign-in.'))
		.mockImplementationOnce(() => recovery)
		.mockResolvedValue(grokFixture());

	mount(new ConvexTestClient(), {
		provider: 'grok',
		localApi: createChatGptApi({
			startGrokLogin: vi
				.fn<() => Promise<{ loginId: string; verificationUrl: string; userCode: string }>>()
				.mockResolvedValueOnce({
					loginId: 'login-1',
					verificationUrl: 'https://accounts.x.ai/device',
					userCode: 'AAAA-AAAA'
				})
				.mockResolvedValueOnce({
					loginId: 'login-2',
					verificationUrl: 'https://accounts.x.ai/device',
					userCode: 'BBBB-BBBB'
				}),
			fetchGrokStatus,
			cancelGrokLogin
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(screen.getByText('AAAA-AAAA')).toBeTruthy();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(4_000);
	});
	expect(cancelGrokLogin).toHaveBeenCalledWith('user-a', 'login-1');
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Grok' }));
	});
	expect(screen.getByText('BBBB-BBBB')).toBeTruthy();
	await act(async () => {
		releaseRecovery(grokFixture());
		await recovery;
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	});
	expect(cancelGrokLogin).toHaveBeenCalledWith('user-a', 'login-2');
});

it('shows Grok as disconnected when the status refresh after sign-out fails', async () => {
	const view = mount(new ConvexTestClient(), {
		provider: 'grok',
		grokStatus: grokFixture({ connected: true, account: 'a@x.ai' }),
		localApi: createChatGptApi({
			disconnectGrok: async () => null,
			fetchGrokStatus: async () => {
				throw new Error('Couldn’t refresh Grok status.');
			}
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
	});
	expect(view.onProviderRemoved).toHaveBeenCalledWith('grok');
	expect(screen.getByRole('button', { name: 'Sign in with Grok' })).toBeTruthy();
	expect(await screen.findByRole('alert')).toHaveProperty(
		'textContent',
		'Couldn’t refresh Grok status.'
	);
});

it('signs in to Muse with a device code and waits until Muse is ready', async () => {
	vi.useFakeTimers();
	const ready = museFixture({ state: 'ready', account: 'a@example.com' });

	const fetchMuseStatus = vi
		.fn<() => Promise<MuseStatus>>()
		.mockResolvedValueOnce(museFixture())
		.mockResolvedValue(ready);

	const view = mount(new ConvexTestClient(), {
		provider: 'muse',
		localApi: createChatGptApi({
			startMuseLogin: async () => ({
				loginId: 'login-1',
				verificationUrl: 'https://muse.test/device',
				userCode: 'ABCD-EFGH'
			}),
			fetchMuseStatus
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Muse' }));
	});
	expect(screen.getByText('ABCD-EFGH')).toBeTruthy();
	expect(screen.getByRole('link', { name: 'Open muse.test' })).toHaveProperty(
		'href',
		'https://muse.test/device'
	);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(4_000);
	});
	expect(view.onMuseStatusChange).toHaveBeenLastCalledWith(ready);
	expect(view.onProviderConnected).toHaveBeenCalledWith('muse');
	expect(screen.getByText('Connected as a@example.com')).toBeTruthy();
	expect(screen.queryByText('ABCD-EFGH')).toBeNull();
});

it('links to a plan upgrade when the Muse plan lacks Muse Wonder Full', async () => {
	const view = mount(new ConvexTestClient(), {
		provider: 'muse',
		museStatus: museFixture({ state: 'planRequired' }),
		localApi: createChatGptApi({
			fetchMuseStatus: async () => museFixture({ state: 'ready', account: 'a@example.com' })
		})
	});

	expect(screen.getByRole('link', { name: 'Upgrade in Accounts Center' })).toHaveProperty(
		'href',
		'https://accountscenter.meta.com/'
	);
	expect(screen.queryByRole('button', { name: 'Sign in with Muse' })).toBeNull();
	fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
	await waitFor(() => expect(view.onProviderConnected).toHaveBeenCalledWith('muse'));
});

it('signs in with Claude and saves the token', async () => {
	const client = new ConvexTestClient();
	const save = vi.fn(async () => null);
	client.handleAction(api.providerCredentials.saveClaudeToken, save);
	const finish = vi.fn(async () => 'sk-ant-oat01-test');

	const view = mount(client, {
		provider: 'claude',
		localApi: createChatGptApi({
			startClaudeCodeLogin: async () => ({
				loginId: 'login-1',
				url: 'https://claude.test/oauth'
			}),
			finishClaudeCodeLogin: finish
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Claude' }));
	});
	expect(openLoginWindow).toHaveBeenCalledWith('about:blank', '_blank');
	expect(loginWindow.location.replace).toHaveBeenCalledWith('https://claude.test/oauth');
	fireEvent.change(screen.getByLabelText('Paste the code Claude shows after you sign in'), {
		target: { value: 'code-1' }
	});
	fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
	await waitFor(() =>
		expect(view.onConfigurationChange).toHaveBeenCalledWith({
			provider: 'claude',
			configured: true
		})
	);
	expect(finish).toHaveBeenCalledWith('user-a', 'login-1', 'code-1');
	expect(save).toHaveBeenCalledWith({ token: 'sk-ant-oat01-test' });
});

it('shows a rejected Claude code and lets the user sign in again', async () => {
	mount(new ConvexTestClient(), {
		provider: 'claude',
		localApi: createChatGptApi({
			startClaudeCodeLogin: async () => ({ loginId: 'login-1', url: 'https://claude.test/oauth' }),
			finishClaudeCodeLogin: async () => {
				throw new Error('Claude rejected the code. Sign in again.');
			}
		})
	});

	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Sign in with Claude' }));
	});
	fireEvent.change(screen.getByLabelText('Paste the code Claude shows after you sign in'), {
		target: { value: 'wrong' }
	});
	fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
	expect((await screen.findByRole('alert')).textContent).toBe(
		'Claude rejected the code. Sign in again.'
	);
	expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
});

it('shows a saved Claude token as connected without a sign-in button', () => {
	mount(new ConvexTestClient(), { provider: 'claude', claudeTokenSaved: true });
	expect(screen.getByText('Connected')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Sign in with Claude' })).toBeNull();
});

it('shows key validation failures and permits a successful retry', async () => {
	const client = new ConvexTestClient();
	const save = vi.fn(async () => null).mockRejectedValueOnce(new Error('Invalid API key'));
	client.handleAction(api.providerCredentials.saveApiKey, save);
	const view = mount(client, { provider: 'openai' });
	const card = within(screen.getByRole('region', { name: 'OpenAI API' }));
	fireEvent.change(card.getByLabelText('API key'), { target: { value: 'sk-test-not-a-secret' } });
	fireEvent.click(card.getByRole('button', { name: 'Connect API key' }));
	expect(await card.findByRole('alert')).toHaveProperty('textContent', 'Invalid API key');
	fireEvent.click(card.getByRole('button', { name: 'Connect API key' }));
	await waitFor(() =>
		expect(view.onConfigurationChange).toHaveBeenCalledWith({
			provider: 'openai',
			configured: true
		})
	);
});

it('removes a configured key after confirmation', async () => {
	const client = new ConvexTestClient();
	const remove = vi.fn(async () => null);
	client.handleAction(api.providerCredentials.removeApiKey, remove);

	const view = mount(client, {
		provider: 'anthropic',
		apiKeysSaved: { ...noApiKeysSaved, anthropic: true }
	});

	fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
	fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
	await waitFor(() =>
		expect(view.onConfigurationChange).toHaveBeenCalledWith({
			provider: 'anthropic',
			configured: false
		})
	);
	expect(remove).toHaveBeenCalledWith({ provider: 'anthropic' });
});

it('explains that sign-in is unavailable when the server cannot log in', () => {
	mount(new ConvexTestClient(), { chatGptStatus: statusFixture({ loginAvailable: false }) });
	expect(screen.getByText(/ChatGPT sign-in is unavailable/)).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Continue with ChatGPT' })).toBeNull();
});

it('enables ChatGPT after a pasted callback even when dismissed during status refresh', async () => {
	vi.useFakeTimers();
	const client = new ConvexTestClient();

	const connectedStatus = statusFixture({
		accounts: [{ connectionId: 'conn-1', label: 'a@example.com', connected: true }]
	});

	const start = vi.fn(async () => ({
		state: 'state-1',
		authorizeUrl: 'https://auth.openai.test/authorize?state=state-1'
	}));

	const refresh = Promise.withResolvers<ChatGptStatus>();
	const fetchStatus = vi.fn(() => refresh.promise);
	const finish = vi.fn(async () => {});
	let result: 'pending' | 'complete' = 'pending';

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: start,
		fetchChatGptBrowserLoginResult: async () => ({ status: result }),
		finishChatGptBrowserLogin: finish,
		fetchChatGptStatus: fetchStatus
	});

	const view = mount(client, { localApi });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	});
	expect(start).toHaveBeenCalledWith({ userId: 'user-a' });
	expect(openLoginWindow).toHaveBeenCalledWith('about:blank', '_blank');
	expect(loginWindow.location.replace).toHaveBeenCalledWith(
		'https://auth.openai.test/authorize?state=state-1'
	);
	const callbackUrl = 'http://127.0.0.1:1455/auth/callback?code=c&state=state-1';
	fireEvent.change(screen.getByLabelText('Address of the page your browser opened'), {
		target: { value: callbackUrl }
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
	});
	expect(finish).toHaveBeenCalledWith({ userId: 'user-a', callbackUrl });
	result = 'complete';
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_500);
	});
	expect(fetchStatus).toHaveBeenCalledWith({ userId: 'user-a' });
	expect(view.onProviderConnected).toHaveBeenCalledWith('chatgpt');
	view.unmount();
	await act(async () => refresh.resolve(connectedStatus));
	expect(view.onChatGptStatusChange).toHaveBeenCalledWith(connectedStatus);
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

it('surfaces server-side login errors from the result poll', async () => {
	vi.useFakeTimers();
	const client = new ConvexTestClient();

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: async () => ({
			state: 'state-1',
			authorizeUrl: 'https://auth.openai.test/authorize'
		}),
		fetchChatGptBrowserLoginResult: async () => ({
			status: 'error' as const,
			error: 'The sign-in was denied.'
		})
	});

	mount(client, { localApi });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	});
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_500);
	});
	expect(screen.getByRole('alert').textContent).toBe('The sign-in was denied.');
});

it('cancels the pending browser login on unmount while its poll is in flight', async () => {
	vi.useFakeTimers();
	const client = new ConvexTestClient();
	const result = Promise.withResolvers<{ status: 'pending' | 'complete' | 'error' }>();
	const cancel = vi.fn(async () => {});

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: async () => ({
			state: 'state-1',
			authorizeUrl: 'https://auth.openai.test/authorize'
		}),
		fetchChatGptBrowserLoginResult: () => result.promise,
		cancelChatGptBrowserLogin: cancel
	});

	const view = mount(client, { localApi });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	});
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_500);
	});
	view.unmount();
	await act(async () => {
		result.resolve({ status: 'complete' });
	});
	expect(cancel).toHaveBeenCalledWith({ userId: 'user-a', state: 'state-1' });
	expect(view.onChatGptStatusChange).toHaveBeenCalledTimes(0);
});

it('starts a fresh login after the signed-in user changes', async () => {
	const client = new ConvexTestClient();

	const start = vi.fn(async ({ userId }: { userId: string }) => ({
		state: `state-${userId}`,
		authorizeUrl: `https://auth.openai.com/authorize?state=${userId}`
	}));

	const cancel = vi.fn(async () => {});

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: start,
		cancelChatGptBrowserLogin: cancel,
		fetchChatGptBrowserLoginResult: async () => ({ status: 'pending' })
	});

	const renderUser = (userId: string) => (
		<ConvexTestProvider client={client}>
			<SettingsCredentials
				provider="chatgpt"
				userId={userId}
				localApi={localApi}
				apiKeysSaved={noApiKeysSaved}
				azureSaved={false}
				models={[]}
				claudeTokenSaved={false}
				claudeCodeStatus={claudeCodeFixture()}
				claudeCodeStatusError={null}
				museStatus={museFixture()}
				museStatusError={null}
				grokStatus={grokFixture()}
				grokLoading={false}
				grokStatusError={null}
				chatGptStatus={statusFixture()}
				chatGptLoading={false}
				chatGptStatusError={null}
				loading={false}
				loadError={null}
				onChatGptStatusChange={() => {}}
				onClaudeCodeStatusChange={() => {}}
				onMuseStatusChange={() => {}}
				onGrokStatusChange={() => {}}
				onConfigurationChange={() => {}}
				onProviderConnected={() => {}}
				onSignOutWarning={() => {}}
				onProviderRemoved={() => {}}
			/>
		</ConvexTestProvider>
	);

	const view = render(renderUser('user-a'));
	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	await screen.findByRole('button', { name: 'Finish sign-in' });
	view.rerender(renderUser('user-b'));
	expect(cancel).toHaveBeenCalledWith({ userId: 'user-a', state: 'state-user-a' });
	fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	await waitFor(() => expect(start).toHaveBeenLastCalledWith({ userId: 'user-b' }));
});

it('ignores a stale login completion after the user cancels and starts again', async () => {
	vi.useFakeTimers();
	const client = new ConvexTestClient();
	const firstResult = Promise.withResolvers<{ status: 'pending' | 'complete' | 'error' }>();
	const cancel = vi.fn(async () => {});
	let startCount = 0;

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: async () => ({
			state: `state-${++startCount}`,
			authorizeUrl: 'https://auth.openai.test/authorize'
		}),
		fetchChatGptBrowserLoginResult: ({ state }: { state: string }) =>
			state === 'state-1' ? firstResult.promise : new Promise(() => {}),
		cancelChatGptBrowserLogin: cancel
	});

	const view = mount(client, { localApi });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	});
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_500);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	});
	expect(cancel).toHaveBeenCalledWith({ userId: 'user-a', state: 'state-1' });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
	});
	await act(async () => {
		firstResult.resolve({ status: 'complete' });
	});
	expect(view.onChatGptStatusChange).toHaveBeenCalledTimes(0);
	expect(screen.getByRole('button', { name: 'Finish sign-in' })).toBeTruthy();
});

it.each(['chatgpt', 'grok'] as const)(
	'reports a %s disconnect warning after the form is dismissed',
	async (provider) => {
		const disconnect = Promise.withResolvers<string | null>();

		const view = mount(new ConvexTestClient(), {
			provider,
			chatGptStatus: statusFixture({
				accounts: [{ connectionId: 'conn-1', label: 'Account A', connected: true }]
			}),
			grokStatus: grokFixture({ connected: true }),
			localApi: createChatGptApi({
				disconnectChatGptAccount: () => disconnect.promise,
				disconnectGrok: () => disconnect.promise
			})
		});

		fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
		view.unmount();
		const warning = 'Remote revocation could not be confirmed.';
		await act(async () => disconnect.resolve(warning));
		expect(view.onSignOutWarning).toHaveBeenCalledWith(warning);
	}
);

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

it('reconnects a signed-out account through the browser flow', async () => {
	vi.useFakeTimers();
	const client = new ConvexTestClient();

	const status = statusFixture({
		accounts: [{ connectionId: 'conn-1', label: 'a@example.com', connected: false }]
	});

	const start = vi.fn(async () => ({
		state: 'state-1',
		authorizeUrl: 'https://auth.openai.test/authorize'
	}));

	const localApi = createChatGptApi({
		startChatGptBrowserLogin: start,
		fetchChatGptBrowserLoginResult: () => new Promise(() => {})
	});

	mount(client, { chatGptStatus: status, localApi });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
	});
	expect(start).toHaveBeenCalledWith({ userId: 'user-a', connectionId: 'conn-1' });
	expect(loginWindow.location.replace).toHaveBeenCalledWith('https://auth.openai.test/authorize');
	expect(screen.getByRole('button', { name: 'Finish sign-in' })).toBeTruthy();
});
