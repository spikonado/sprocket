// @vitest-environment-options {"url":"https://sprocket.test/"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@convex/_generated/api';
import { defaultProviderOrder } from '@convex/lib/providerOrder';
import type { Doc } from '@convex/_generated/dataModel';
import { authState, resetAuthRuntime } from '$lib/auth';
import type { ModelCatalog } from '$lib/chat/model-catalog';
import { ConvexTestClient, ConvexTestProvider, fixtureId } from '$lib/convex-test-client';
import { stubWebSocket } from '$lib/local/socket-test-support';
import type {
	ClaudeCodeStatus,
	MuseStatus,
	LocalApi,
	ProjectAttachment,
	TranscriptSnapshot
} from '$lib/types/sprocket';
import App, { type AppRuntime } from './app';

const modelCatalog: ModelCatalog = {
	defaultModelId: 'model-one',
	defaultReasoningEffort: 'medium',
	models: [
		{
			id: 'model-one',
			label: 'Model One',
			provider: 'spikonado',
			supportsImages: false,
			contextWindowTokens: 100_000,
			autoHandoffTokenLimit: 80_000,
			reasoningEfforts: ['low', 'medium'],
			defaultReasoningEffort: 'medium',
			serviceTiers: ['standard', 'fast'],
			byokServiceTiers: [],
			servedBy: ['spikonado']
		}
	]
};

function projectAttachment(
	workspacePath: string,
	repositoryKey: string,
	displayName = repositoryKey,
	availability: ProjectAttachment['availability'] = 'available',
	unavailableReason?: string
): ProjectAttachment {
	return {
		workspacePath,
		repositoryKey,
		attachmentKey: `remote:${repositoryKey}`,
		displayName,
		availability,
		lastValidatedAt: 1,
		lastUsedAt: 1,
		unavailableReason
	};
}

function threadRecord(
	id: string,
	repositoryKey: string,
	title: string
): Doc<'threadRecords'> & { serviceTier: string; fastMode: boolean } {
	return {
		_id: fixtureId<'threadRecords'>(id),
		_creationTime: 1,
		completionProvider: 'spikonado',
		userId: 'user-a',
		status: 'completed',
		repositoryKey,
		title,
		selectedModel: modelCatalog.defaultModelId,
		reasoningEffort: 'medium',
		serviceTier: 'standard',
		fastMode: false,
		lastMessageAt: 1
	};
}

function emptyTranscriptSnapshot(): TranscriptSnapshot {
	return {
		type: 'snapshot',
		rows: [],
		stale: false,
		nextBefore: null
	};
}

function createLocalApi(overrides: Partial<LocalApi> = {}): LocalApi {
	const unused = () => Promise.reject(new Error('unexpected desktop API call'));

	return {
		ensureBrowser: vi.fn<LocalApi['ensureBrowser']>(async () => ({ state: 'ready', error: null })),
		browserDashboardUrl: 'https://sprocket.test/api/browser/dashboard/',
		watchBrowserStatus: ({ onEvent }) => {
			onEvent({ state: 'ready', error: null });

			return new Promise<void>(() => {});
		},
		watchBrowserSession: vi.fn(() => new Promise<void>(() => {})),
		watchRunningCommands: vi.fn(() => new Promise<void>(() => {})),
		terminateCommand: vi.fn(async () => ({ terminated: true })),
		browseFilesystem: unused,
		listLocalFolders: unused,
		listWorkspaceSkills: async () => ({ skills: [], warnings: [] }),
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
		listProjectAttachments: async () => [],
		attachProject: unused,
		removeProject: unused,
		runAgent: unused,
		fetchTranscriptRows: async () => emptyTranscriptSnapshot(),
		fetchTranscriptRow: unused,
		watchTranscript: (_request, { onEvent }) => {
			onEvent(emptyTranscriptSnapshot());

			return new Promise<void>(() => {});
		},
		watchTranscriptWork: () => new Promise<void>(() => {}),
		watchTranscriptItem: () => new Promise<void>(() => {}),
		transcriptAttachmentUrl: () => '',
		uploadTranscriptAttachment: unused,
		discardTranscriptAttachment: unused,
		openArtifact: unused,
		deleteArtifact: async () => {},
		watchArtifactSync: () => new Promise<void>(() => {}),
		requestRunCancellation: async () => {},
		regenerateThreadTitle: async () => {},
		listLocalThreadCopies: async () => [],
		deleteLocalThreadCopy: async () => {},
		fetchPullRequestStates: async () => [],
		startAccountSession: async () => {},
		endAccountSession: async () => {},
		fetchChatGptStatus: async () => ({
			accounts: [],
			loginAvailable: false
		}),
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
		fetchClaudeCodeStatus: async () => claudeCodeStatus('installed'),
		installClaudeCode: unused,
		startClaudeCodeLogin: unused,
		finishClaudeCodeLogin: unused,
		cancelClaudeCodeLogin: unused,
		fetchMuseStatus: async () => museStatus('signedOut'),
		installMuse: unused,
		startMuseLogin: unused,
		cancelMuseLogin: unused,
		fetchProviderCliUpdates: async () => [],
		updateProviderCli: unused,
		fetchGrokStatus: async () => ({
			connected: false,
			account: null,
			loginAvailable: true
		}),
		startGrokLogin: unused,
		cancelGrokLogin: unused,
		disconnectGrok: unused,
		...overrides
	};
}

function claudeCodeStatus(state: ClaudeCodeStatus['state']): ClaudeCodeStatus {
	return {
		state,
		version: '2.1.300',
		minimumVersion: '2.1.257',
		installCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
		error: null
	};
}

function museStatus(state: MuseStatus['state']): MuseStatus {
	return {
		state,
		version: '1.0.0',
		minimumVersion: '1.0.0',
		installCommand: 'curl -fsSL https://muse.test/install.sh | bash',
		account: null,
		error: null
	};
}

const noProvidersConfigured = {
	openai: false,
	claude: false,
	anthropic: false,
	vercel: false,
	openrouter: false,
	opencode: false,
	opencodeGo: false,
	morph: false,
	google: false,
	xai: false,
	vertex: false,
	azure: false,
	neon: false
};

function createConvexFixtures(): ConvexTestClient {
	const client = new ConvexTestClient();
	client.registerQuery(api.uiPreferences.getMine, {});
	client.registerQuery(api.integrations.listMine, []);
	client.registerQuery(api.mcpServers.listMine, []);
	client.registerQuery(api.uiPreferences.getMyProviderOrder, [...defaultProviderOrder]);
	client.registerQuery(api.usage.getMyUsage, {
		tier: 'free',
		tierLabel: 'Free',
		exhausted: false,
		resetsAt: null,
		meters: []
	});
	client.registerPaginatedQuery(api.artifacts.listArtifactMetadata, []);
	client.registerAction(api.providerCredentials.getMyConfiguration, noProvidersConfigured);
	client.registerMutation(api.billing.ensureMySubscription, null);

	return client;
}

function createRuntime(localApi: LocalApi): AppRuntime {
	return {
		resolveLocalApi: async () => localApi,
		fetchGatewayModelCatalog: async () => modelCatalog
	};
}

async function renderApp(client: ConvexTestClient, runtime: AppRuntime): Promise<void> {
	await act(async () => {
		render(
			<ConvexTestProvider client={client}>
				<App runtime={runtime} />
			</ConvexTestProvider>
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

async function renderThreadLaunch() {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Robot work');
	const otherThread = threadRecord('thread-2', 'repo-alpha', 'Other work');
	const launch = Promise.withResolvers<Awaited<ReturnType<LocalApi['runAgent']>>>();
	const runAgent = vi.fn<LocalApi['runAgent']>(() => launch.promise);
	const client = createConvexFixtures();
	client.registerInbox([thread, otherThread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'idle',
		run: null
	});
	await renderApp(
		client,
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha], runAgent }))
	);
	fireEvent.click(await screen.findByText('Robot work'));

	return { client, thread, otherThread, launch, runAgent };
}

async function flushPendingWork(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function projectTrigger(name: string) {
	return screen.findByRole('button', { name: `Select project. Current project: ${name}` });
}

beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (input) => {
			const url = input instanceof Request ? input.url : String(input);
			throw new Error(`Unexpected network request: ${url}`);
		})
	);
	stubWebSocket();
	vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
	authState.set({
		isLoading: false,
		isReady: true,
		isConfigured: true,
		isWaitingForBrowserSignIn: false,
		browserSignInUrl: null,
		user: {
			id: 'user-a',
			email: 'a@example.com',
			firstName: null,
			lastName: null,
			profilePictureUrl: null
		},
		nativeSession: 'ready',
		error: null
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	cleanup();
	resetAuthRuntime();
});

it('aborts an in-flight model catalog request on unmount', async () => {
	const runtime = createRuntime(createLocalApi());
	const request = vi.fn<AppRuntime['fetchGatewayModelCatalog']>(() => new Promise(() => {}));
	runtime.fetchGatewayModelCatalog = request;
	await renderApp(createConvexFixtures(), runtime);
	const signal = request.mock.calls[0][0];
	expect(signal.aborted).toBe(false);
	cleanup();
	expect(signal.aborted).toBe(true);
});

it('selects the sidebar project in the new thread heading and when starting a new thread', async () => {
	const client = createConvexFixtures();
	const alphaThread = threadRecord('thread-alpha', 'repo-alpha', 'Alpha thread');
	client.registerInbox([alphaThread]);

	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [
					{ ...projectAttachment('/work/alpha', 'repo-alpha', 'Alpha'), lastUsedAt: 200 },
					{ ...projectAttachment('/work/beta', 'repo-beta', 'Beta'), lastUsedAt: 100 }
				]
			})
		)
	);

	await projectTrigger('Alpha');

	const sidebarFilter = within(
		document.querySelector<HTMLElement>('.inbox-project-controls details')!
	);

	fireEvent.click(sidebarFilter.getByRole('button', { name: 'Beta' }));
	await projectTrigger('Beta');

	fireEvent.click(sidebarFilter.getByRole('button', { name: 'All projects' }));
	await projectTrigger('Beta');

	fireEvent.click(await screen.findByText('Alpha thread'));
	expect(screen.queryByRole('button', { name: /Select project\. Current project:/ })).toBeNull();

	fireEvent.click(sidebarFilter.getByRole('button', { name: 'Beta' }));
	expect(screen.queryByRole('button', { name: /Select project\. Current project:/ })).toBeNull();

	fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
	await projectTrigger('Beta');
});

it('restores the prompt and shows the usage limit when the run ends before sending it', async () => {
	const { client, thread, launch, runAgent } = await renderThreadLaunch();
	const runId = fixtureId<'runs'>('run-new');

	const usageLimit =
		'Your Sprocket usage limit has been reached. It resets in 3h 20m. Upgrade your plan, or switch to another provider.';

	const emptyState =
		'Start a thread and ask Sprocket to inspect code, edit files, or run project commands.';

	expect(await screen.findByText(emptyState)).toBeTruthy();

	const composer = screen.getByRole('combobox');
	fireEvent.change(composer, { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	await act(async () => {
		launch.resolve({ runId, threadId: thread._id });
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'queued',
			run: { runId, startedAt: 1, promptUnsent: true }
		});
	});
	expect(composer).toHaveProperty('value', '');
	expect(screen.queryByText(emptyState)).toBeNull();
	await act(async () => {
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'failed',
			run: {
				runId,
				startedAt: 1,
				completedAt: 2,
				lastError: usageLimit,
				promptUnsent: true
			}
		});
	});
	await waitFor(() => expect(composer).toHaveProperty('value', 'Fix the robot'));
	expect(screen.getByText(emptyState)).toBeTruthy();
	expect(within(conversationNotices()).getByRole('alert').textContent).toContain(usageLimit);
});

it('keeps a failed send error when another thread is settled', async () => {
	const { client, launch, runAgent } = await renderThreadLaunch();
	client.registerMutation(api.threads.settle, null);
	fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	await act(async () => {
		launch.reject(new Error('Local agent unavailable.'));
	});
	const notices = conversationNotices();
	await waitFor(() =>
		expect(within(notices).getByRole('alert').textContent).toContain('Local agent unavailable.')
	);

	fireEvent.click(screen.getByRole('button', { name: 'Settle Other work' }));
	await flushPendingWork();

	expect(within(notices).getByRole('alert').textContent).toContain('Local agent unavailable.');
});

it('restores a failed send after the composer held other text', async () => {
	const { launch, runAgent } = await renderThreadLaunch();
	const composer = screen.getByRole('combobox');
	fireEvent.change(composer, { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	expect(composer).toHaveProperty('value', '');
	fireEvent.click(screen.getByText('Other work'));
	fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Different note' } });
	await act(async () => {
		launch.reject(new Error('Local agent unavailable.'));
	});
	fireEvent.click(screen.getByText('Robot work'));
	expect(screen.getByRole('combobox')).toHaveProperty('value', 'Different note');
	fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });
	await waitFor(() =>
		expect(screen.getByRole('combobox')).toHaveProperty('value', 'Fix the robot')
	);
	expect(within(conversationNotices()).getByRole('alert').textContent).toContain(
		'Local agent unavailable.'
	);
});

it('keeps a sent prompt cleared when returning to a thread before its lifecycle catches up', async () => {
	const { client, thread, launch, runAgent } = await renderThreadLaunch();
	const composer = screen.getByRole('combobox');
	fireEvent.change(composer, { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	vi.useFakeTimers();
	await act(async () => {
		fireEvent.click(send);
	});
	fireEvent.click(screen.getByText('Other work'));
	await act(async () => {
		launch.resolve({
			runId: fixtureId<'runs'>('run-new'),
			threadId: thread._id
		});
		await vi.advanceTimersByTimeAsync(31_000);
	});
	fireEvent.click(screen.getByText('Robot work'));
	expect(screen.getByRole('combobox')).toHaveProperty('value', '');
	expect(screen.getByRole('button', { name: 'Send message' })).toHaveProperty('disabled', true);
	expect(screen.queryByRole('alert')).toBeNull();
	await act(async () => {
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'running',
			run: { runId: fixtureId<'runs'>('run-new'), startedAt: 1 }
		});
	});
	expect(screen.getByRole('combobox')).toHaveProperty('value', '');
	expect(screen.getByRole('button', { name: 'Stop generation' })).toBeTruthy();
	expect(runAgent).toHaveBeenCalledOnce();
});

it('shows a retained-account sign-out failure in Account settings', async () => {
	await renderApp(createConvexFixtures(), createRuntime(createLocalApi()));
	fireEvent.click((await screen.findAllByRole('button', { name: 'Settings' }))[0]!);
	fireEvent.click(screen.getByRole('button', { name: 'Account' }));
	await screen.findByRole('button', { name: 'Sign Out' });
	await act(async () => {
		authState.update((current) => ({ ...current, error: 'Could not delete saved credentials.' }));
	});
	expect(screen.getByRole('alert').textContent).toBe('Could not delete saved credentials.');
	expect(screen.getByRole('button', { name: 'Sign Out' })).toHaveProperty('disabled', false);
	expect(screen.getByRole('button', { name: 'Show email address' }).textContent).toBe(
		'a@example.com'
	);
});

function conversationNotices() {
	return screen.getByRole('region', { name: 'Conversation notices' });
}
