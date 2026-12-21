// @vitest-environment-options {"url":"https://sprocket.test/"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FunctionReturnType } from 'convex/server';
import { api } from '@convex/_generated/api';
import { defaultProviderOrder } from '@convex/lib/providerOrder';
import type { Doc, Id } from '@convex/_generated/dataModel';
import type { AgentQuestionSnapshot } from '@convex/agentQuestions';
import type { AgentQuestionDetail } from '@convex/lib/agentQuestions';
import { authState, resetAuthRuntime } from '$lib/auth';
import type { ModelCatalog } from '$lib/chat/model-catalog';
import { ConvexTestClient, ConvexTestProvider, fixtureId } from '$lib/convex-test-client';
import { stubWebSocket } from '$lib/local/socket-test-support';
import type {
	ClaudeCodeStatus,
	MuseStatus,
	LocalApi,
	ProjectAttachment,
	TranscriptSnapshot,
	TranscriptRow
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
		listWorkspaceSkills: async () => ({ skills: [], warnings: [] }),
		searchWorkspace: unused,
		watchWorkspaceFiles: unused,
		workspaceEntryKind: unused,
		watchWorkspaceFile: unused,
		readWorkspaceText: unused,
		kicadModels: unused,
		kicadScene: unused,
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
		fetchTranscriptAttachment: unused,
		uploadTranscriptAttachment: unused,
		discardTranscriptAttachment: unused,
		openArtifact: unused,
		deleteArtifact: async () => {},
		watchArtifactSync: () => new Promise<void>(() => {}),
		requestRunCancellation: async () => {},
		regenerateThreadTitle: async () => {},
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
	client.registerAction(api.providerCredentials.getMyConfiguration, {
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
		azure: false
	});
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

function closeInbox() {
	const inbox = screen.getByRole('complementary', { name: 'Thread inbox' });
	fireEvent.click(within(inbox).getAllByRole('button', { name: 'Close sidebar' })[0]!);
}

async function openProjectFromHeading(from: string, target: string) {
	fireEvent.click(await projectTrigger(from));
	fireEvent.click(
		within(document.querySelector('.create-thread-project-control')!).getByRole('button', {
			name: target
		})
	);
	await flushPendingWork();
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

it.each(['sidebar', 'heading'])(
	'removes the current project from project lists and inbox queries through the %s',
	async (picker) => {
		const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
		alpha.lastUsedAt = 2;
		const beta = projectAttachment('/work/beta', 'repo-beta', 'Beta');
		let attachments = [alpha, beta];
		const client = createConvexFixtures();
		client.registerInbox([
			{ ...threadRecord('thread-1', 'repo-alpha', 'Alpha thread'), inbox: { state: 'working' } },
			threadRecord('thread-2', 'repo-beta', 'Beta thread')
		]);

		const removeProject = vi.fn<LocalApi['removeProject']>(async ({ workspacePath }) => {
			attachments = attachments.filter((attachment) => attachment.workspacePath !== workspacePath);
		});

		await renderApp(
			client,
			createRuntime(
				createLocalApi({ listProjectAttachments: async () => attachments, removeProject })
			)
		);
		const trigger = await projectTrigger('Alpha');
		const inbox = within(screen.getByRole('complementary', { name: 'Thread inbox' }));
		expect(await inbox.findByRole('region', { name: 'Working' })).toBeTruthy();

		if (picker === 'heading') {
			fireEvent.click(trigger);
			fireEvent.click(
				within(document.querySelector('.create-thread-project-control')!).getByRole('button', {
					name: 'Remove Alpha from project list'
				})
			);
		} else {
			fireEvent.click(screen.getByText('All projects', { selector: 'summary span' }));
			fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha from project list' }));
		}

		await waitFor(() =>
			expect(removeProject).toHaveBeenCalledWith({ workspacePath: alpha.workspacePath })
		);
		expect(await projectTrigger('Choose a project')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Remove Alpha from project list' })).toBeNull();
		expect(inbox.queryByRole('region', { name: 'Working' })).toBeNull();
		expect(inbox.getByText('Beta thread')).toBeTruthy();
	}
);

it('removes a project without waiting for uploads and restores the draft text when re-added', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');

	const upload =
		Promise.withResolvers<Awaited<ReturnType<LocalApi['uploadTranscriptAttachment']>>>();

	let attachments = [alpha];
	const discardTranscriptAttachment = vi.fn(async () => true);

	const removeProject = vi.fn<LocalApi['removeProject']>(async () => {
		attachments = [];
	});

	const desktop = createLocalApi({
		listProjectAttachments: async () => attachments,
		removeProject,
		uploadTranscriptAttachment: vi.fn(() => upload.promise),
		discardTranscriptAttachment,
		attachProject: async () => {
			attachments = [alpha];

			return alpha;
		},
		browseFilesystem: async () => ({ parentPath: '/home/me', entries: [] }),
		resolveWorkspacePath: async () => alpha
	});

	await renderApp(createConvexFixtures(), createRuntime(desktop));
	await projectTrigger('Alpha');
	fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Inspect these notes' } });
	fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, {
		target: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] }
	});
	await screen.findByLabelText('Uploading notes.txt');
	fireEvent.click(screen.getByText('All projects', { selector: 'summary span' }));
	fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha from project list' }));
	await waitFor(() =>
		expect(removeProject).toHaveBeenCalledWith({ workspacePath: alpha.workspacePath })
	);

	await act(async () => {
		upload.resolve({
			fileId: fixtureId<'files'>('late-upload'),
			name: 'notes.txt',
			mediaType: 'text/plain',
			size: 5
		});
	});
	expect(discardTranscriptAttachment).toHaveBeenCalledWith(
		expect.objectContaining({ fileId: 'late-upload' })
	);

	fireEvent.click(screen.getByRole('button', { name: 'Create or add project' }));
	const picker = screen.getByRole('dialog', { name: 'Add project' });
	fireEvent.click(within(picker).getByRole('button', { name: /^Local folder/ }));
	fireEvent.change(within(picker).getByRole('combobox'), {
		target: { value: alpha.workspacePath }
	});
	const add = within(picker).getByRole('button', { name: /^(Add|Create & add)/ });
	await waitFor(() => expect(add.hasAttribute('disabled')).toBe(false));
	fireEvent.click(add);
	await projectTrigger('Alpha');
	await waitFor(() =>
		expect(screen.getByRole('combobox')).toHaveProperty('value', 'Inspect these notes')
	);
	expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull();
});

it('keeps an unavailable project listed when removal fails and allows retry', async () => {
	const alpha = projectAttachment('/missing/alpha', 'repo-alpha', 'Alpha', 'unavailable');

	const removeProject = vi
		.fn<LocalApi['removeProject']>()
		.mockRejectedValueOnce(new Error('Could not save project list'))
		.mockResolvedValue(undefined);

	await renderApp(
		createConvexFixtures(),
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha], removeProject }))
	);

	const remove = () => {
		fireEvent.click(screen.getByText('All projects', { selector: 'summary span' }));
		fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha from project list' }));
	};

	remove();
	await screen.findByText('Could not save project list');
	remove();
	await waitFor(() =>
		expect(screen.queryByRole('button', { name: 'Remove Alpha from project list' })).toBeNull()
	);
});

it('deletes an attached project artifact through the local server and keeps failures retryable', async () => {
	const client = createConvexFixtures();
	client.registerInbox([threadRecord('thread-1', 'repo-alpha', 'Alpha thread')]);

	client.registerPaginatedQuery(api.artifacts.listArtifactMetadata, [
		{ _id: fixtureId<'artifacts'>('artifact-a'), title: 'Artifact notes' }
	]);

	const deleteArtifact = vi
		.fn<LocalApi['deleteArtifact']>()
		.mockRejectedValueOnce(new Error('artifact deletion timed out'))
		.mockResolvedValue(undefined);

	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [
					projectAttachment('/work/alpha', 'repo-alpha', 'Alpha')
				],
				deleteArtifact
			})
		)
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Alpha thread'));
	fireEvent.click(await screen.findByRole('button', { name: 'New tab' }));
	fireEvent.click(await screen.findByRole('button', { name: 'Artifacts' }));
	fireEvent.contextMenu(await screen.findByText('Artifact notes'));
	fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete artifact' }));
	expect((await screen.findByRole('alert')).textContent).toContain('artifact deletion timed out');
	fireEvent.click(screen.getByRole('menuitem', { name: 'Delete artifact' }));
	await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
	expect(deleteArtifact).toHaveBeenCalledTimes(2);
	expect(deleteArtifact).toHaveBeenLastCalledWith({
		userId: 'user-a',
		repositoryKey: 'repo-alpha',
		artifactId: 'artifact-a'
	});
});

it('shows live artifact content in a workspace tab and returns to the list once it is deleted', async () => {
	const client = createConvexFixtures();
	client.registerInbox([threadRecord('thread-1', 'repo-alpha', 'Alpha thread')]);

	const metadata = { _id: fixtureId<'artifacts'>('artifact-a'), title: 'Artifact notes' };

	let stored: Awaited<ReturnType<LocalApi['openArtifact']>> = {
		...metadata,
		userId: 'user-a',
		repositoryKey: 'repo-alpha',
		content: 'First draft',
		revision: 1,
		updatedAt: 1
	};

	client.registerPaginatedQuery(api.artifacts.listArtifactMetadata, [metadata]);
	let synced: Parameters<LocalApi['watchArtifactSync']>[1]['onEvent'] | undefined;

	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [
					projectAttachment('/work/alpha', 'repo-alpha', 'Alpha')
				],
				openArtifact: async () => stored,
				watchArtifactSync: (_request, { onEvent }) => {
					synced = onEvent;

					return new Promise<void>(() => {});
				}
			})
		)
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Alpha thread'));
	fireEvent.click(await screen.findByRole('button', { name: 'New tab' }));
	fireEvent.click(await screen.findByRole('button', { name: 'Artifacts' }));
	fireEvent.click(await screen.findByText('Artifact notes'));
	await screen.findByText('First draft');

	stored = { ...stored, content: 'Second draft' };
	act(() => synced?.({ artifactIds: [metadata._id] }));
	await screen.findByText('Second draft');

	act(() => client.registerPaginatedQuery(api.artifacts.listArtifactMetadata, []));
	await screen.findByText('No artifacts yet.');
});

it('opens the managed browser dashboard in a thread and keeps it mounted when splitting', async () => {
	const client = createConvexFixtures();
	client.registerInbox([threadRecord('thread-1', 'repo-alpha', 'Alpha thread')]);

	const ensureBrowser = vi.fn<LocalApi['ensureBrowser']>(async () => ({
		state: 'ready',
		error: null
	}));

	const localApi = createLocalApi({
		listProjectAttachments: async () => [projectAttachment('/work/alpha', 'repo-alpha', 'Alpha')],
		ensureBrowser
	});

	await renderApp(client, createRuntime(localApi));
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Alpha thread'));
	fireEvent.click(await screen.findByRole('button', { name: 'New tab' }));
	expect(ensureBrowser).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Browser' }));
	const iframe = await screen.findByTitle('Agent browser dashboard');
	const dashboard = `${localApi.browserDashboardUrl}?session=thread-1`;
	expect(iframe.getAttribute('src')).toBe(dashboard);
	const external = screen.getByRole('link', { name: 'Open browser dashboard in a new tab' });
	expect(external.getAttribute('href')).toBe(dashboard);
	expect(ensureBrowser).toHaveBeenCalledOnce();
	fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
	expect(screen.getByTitle('Agent browser dashboard')).toBe(iframe);
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	expect(ensureBrowser).toHaveBeenCalledOnce();
});

it('restores each thread workspace when switching between threads in one project', async () => {
	const client = createConvexFixtures();
	const first = threadRecord('thread-1', 'repo-alpha', 'First workspace');
	const second = threadRecord('thread-2', 'repo-alpha', 'Second workspace');
	client.registerInbox([first, second]);
	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [
					projectAttachment('/work/alpha', 'repo-alpha', 'Alpha')
				]
			})
		)
	);
	await projectTrigger('Alpha');
	expect(screen.getByRole('textbox')).toBeTruthy();
	expect(screen.getByRole('tab', { name: 'Thread' }).getAttribute('aria-selected')).toBe('true');
	fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	fireEvent.click(await screen.findByText('First workspace'));
	expect(screen.getAllByRole('tablist')).toHaveLength(1);
	fireEvent.click(screen.getByRole('button', { name: 'Split right' }));
	fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
	expect(screen.getAllByRole('tablist')).toHaveLength(2);

	fireEvent.click(screen.getByText('Second workspace'));
	expect(screen.getAllByRole('tab')).toHaveLength(1);
	expect(screen.getByRole('tab', { name: 'Thread' }).getAttribute('aria-selected')).toBe('true');
	fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
	fireEvent.click(screen.getByRole('button', { name: 'Files' }));

	fireEvent.click(screen.getByText('First workspace'));
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	expect(screen.getByRole('tab', { name: 'Artifacts' }).getAttribute('aria-selected')).toBe('true');
	fireEvent.click(screen.getByText('Second workspace'));
	expect(screen.getAllByRole('tablist')).toHaveLength(1);
	expect(screen.getByRole('tab', { name: 'Files' }).getAttribute('aria-selected')).toBe('true');

	fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
	expect(screen.getByRole('textbox')).toBeTruthy();
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	fireEvent.click(screen.getByText('First workspace'));
	expect(screen.getAllByRole('tablist')).toHaveLength(2);
	expect(screen.getByRole('tab', { name: 'Artifacts' }).getAttribute('aria-selected')).toBe('true');
});

it('shares local message recency across the project menus and recent directories', async () => {
	const alpha = { ...projectAttachment('/work/alpha', 'repo-alpha', 'Alpha'), lastUsedAt: 500 };

	const beta = {
		...projectAttachment('/work/beta', 'repo-beta', 'Beta'),
		lastMessageSentAt: 200
	};

	const gamma = {
		...projectAttachment('/work/gamma', 'repo-gamma', 'Gamma'),
		lastMessageSentAt: 100
	};

	await renderApp(
		createConvexFixtures(),
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [alpha, gamma, beta],
				browseFilesystem: async () => ({ parentPath: '/home', entries: [] })
			})
		)
	);
	fireEvent.click(await projectTrigger('Beta'));
	expect(
		Array.from(document.querySelectorAll('.create-thread-project-control [aria-pressed]')).map(
			(item) => item.getAttribute('aria-label')
		)
	).toEqual(['Beta', 'Gamma', 'Alpha']);
	fireEvent.click(await projectTrigger('Beta'));
	expect(
		Array.from(document.querySelectorAll('.inbox-project-option')).map((item) => item.textContent)
	).toEqual(['All projects', 'Beta', 'Gamma', 'Alpha', 'Add project']);
	fireEvent.click(screen.getByRole('button', { name: 'Create or add project' }));
	const dialog = await screen.findByRole('dialog');
	fireEvent.click(within(dialog).getByRole('button', { name: /^Local folder/ }));

	const recents = within(dialog)
		.getAllByRole('button')
		.filter((button) => ['alpha', 'beta', 'gamma'].includes(button.textContent ?? ''));

	expect(recents.map((button) => button.textContent)).toEqual(['beta', 'gamma', 'alpha']);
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

it('refreshes message recency after a successful send even when another project is open', async () => {
	const alpha = {
		...projectAttachment('/work/alpha', 'repo-alpha', 'Alpha'),
		lastMessageSentAt: 10
	};

	const beta = projectAttachment('/work/beta', 'repo-beta', 'Beta');
	const launch = Promise.withResolvers<Awaited<ReturnType<LocalApi['runAgent']>>>();
	const runAgent = vi.fn<LocalApi['runAgent']>(() => launch.promise);
	let sent = false;
	await renderApp(
		createConvexFixtures(),
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [alpha, { ...beta, lastMessageSentAt: sent ? 20 : 0 }],
				resolveWorkspacePath: async ({ workspacePath }) =>
					workspacePath === beta.workspacePath ? beta : alpha,
				runAgent
			})
		)
	);
	await openProjectFromHeading('Alpha', 'Beta');
	const composer = screen.getByRole('combobox');
	fireEvent.change(composer, { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	fireEvent.click(await projectTrigger('Beta'));
	expect(
		Array.from(document.querySelectorAll('.create-thread-project-control [aria-pressed]')).map(
			(item) => item.getAttribute('aria-label')
		)
	).toEqual(['Alpha', 'Beta']);
	fireEvent.click(await projectTrigger('Beta'));
	await openProjectFromHeading('Beta', 'Alpha');
	await act(async () => {
		sent = true;
		launch.resolve({
			runId: fixtureId<'runs'>('run-new'),
			threadId: fixtureId<'threadRecords'>('thread-new')
		});
	});
	fireEvent.click(await projectTrigger('Alpha'));
	await waitFor(() =>
		expect(
			Array.from(document.querySelectorAll('.create-thread-project-control [aria-pressed]')).map(
				(item) => item.getAttribute('aria-label')
			)
		).toEqual(['Beta', 'Alpha'])
	);
}, 15_000);

it('surfaces a verification failure for the initially selected project', async () => {
	const unavailable = projectAttachment(
		'/work/alpha',
		'repo-alpha',
		'Alpha',
		'unavailable',
		'Alpha is offline.'
	);

	await renderApp(
		createConvexFixtures(),
		createRuntime(createLocalApi({ listProjectAttachments: async () => [unavailable] }))
	);

	expect(await projectTrigger('Alpha')).toBeTruthy();
	expect(await screen.findByText('Alpha is offline.')).toBeTruthy();
});

it('keeps the project the user opens while an earlier attachment refresh is in flight', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const beta = projectAttachment('/work/beta', 'repo-beta', 'Beta');
	const gamma = projectAttachment('/work/gamma', 'repo-gamma', 'Gamma');
	const canonicalAlpha = projectAttachment('/work/alpha-renamed', 'repo-alpha', 'Alpha (renamed)');
	const verifyBeta = Promise.withResolvers<ProjectAttachment[]>();
	const staleRefresh = Promise.withResolvers<ProjectAttachment[]>();

	const resolveWorkspacePath = vi.fn(async () => ({
		workspacePath: alpha.workspacePath,
		displayName: alpha.displayName,
		repositoryKey: alpha.repositoryKey,
		attachmentKey: alpha.attachmentKey
	}));

	let listCalls = 0;

	const listProjectAttachments = async () => {
		listCalls += 1;

		if (listCalls <= 3) return [alpha, beta, gamma];

		if (listCalls === 4) return verifyBeta.promise;

		if (listCalls === 5) return staleRefresh.promise;

		return new Promise<ProjectAttachment[]>(() => {});
	};

	await renderApp(
		createConvexFixtures(),
		createRuntime(createLocalApi({ listProjectAttachments, resolveWorkspacePath }))
	);
	await projectTrigger('Alpha');
	await waitFor(() => expect(listCalls).toBe(3));

	await openProjectFromHeading('Alpha', 'Beta');
	await projectTrigger('Beta');
	await waitFor(() => expect(listCalls).toBe(4));
	await act(async () => {
		verifyBeta.resolve([alpha, beta, gamma]);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	await waitFor(() => expect(listCalls).toBe(5));

	await openProjectFromHeading('Beta', 'Gamma');
	await projectTrigger('Gamma');
	await waitFor(() => expect(listCalls).toBe(6));
	await act(async () => {
		staleRefresh.resolve([gamma, canonicalAlpha]);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	expect(await projectTrigger('Gamma')).toBeTruthy();
	expect(resolveWorkspacePath).not.toHaveBeenCalled();
});

it('keeps a saved theme until the preference subscription advances', async () => {
	const client = createConvexFixtures();
	const save = Promise.withResolvers<null>();

	const preferences: Doc<'uiPreferences'> = {
		_id: fixtureId<'uiPreferences'>('preferences-a'),
		_creationTime: 1,
		userId: 'user-a',
		theme: 'light'
	};

	client.registerQuery(api.uiPreferences.getMine, preferences);
	client.registerMutation(api.uiPreferences.setTheme, save.promise);
	await renderApp(client, createRuntime(createLocalApi()));
	fireEvent.click(await screen.findByRole('button', { name: 'Switch to dark mode' }));
	await act(async () => {
		save.resolve(null);
	});
	expect(document.documentElement.dataset.theme).toBe('dark');
	expect(screen.getByRole('button', { name: 'Switch to light mode' })).toBeTruthy();
	await act(async () => {
		client.registerQuery(api.uiPreferences.getMine, { ...preferences, theme: 'dark' });
	});
	expect(document.documentElement.dataset.theme).toBe('dark');
	await act(async () => {
		client.registerQuery(api.uiPreferences.getMine, { ...preferences, theme: 'light' });
	});
	expect(document.documentElement.dataset.theme).toBe('light');
	expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBeTruthy();
});

it('applies a remote theme update received while a local theme save is pending', async () => {
	const client = createConvexFixtures();
	const save = Promise.withResolvers<null>();

	const preferences: Doc<'uiPreferences'> = {
		_id: fixtureId<'uiPreferences'>('preferences-a'),
		_creationTime: 1,
		userId: 'user-a',
		theme: 'light'
	};

	client.registerQuery(api.uiPreferences.getMine, preferences);
	client.registerMutation(api.uiPreferences.setTheme, save.promise);
	await renderApp(client, createRuntime(createLocalApi()));
	fireEvent.click(await screen.findByRole('button', { name: 'Switch to dark mode' }));
	expect(document.documentElement.dataset.theme).toBe('dark');
	await act(async () => {
		client.registerQuery(api.uiPreferences.getMine, { ...preferences, theme: 'dark' });
	});
	await act(async () => {
		client.registerQuery(api.uiPreferences.getMine, { ...preferences, theme: 'light' });
	});
	expect(document.documentElement.dataset.theme).toBe('dark');
	await act(async () => {
		save.resolve(null);
	});
	expect(document.documentElement.dataset.theme).toBe('light');
	expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBeTruthy();
});

it('submits with current attachments when a newer refresh supersedes the submission refresh', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const beta = projectAttachment('/work/beta', 'repo-beta', 'Beta');
	const changedAlpha = projectAttachment('/work/alpha', 'repo-new-alpha', 'Alpha');
	const staleRefresh = Promise.withResolvers<ProjectAttachment[]>();

	const runAgent = vi.fn(async () => ({
		runId: fixtureId<'runs'>('run-new'),
		threadId: fixtureId<'threadRecords'>('thread-new')
	}));

	let listCalls = 0;

	const listProjectAttachments = async () => {
		listCalls += 1;

		if (listCalls <= 3) return [alpha, beta];

		if (listCalls === 4) return staleRefresh.promise;

		return [changedAlpha, beta];
	};

	await renderApp(
		createConvexFixtures(),
		createRuntime(
			createLocalApi({
				listProjectAttachments,
				resolveWorkspacePath: async () => ({
					workspacePath: changedAlpha.workspacePath,
					repositoryKey: changedAlpha.repositoryKey,
					displayName: changedAlpha.displayName,
					attachmentKey: changedAlpha.attachmentKey
				}),
				runAgent
			})
		)
	);
	await projectTrigger('Alpha');
	await waitFor(() => expect(listCalls).toBe(3));
	fireEvent.change(
		screen.getByPlaceholderText(
			'Ask anything, use / for commands, @ to tag files/folders, and $ for skills'
		),
		{ target: { value: 'Fix the robot' } }
	);
	fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
	await waitFor(() => expect(listCalls).toBe(4));
	await openProjectFromHeading('Alpha', 'Beta');
	await waitFor(() => expect(listCalls).toBe(6));
	await act(async () => {
		staleRefresh.resolve([]);
	});
	await waitFor(() =>
		expect(runAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				workspacePath: '/work/alpha',
				repositoryKey: 'repo-new-alpha',
				prompt: 'Fix the robot'
			})
		)
	);
});

it('keeps a local submission Starting beyond the old timeout until it starts', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const launch = Promise.withResolvers<Awaited<ReturnType<LocalApi['runAgent']>>>();
	const runAgent = vi.fn<LocalApi['runAgent']>(() => launch.promise);
	const thread = threadRecord('thread-1', 'repo-alpha', 'Existing robot work');
	const priorRunId = fixtureId<'runs'>('prior-run');
	const nextRunId = fixtureId<'runs'>('run-new');
	const client = createConvexFixtures();
	client.registerInbox([thread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'completed',
		run: { runId: priorRunId, startedAt: 1 }
	});
	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [alpha],
				resolveWorkspacePath: async () => alpha,
				runAgent
			})
		)
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Existing robot work'));
	const composer = screen.getByRole('combobox');
	fireEvent.change(composer, { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	vi.useFakeTimers();

	try {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(60_000);
		});
		expect(composer).toHaveProperty('value', '');
		expect(screen.getByText('Starting agent…')).toBeTruthy();
		expect(send).toHaveProperty('disabled', true);
		expect(runAgent).toHaveBeenCalledOnce();
		await act(async () => {
			launch.resolve({ runId: nextRunId, threadId: thread._id });
			client.registerQuery(api.chat.selectedThreadLifecycle, {
				threadId: thread._id,
				phase: 'running',
				run: { runId: nextRunId, startedAt: Date.now() }
			});
		});
		expect(screen.queryByText('Starting agent…')).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});

it('restores the submitted prompt and error when an agent launch fails', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const listProjectAttachments = vi.fn(async () => [alpha]);
	const launch = Promise.withResolvers<Awaited<ReturnType<LocalApi['runAgent']>>>();
	const runAgent = vi.fn<LocalApi['runAgent']>(() => launch.promise);
	await renderApp(
		createConvexFixtures(),
		createRuntime(
			createLocalApi({
				listProjectAttachments,
				resolveWorkspacePath: async () => alpha,
				runAgent
			})
		)
	);
	await projectTrigger('Alpha');
	await waitFor(() => expect(listProjectAttachments).toHaveBeenCalledTimes(3));
	const composer = screen.getByRole('combobox');
	fireEvent.change(composer, { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	expect(composer).toHaveProperty('value', '');
	await act(async () => {
		launch.reject(new Error('Local agent unavailable.'));
	});
	await waitFor(() => expect(composer).toHaveProperty('value', 'Fix the robot'));
	expect(within(conversationNotices()).getByRole('alert').textContent).toContain(
		'Local agent unavailable.'
	);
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

it('blocks sending while Sprocket is the only provider and has no usage left', async () => {
	const { client } = await renderThreadLaunch();

	await act(async () => {
		client.registerQuery(api.usage.getMyUsage, {
			tier: 'free',
			tierLabel: 'Free',
			exhausted: true,
			resetsAt: Date.now() + 60_000,
			meters: [{ id: 'modelUsage', label: 'Usage', used: 0, limit: 0, resetsAt: Date.now() }]
		});
	});

	fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Fix the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	expect(await screen.findByText("Your plan doesn't include Sprocket AI usage.")).toBeTruthy();
	expect(send).toHaveProperty('disabled', true);

	await act(async () => {
		client.registerQuery(api.uiPreferences.getMine, {
			providerOrder: [
				{ provider: 'spikonado', enabled: true },
				{ provider: 'openai', enabled: true }
			]
		});
	});
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
});

it('leaves the open thread once it is deleted', async () => {
	const { client } = await renderThreadLaunch();
	expect(document.querySelector('[aria-current="page"]')?.textContent).toContain('Robot work');

	await act(async () => {
		client.registerQuery(api.threads.getByThreadId, null);
	});

	await waitFor(() => expect(document.querySelector('[aria-current="page"]')).toBeNull());
	expect(screen.queryByRole('alert')).toBeNull();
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

it('collapses a pending question once its run has finished', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Fix the robot');
	const client = createConvexFixtures();
	client.registerInbox([thread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.agentQuestions.headPendingForThread, {
		threadId: thread._id,
		questionId: fixtureId<'agentQuestions'>('question-1'),
		question: 'Which board should I target?',
		options: [{ id: 'option-a', label: 'Option A' }],
		status: 'pending',
		sequence: 1
	});
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'waiting_for_input',
		run: { runId: fixtureId<'runs'>('run-1'), startedAt: 1, completedAt: 2 }
	});

	await renderApp(
		client,
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha] }))
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	const toggle = await screen.findByRole('button', { name: 'Expand question' });
	expect(screen.queryByRole('button', { name: 'Option A' })).toBeNull();
	expect(screen.queryByText('Agent is running')).toBeNull();

	fireEvent.click(toggle);
	expect(screen.getByRole('button', { name: 'Option A' })).toBeTruthy();
});

it('replaces Stop with Skip question while a question is pending', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Fix the robot');

	const question: AgentQuestionSnapshot = {
		threadId: thread._id,
		questionId: fixtureId<'agentQuestions'>('question-1'),
		question: 'Which board should I target?',
		options: [{ id: 'option-a', label: 'Option A' }],
		status: 'pending',
		sequence: 1,
		timeoutAt: 1_000_000
	};

	const runId = fixtureId<'runs'>('run-1');

	const client = createConvexFixtures();
	client.registerInbox([thread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.agentQuestions.headPendingForThread, question);
	client.registerMutation(api.agentRuntime.requestCancellation, true);
	client.registerMutation(api.agentQuestions.skip, { continuation: undefined });

	const mutation = vi.spyOn(client, 'mutation');

	await renderApp(
		client,
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha] }))
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	expect(await screen.findByText(question.question)).toBeTruthy();
	expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();

	await act(async () => {
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'waiting_for_input',
			run: { runId, startedAt: 1 }
		});
	});
	expect(screen.queryByRole('button', { name: 'Stop generation' })).toBeNull();
	expect(screen.getByText('Agent is running')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Skip question' }));
	await waitFor(() =>
		expect(mutation).toHaveBeenCalledWith(
			api.agentQuestions.skip,
			{ threadId: thread._id, questionId: question.questionId },
			{}
		)
	);

	await act(async () => {
		client.registerQuery(api.agentQuestions.headPendingForThread, null);
	});
	fireEvent.click(await screen.findByRole('button', { name: 'Stop generation' }));
	await waitFor(() =>
		expect(mutation).toHaveBeenCalledWith(api.agentRuntime.requestCancellation, { runId })
	);
});

async function renderDetailedQuestion(
	detail: AgentQuestionDetail,
	options: AgentQuestionSnapshot['options'],
	localApi: Partial<LocalApi> = {}
) {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Fix the robot');

	const question: AgentQuestionSnapshot = {
		threadId: thread._id,
		questionId: fixtureId<'agentQuestions'>('question-1'),
		question: 'Needs you',
		options,
		detail,
		status: 'pending',
		sequence: 1
	};

	const client = createConvexFixtures();
	client.registerInbox([thread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.agentQuestions.headPendingForThread, question);
	client.registerMutation(api.agentQuestions.answer, {
		question: { ...question, status: 'answered' },
		continuation: undefined
	});

	const mutation = vi.spyOn(client, 'mutation');

	await renderApp(
		client,
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha], ...localApi }))
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	expect(await screen.findByText('Needs you')).toBeTruthy();

	return { mutation, question };
}

it('answers a connector request once the requested server is added', async () => {
	const addMcpConnector = vi.fn<LocalApi['addMcpConnector']>(async () => ({
		id: 'custom:local:team-linear',
		name: 'Linear',
		transport: { type: 'stdio', command: 'npx', args: ['linear-mcp'], env: ['LINEAR_API_KEY'] }
	}));

	const { mutation, question } = await renderDetailedQuestion(
		{
			type: 'connector',
			connector: {
				type: 'stdio',
				name: 'Linear',
				command: 'npx',
				args: ['linear-mcp'],
				env: ['LINEAR_API_KEY']
			}
		},
		[{ id: 'connected', label: 'Connected' }],
		{ addMcpConnector }
	);

	expect(screen.getByText('npx linear-mcp')).toBeTruthy();
	expect(screen.getByLabelText<HTMLInputElement>('ID').value).toBe('linear');
	fireEvent.change(screen.getByLabelText('ID'), { target: { value: 'team-linear' } });
	fireEvent.change(screen.getByLabelText('LINEAR_API_KEY'), { target: { value: 'lin_secret' } });
	fireEvent.click(screen.getByRole('button', { name: 'Install' }));

	await waitFor(() =>
		expect(mutation).toHaveBeenCalledWith(
			api.agentQuestions.answer,
			expect.objectContaining({ questionId: question.questionId, optionId: 'connected' }),
			{}
		)
	);
	expect(addMcpConnector).toHaveBeenCalledWith(expect.any(String), {
		id: 'team-linear',
		name: 'Linear',
		transport: {
			type: 'stdio',
			command: 'npx',
			args: ['linear-mcp'],
			env: { LINEAR_API_KEY: 'lin_secret' }
		}
	});
});

it.each([
	{ error: null, message: 'Failed to stop run.' },
	{ error: new Error('Server unavailable.'), message: 'Server unavailable.' }
])('shows "$message" when stopping a run fails', async ({ error, message }) => {
	const { client, thread } = await renderThreadLaunch();
	await flushPendingWork();

	const mutation = vi.spyOn(client, 'mutation').mockRejectedValueOnce(error);

	await act(async () => {
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'running',
			run: { runId: fixtureId<'runs'>('run-1'), startedAt: 1 }
		});
	});
	const stop = await screen.findByRole('button', { name: 'Stop generation' });

	await act(async () => {
		fireEvent.click(stop);
	});

	await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(message));
	expect(mutation).toHaveBeenCalledWith(api.agentRuntime.requestCancellation, { runId: 'run-1' });
});

it('shows a failed run beside the composer and scopes it to the selected thread', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Fix the robot');
	const otherThread = threadRecord('thread-2', 'repo-alpha', 'Other work');
	const error = 'ChatGPT usage limit reached. Try again after it resets or switch providers.';
	const client = createConvexFixtures();
	client.registerInbox([thread, otherThread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'failed',
		run: { runId: fixtureId<'runs'>('run-1'), startedAt: 1, lastError: error }
	});
	await renderApp(
		client,
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha] }))
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	expect((await within(conversationNotices()).findByRole('alert')).textContent).toContain(error);
	expect(screen.getByRole('button', { name: 'Continue working' })).toBeTruthy();

	fireEvent.click(await screen.findByText('Other work'));
	await waitFor(() => expect(within(conversationNotices()).queryByRole('alert')).toBeNull());

	fireEvent.click(await screen.findByText('Fix the robot'));
	expect((await within(conversationNotices()).findByRole('alert')).textContent).toContain(error);
	const composer = screen.getByRole('group', { name: 'Message composer' });
	await act(async () => {
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'running',
			run: { runId: fixtureId<'runs'>('run-2'), startedAt: Date.now() }
		});
	});
	expect(within(composer).getByRole('button', { name: 'Stop generation' })).toBeTruthy();
});

it('shows reconnecting beside an empty selected conversation and clears it on recovery', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Fix the robot');
	const otherThread = threadRecord('thread-2', 'repo-alpha', 'Other work');
	const client = createConvexFixtures();
	client.registerInbox([thread, otherThread]);

	const watchers = new Map<string, Parameters<LocalApi['watchTranscript']>[1]['onEvent']>();

	let stale = true;
	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [alpha],
				watchTranscript: (request, handlers) => {
					watchers.set(request.threadId, handlers.onEvent);
					handlers.onEvent({
						...emptyTranscriptSnapshot(),
						stale: request.threadId === thread._id && stale
					});

					return new Promise<void>(() => {});
				}
			})
		)
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	expect((await within(conversationNotices()).findByRole('status')).textContent).toContain(
		'Reconnecting to conversation history'
	);
	expect(
		within(screen.getByRole('group', { name: 'Message composer' })).getByRole('combobox')
	).toBeTruthy();

	fireEvent.click(await screen.findByText('Other work'));
	await waitFor(() => expect(within(conversationNotices()).queryByRole('status')).toBeNull());
	await act(async () => {
		watchers.get(thread._id)?.({ ...emptyTranscriptSnapshot(), stale });
	});
	expect(within(conversationNotices()).queryByRole('status')).toBeNull();

	fireEvent.click(await screen.findByText('Fix the robot'));
	await within(conversationNotices()).findByRole('status');
	await act(async () => {
		stale = false;
		watchers.get(thread._id)?.(emptyTranscriptSnapshot());
	});
	await waitFor(() => expect(within(conversationNotices()).queryByRole('status')).toBeNull());
});

it('renders transcript snapshots progressively and allows sending before older history arrives', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Remote robot work');
	const launch = Promise.withResolvers<Awaited<ReturnType<LocalApi['runAgent']>>>();
	const runAgent = vi.fn<LocalApi['runAgent']>(() => launch.promise);
	const initial = Promise.withResolvers<TranscriptSnapshot>();
	let update: Parameters<LocalApi['watchTranscript']>[1]['onEvent'] | undefined;

	const recent: TranscriptRow = {
		id: 'text-40-0',
		runId: fixtureId<'runs'>('prior-run'),
		kind: 'text',
		text: 'The latest robot update',
		running: false
	};

	const client = createConvexFixtures();
	client.registerInbox([thread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'completed',
		run: { runId: fixtureId<'runs'>('prior-run'), startedAt: 1 }
	});
	await renderApp(
		client,
		createRuntime(
			createLocalApi({
				listProjectAttachments: async () => [alpha],
				resolveWorkspacePath: async () => alpha,
				runAgent,
				watchTranscript: (_request, handlers) => {
					update = handlers.onEvent;
					void initial.promise.then(handlers.onEvent);

					return new Promise<void>(() => {});
				}
			})
		)
	);
	fireEvent.click(await screen.findByText('Remote robot work'));
	closeInbox();
	await waitFor(() => expect(update).toBeDefined());
	expect(screen.queryByText('Loading conversation history...')).toBeNull();
	act(() => update?.({ type: 'downloading' }));
	expect(await screen.findByText('Loading conversation history...')).toBeTruthy();
	await act(async () => {
		initial.resolve({
			...emptyTranscriptSnapshot(),
			rows: [recent],
			nextBefore: 40
		});
	});
	expect(await screen.findByText('The latest robot update')).toBeTruthy();
	expect(screen.queryByText('Loading conversation history...')).toBeNull();
	fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Continue with the robot' } });
	const send = screen.getByRole('button', { name: 'Send message' });
	await waitFor(() => expect(send).toHaveProperty('disabled', false));
	fireEvent.click(send);
	await waitFor(() => expect(runAgent).toHaveBeenCalledOnce());
	expect(runAgent).toHaveBeenCalledWith(
		expect.objectContaining({ threadId: thread._id, prompt: 'Continue with the robot' })
	);
	await act(async () => {
		update?.({
			...emptyTranscriptSnapshot(),
			rows: [{ ...recent, id: 'text-1-0', text: 'An older robot update' }, recent]
		});
	});
	expect(await screen.findByText('An older robot update')).toBeTruthy();
	await waitFor(() => expect(screen.queryByText('Loading history')).toBeNull());
});

it('keeps keyboard navigation while the inbox is paused and refreshes on return', async () => {
	const { client, thread, otherThread } = await renderThreadLaunch();

	const child = {
		...threadRecord('child', thread.repositoryKey, 'Robot subagent'),
		parentThreadId: thread._id
	};

	act(() => {
		client.registerPaginatedQuery(api.threads.listChildren, [child]);
		client.handleQuery(api.threads.subtreeSummaryForThread, ({ threadId }) => ({
			descendantCount: threadId === thread._id ? 1 : 0,
			workingDescendantCount: 0,
			anyActive: false,
			descendantsActive: false,
			waitingForInput: false
		}));
		client.handleQuery(api.threads.getByThreadId, ({ threadId }) =>
			threadId === otherThread._id ? otherThread : thread
		);
		client.handleQuery(
			api.chat.selectedThreadLifecycle,
			({ threadId }): FunctionReturnType<typeof api.chat.selectedThreadLifecycle> =>
				threadId === otherThread._id
					? {
							threadId,
							phase: 'running',
							run: { runId: fixtureId<'runs'>('other-run'), startedAt: 1 }
						}
					: { threadId, phase: 'idle', run: null }
		);
	});
	fireEvent.click(
		await screen.findByRole('button', { name: 'Expand subagents of Robot work: 1 subagent' })
	);
	expect(await screen.findByRole('button', { name: child.title })).toBeTruthy();

	const inboxQueries = [
		api.inbox.overview,
		api.threads.ancestorChain,
		api.threads.subtreeSummaryForThread,
		api.threads.listChildren
	];

	const subscriptions = () => inboxQueries.map((query) => client.isSubscribed(query));
	expect(subscriptions()).toEqual([true, true, true, true]);
	expect(client.isSubscribed(api.inbox.list)).toBe(false);

	closeInbox();
	await waitFor(() => expect(subscriptions()).toEqual([false, false, false, false]));
	expect(client.isSubscribed(api.chat.selectedThreadLifecycle)).toBe(true);

	client.registerInbox([{ ...thread, title: 'Renamed while hidden' }]);
	client.registerPaginatedQuery(api.threads.listChildren, [
		{ ...child, title: 'Updated subagent' }
	]);
	fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true });
	expect(await screen.findByRole('button', { name: 'Stop generation' })).toBeTruthy();
	fireEvent.keyDown(window, { key: 'ArrowUp', altKey: true });
	expect(await screen.findByRole('button', { name: 'Send message' })).toBeTruthy();
	expect(subscriptions()).toEqual([false, false, false, false]);

	fireEvent.click(screen.getByRole('button', { name: 'Open sidebar' }));
	expect(
		await screen.findByRole('button', { name: 'Renamed while hidden', current: 'page' })
	).toBeTruthy();
	expect(await screen.findByRole('button', { name: 'Updated subagent' })).toBeTruthy();

	fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
	await waitFor(() => expect(subscriptions()).toEqual([false, false, false, false]));
	expect(client.isSubscribed(api.chat.selectedThreadLifecycle)).toBe(true);

	fireEvent.click(screen.getByRole('button', { name: 'Back' }));
	await waitFor(() => expect(subscriptions()).toEqual([true, true, true, true]));
	expect(await screen.findByRole('button', { name: 'Updated subagent' })).toBeTruthy();
});

it('launches the continuation prompt after an agent question is answered', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');
	const thread = threadRecord('thread-1', 'repo-alpha', 'Fix the robot');
	const questionId = fixtureId<'agentQuestions'>('question-1');
	const continuationRunId = fixtureId<'runs'>('run-1');

	const question: AgentQuestionSnapshot = {
		threadId: thread._id,
		questionId,
		question: 'Which board should I target?',
		options: [{ id: 'option-a', label: 'Option A' }],
		status: 'pending',
		sequence: 1,
		timeoutAt: 1_000_000
	};

	const runAgent = vi.fn(async () => ({
		runId: fixtureId<'runs'>('run-2'),
		threadId: thread._id
	}));

	const client = createConvexFixtures();
	client.registerInbox([thread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'waiting_for_input',
		run: { runId: continuationRunId, startedAt: 1 }
	});
	client.registerQuery(api.agentQuestions.headPendingForThread, question);
	client.registerMutation(api.agentQuestions.answer, {
		question: { ...question, status: 'answered', answer: { optionId: 'option-a' } },
		continuation: { runId: continuationRunId, prompt: 'Continue with the robot fix' }
	});

	await renderApp(
		client,
		createRuntime(createLocalApi({ listProjectAttachments: async () => [alpha], runAgent }))
	);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	expect(await screen.findByText('Which board should I target?')).toBeTruthy();

	fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Use board A' } });
	fireEvent.click(screen.getByRole('button', { name: 'Option A' }));
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
	});

	await waitFor(() =>
		expect(runAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: 'Continue with the robot fix',
				continuationOfRunId: continuationRunId
			})
		)
	);
});

it('launches a continuation answered before leaving the thread when returning to it', async () => {
	const alpha = projectAttachment('/work/alpha', 'repo-alpha', 'Alpha');

	const thread = {
		...threadRecord('thread-1', 'repo-alpha', 'Fix the robot'),
		selectedModel: 'gpt-6.1-sol'
	};

	const otherThread = threadRecord('thread-2', 'repo-alpha', 'Other work');

	const question: AgentQuestionSnapshot = {
		threadId: thread._id,
		questionId: fixtureId<'agentQuestions'>('question-1'),
		question: 'Which board should I target?',
		options: [{ id: 'option-a', label: 'Option A' }],
		status: 'pending',
		sequence: 1,
		timeoutAt: 1_000_000
	};

	const continuationRunId = fixtureId<'runs'>('run-1');

	const answer = Promise.withResolvers<{
		question: AgentQuestionSnapshot;
		continuation: { runId: Id<'runs'>; prompt: string };
	}>();

	const launch = Promise.withResolvers<Awaited<ReturnType<LocalApi['runAgent']>>>();
	const runAgent = vi.fn<LocalApi['runAgent']>(() => launch.promise);
	const client = createConvexFixtures();
	client.registerInbox([thread, otherThread]);
	client.registerQuery(api.threads.getByThreadId, thread);
	client.registerQuery(api.chat.selectedThreadLifecycle, {
		threadId: thread._id,
		phase: 'waiting_for_input',
		run: { runId: continuationRunId, startedAt: 1 }
	});
	client.registerQuery(api.agentQuestions.headPendingForThread, question);
	client.registerMutation(api.agentQuestions.answer, answer.promise);

	const runtime = createRuntime(
		createLocalApi({
			listProjectAttachments: async () => [alpha],
			runAgent
		})
	);

	runtime.fetchGatewayModelCatalog = async () => ({
		...modelCatalog,
		models: [
			...modelCatalog.models,
			{ ...modelCatalog.models[0], id: thread.selectedModel, provider: 'openai' }
		]
	});
	await renderApp(client, runtime);
	await projectTrigger('Alpha');
	fireEvent.click(await screen.findByText('Fix the robot'));
	fireEvent.click(await screen.findByRole('button', { name: 'Option A' }));
	fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
	fireEvent.click(await screen.findByText('Other work'));
	await act(async () => {
		client.registerQuery(api.agentQuestions.headPendingForThread, null);
		client.registerQuery(api.chat.selectedThreadLifecycle, {
			threadId: thread._id,
			phase: 'completed',
			run: { runId: continuationRunId, startedAt: 1 }
		});
		answer.resolve({
			question: { ...question, status: 'answered', answer: { optionId: 'option-a' } },
			continuation: { runId: continuationRunId, prompt: 'Continue with the robot fix' }
		});
	});
	fireEvent.click(await screen.findByText('Fix the robot'));
	await waitFor(() =>
		expect(runAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				selectedModel: thread.selectedModel,
				prompt: 'Continue with the robot fix',
				continuationOfRunId: continuationRunId
			})
		)
	);
});

it('opens General by default and resets to it when reopening settings', async () => {
	const client = createConvexFixtures();
	await renderApp(client, createRuntime(createLocalApi()));
	fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
	expect(screen.getByRole('heading', { name: 'General' })).toBeTruthy();
	expect(screen.getByRole('button', { name: 'General', current: 'page' })).toBeTruthy();
	expect(screen.getByRole('switch', { name: 'Automatically name threads' })).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Account' }));
	expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Back' }));
	fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
	expect(screen.getByRole('heading', { name: 'General' })).toBeTruthy();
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

it("removes a connected provider's API key from its form in Providers", async () => {
	const client = createConvexFixtures();
	client.registerQuery(api.uiPreferences.getMyProviderOrder, [
		{ provider: 'spikonado', enabled: true },
		{ provider: 'openrouter', enabled: true }
	]);
	client.registerAction(api.providerCredentials.getMyConfiguration, {
		openai: false,
		claude: false,
		anthropic: false,
		vercel: false,
		openrouter: true,
		opencode: false,
		opencodeGo: false,
		morph: false,
		google: false,
		xai: false,
		vertex: false,
		azure: false
	});
	const removeApiKey = vi.fn(async () => null);
	client.handleAction(api.providerCredentials.removeApiKey, removeApiKey);
	await renderApp(client, createRuntime(createLocalApi()));
	fireEvent.click((await screen.findAllByRole('button', { name: 'Settings' }))[0]!);
	fireEvent.click(screen.getByRole('button', { name: 'Providers' }));
	fireEvent.click(await screen.findByRole('button', { name: 'Manage OpenRouter' }));
	fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
	fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
	await flushPendingWork();
	expect(removeApiKey).toHaveBeenCalledWith({ provider: 'openrouter' });
});

it('checks Claude Code again when Providers opens', async () => {
	const client = createConvexFixtures();

	const fetchClaudeCodeStatus = vi
		.fn<() => Promise<ClaudeCodeStatus>>()
		.mockResolvedValueOnce(claudeCodeStatus('notInstalled'))
		.mockResolvedValue(claudeCodeStatus('installed'));

	await renderApp(client, createRuntime(createLocalApi({ fetchClaudeCodeStatus })));
	fireEvent.click((await screen.findAllByRole('button', { name: 'Settings' }))[0]!);
	fireEvent.click(screen.getByRole('button', { name: 'Providers' }));
	fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }));
	fireEvent.click(screen.getByRole('button', { name: /Claude Subscription/ }));
	expect(await screen.findByRole('button', { name: 'Sign in with Claude' })).toBeTruthy();
});

function conversationNotices() {
	return screen.getByRole('region', { name: 'Conversation notices' });
}
