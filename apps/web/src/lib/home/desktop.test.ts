import { describe, expect, it, vi } from 'vitest';
import {
	buildDesktopProjectAttachmentsByPath,
	compareProjectRecency,
	findCanonicalProjectAttachment,
	launchAgentRun,
	resolveSubmissionId,
	upsertDesktopProjectAttachment
} from '$lib/home/desktop';
import type { LocalApi, ProjectAttachment } from '$lib/types/sprocket';
import { fixtureId } from '$lib/convex-test-client';

const fileId = fixtureId<'files'>;

const threadRecordId = fixtureId<'threadRecords'>;

const runId = fixtureId<'runs'>;

function unusedDesktopCall(): Promise<never> {
	return Promise.reject(new Error('unused desktop API method'));
}

const recoveredSubmission = {
	prompt: 'Inspect the robot',
	fileIds: [fileId('file-1')],
	reasoningEffort: 'medium' as const,
	serviceTier: 'standard',
	selectedModel: 'gpt-5.6-sol' as const,
	submissionId: 'recovered-id',
	continuationOfRunId: runId('parent-run')
};

function createLocalApi(runAgent: LocalApi['runAgent']): LocalApi {
	return {
		ensureBrowser: unusedDesktopCall,
		browserDashboardUrl: 'https://sprocket.test/api/browser/dashboard/',
		watchBrowserStatus: unusedDesktopCall,
		watchBrowserSession: vi.fn(() => new Promise<void>(() => {})),
		watchRunningCommands: vi.fn(() => new Promise<void>(() => {})),
		terminateCommand: vi.fn(async () => ({ terminated: true })),
		browseFilesystem: unusedDesktopCall,
		listLocalFolders: unusedDesktopCall,
		listWorkspaceSkills: unusedDesktopCall,
		searchWorkspace: unusedDesktopCall,
		watchWorkspaceFiles: unusedDesktopCall,
		workspaceEntryKind: unusedDesktopCall,
		watchWorkspaceFile: unusedDesktopCall,
		kicadModels: unusedDesktopCall,
		kicadScene: unusedDesktopCall,
		kicadSchematic: unusedDesktopCall,
		kicadSchematicNets: unusedDesktopCall,
		watchKicadSchematic: unusedDesktopCall,
		writeWorkspaceFile: unusedDesktopCall,
		createWorkspaceFile: unusedDesktopCall,
		renameWorkspaceFile: unusedDesktopCall,
		deleteWorkspaceFile: unusedDesktopCall,
		resolveWorkspacePath: unusedDesktopCall,
		listProjectAttachments: unusedDesktopCall,
		attachProject: unusedDesktopCall,
		removeProject: unusedDesktopCall,
		runAgent,
		fetchTranscriptRows: unusedDesktopCall,
		fetchTranscriptRow: unusedDesktopCall,
		watchTranscript: unusedDesktopCall,
		watchTranscriptWork: unusedDesktopCall,
		watchTranscriptItem: unusedDesktopCall,
		transcriptAttachmentUrl: () => '',
		uploadTranscriptAttachment: unusedDesktopCall,
		discardTranscriptAttachment: unusedDesktopCall,
		openArtifact: unusedDesktopCall,
		deleteArtifact: unusedDesktopCall,
		watchArtifactSync: unusedDesktopCall,
		requestRunCancellation: unusedDesktopCall,
		regenerateThreadTitle: unusedDesktopCall,
		listLocalThreadCopies: unusedDesktopCall,
		deleteLocalThreadCopy: unusedDesktopCall,
		fetchPullRequestStates: unusedDesktopCall,
		startAccountSession: unusedDesktopCall,
		endAccountSession: unusedDesktopCall,
		fetchChatGptStatus: unusedDesktopCall,
		startChatGptBrowserLogin: unusedDesktopCall,
		fetchChatGptBrowserLoginResult: unusedDesktopCall,
		finishChatGptBrowserLogin: unusedDesktopCall,
		cancelChatGptBrowserLogin: unusedDesktopCall,
		reorderChatGptAccounts: unusedDesktopCall,
		disconnectChatGptAccount: unusedDesktopCall,
		fetchGitHubStatus: unusedDesktopCall,
		updateGitHubSettings: unusedDesktopCall,
		cloneRepository: unusedDesktopCall,
		createGitHubRepository: unusedDesktopCall,
		signOutGitHub: unusedDesktopCall,
		fetchConnectorSignIn: unusedDesktopCall,
		startConnectorSignIn: unusedDesktopCall,
		cancelConnectorSignIn: unusedDesktopCall,
		fetchIntegrationBundles: unusedDesktopCall,
		fetchIntegrationBundle: unusedDesktopCall,
		installIntegration: unusedDesktopCall,
		updateIntegration: unusedDesktopCall,
		submitIntegrationCode: unusedDesktopCall,
		cancelIntegrationSignIn: unusedDesktopCall,
		uninstallIntegration: unusedDesktopCall,
		fetchMcpConnectors: unusedDesktopCall,
		addMcpConnector: unusedDesktopCall,
		removeMcpConnector: unusedDesktopCall,
		fetchMcpTools: unusedDesktopCall,
		setMcpToolPolicy: unusedDesktopCall,
		fetchClaudeCodeStatus: unusedDesktopCall,
		installClaudeCode: unusedDesktopCall,
		startClaudeCodeLogin: unusedDesktopCall,
		finishClaudeCodeLogin: unusedDesktopCall,
		cancelClaudeCodeLogin: unusedDesktopCall,
		fetchMuseStatus: unusedDesktopCall,
		installMuse: unusedDesktopCall,
		startMuseLogin: unusedDesktopCall,
		cancelMuseLogin: unusedDesktopCall,
		fetchProviderCliUpdates: unusedDesktopCall,
		updateProviderCli: unusedDesktopCall,
		fetchGrokStatus: unusedDesktopCall,
		startGrokLogin: unusedDesktopCall,
		cancelGrokLogin: unusedDesktopCall,
		disconnectGrok: unusedDesktopCall
	};
}

function projectAttachment(
	workspacePath: string,
	repositoryKey: string,
	lastUsedAt: number,
	availability: ProjectAttachment['availability'] = 'available',
	attachmentKey: string = `remote:${repositoryKey}`
): ProjectAttachment {
	return {
		workspacePath,
		repositoryKey,
		attachmentKey,
		displayName: repositoryKey,
		availability,
		lastValidatedAt: lastUsedAt,
		lastUsedAt
	};
}

function launchArgs(
	overrides: Partial<Parameters<typeof launchAgentRun>[0]> &
		Pick<Parameters<typeof launchAgentRun>[0], 'localApi'>
): Parameters<typeof launchAgentRun>[0] {
	return {
		userId: 'user-1',
		onError: vi.fn(),
		onStarted: vi.fn(),
		threadId: threadRecordId('thread-1'),
		prompt: 'Inspect src/lib.rs',
		fileIds: [fileId('file-1')],
		selectedModel: 'gpt-5.6-sol',
		reasoningEffort: 'medium',
		serviceTier: 'standard',
		submissionId: 'submission-1',
		workspacePath: '/workspaces/workspace-1',
		...overrides
	};
}

it('orders projects by sent messages before attachment recency with stable path ties', () => {
	const alpha = projectAttachment('/alpha', 'alpha', 400);
	const beta = { ...projectAttachment('/beta', 'beta', 100), lastMessageSentAt: 20 };
	const gamma = { ...projectAttachment('/gamma', 'gamma', 200), lastMessageSentAt: 10 };
	const delta = projectAttachment('/delta', 'delta', 400);
	const legacy = projectAttachment('/legacy', 'legacy', 500);

	expect([gamma, delta, beta, legacy, alpha].sort(compareProjectRecency)).toEqual([
		beta,
		gamma,
		legacy,
		alpha,
		delta
	]);
});

function resolveRecoveredSubmission(
	overrides: Partial<Parameters<typeof resolveSubmissionId>[0]> = {}
) {
	return resolveSubmissionId({
		latestRun: null,
		newSubmissionId: 'new-id',
		prompt: recoveredSubmission.prompt,
		fileIds: recoveredSubmission.fileIds,
		reasoningEffort: recoveredSubmission.reasoningEffort,
		serviceTier: recoveredSubmission.serviceTier,
		continuationOfRunId: recoveredSubmission.continuationOfRunId,
		recoveredSubmission,
		selectedModel: recoveredSubmission.selectedModel,
		...overrides
	});
}

describe('launchAgentRun', () => {
	it('acknowledges a durably created desktop run', async () => {
		const runAgent = vi.fn().mockResolvedValue({ runId: 'run-1', threadId: 'thread-1' });
		const localApi = createLocalApi(runAgent);
		const onStarted = vi.fn();

		await launchAgentRun(launchArgs({ localApi, onStarted }));

		expect(runAgent).toHaveBeenCalledWith({
			userId: 'user-1',
			threadId: 'thread-1',
			prompt: 'Inspect src/lib.rs',
			fileIds: ['file-1'],
			selectedModel: 'gpt-5.6-sol',
			submissionId: 'submission-1',
			reasoningEffort: 'medium',
			serviceTier: 'standard',
			workspacePath: '/workspaces/workspace-1',
			client: 'web'
		});
		expect(onStarted).toHaveBeenCalledWith('run-1', 'thread-1');
	});

	it('forwards continuationOfRunId without a duplicated prompt', async () => {
		const runAgent = vi.fn().mockResolvedValue({ runId: 'run-2', threadId: 'thread-1' });
		const localApi = createLocalApi(runAgent);

		await launchAgentRun(
			launchArgs({
				localApi,
				prompt: '',
				fileIds: [],
				continuationOfRunId: runId('run-1')
			})
		);

		expect(runAgent).toHaveBeenCalledWith({
			userId: 'user-1',
			threadId: 'thread-1',
			prompt: '',
			fileIds: [],
			selectedModel: 'gpt-5.6-sol',
			submissionId: 'submission-1',
			reasoningEffort: 'medium',
			serviceTier: 'standard',
			workspacePath: '/workspaces/workspace-1',
			continuationOfRunId: 'run-1',
			client: 'web'
		});
	});

	it('reports asynchronous launch failures through onError', async () => {
		const launchError = new Error('desktop launch failed');
		const onError = vi.fn();
		const localApi = createLocalApi(vi.fn().mockRejectedValue(launchError));

		await launchAgentRun(launchArgs({ localApi, onError }));

		expect(onError).toHaveBeenCalledWith(launchError);
	});
});

describe('resolveSubmissionId', () => {
	it('reuses an uncertain submission only when its restored prompt is unchanged', () => {
		expect(resolveRecoveredSubmission()).toBe('recovered-id');
		expect(resolveRecoveredSubmission({ prompt: 'Inspect and fix the robot' })).toBe('new-id');
		expect(resolveRecoveredSubmission({ reasoningEffort: 'high' })).toBe('new-id');
		expect(resolveRecoveredSubmission({ serviceTier: 'fast' })).toBe('new-id');
		expect(resolveRecoveredSubmission({ continuationOfRunId: undefined })).toBe('new-id');
	});

	it('reuses a submission only when its attachments are unchanged', () => {
		expect(resolveRecoveredSubmission({ fileIds: [] })).toBe('new-id');
		expect(resolveRecoveredSubmission({ fileIds: [fileId('file-2')] })).toBe('new-id');
		expect(
			resolveRecoveredSubmission({
				fileIds: [fileId('file-1'), fileId('file-2')]
			})
		).toBe('new-id');
	});

	it('reuses only for the expected parent or the same unfinished run', () => {
		expect(
			resolveRecoveredSubmission({
				latestRun: { status: 'failed', submissionId: 'recovered-id' }
			})
		).toBe('new-id');
		expect(
			resolveRecoveredSubmission({
				latestRun: {
					runId: recoveredSubmission.continuationOfRunId,
					status: 'completed',
					submissionId: 'parent-id'
				}
			})
		).toBe('recovered-id');
		expect(
			resolveRecoveredSubmission({
				latestRun: { status: 'queued', submissionId: 'recovered-id' }
			})
		).toBe('recovered-id');
		expect(
			resolveRecoveredSubmission({
				latestRun: { status: 'queued', submissionId: 'newer-id' }
			})
		).toBe('new-id');
	});
});

describe('local project attachments', () => {
	it('indexes one preferred directory per repository', () => {
		const indexed = buildDesktopProjectAttachmentsByPath([
			projectAttachment('/worktrees/main', 'github.com/acme/robot', 1),
			projectAttachment('/worktrees/feature', 'github.com/acme/robot', 2),
			projectAttachment('/worktrees/removed', 'github.com/acme/other', 1, 'unavailable'),
			projectAttachment('/worktrees/other', 'github.com/acme/other', 2)
		]);

		expect(Object.keys(indexed)).toEqual(['/worktrees/main', '/worktrees/other']);
	});

	it('selects the same directory when duplicate input order changes', () => {
		const older = projectAttachment('/worktrees/older', 'github.com/acme/robot', 1);
		const lexicalTie = projectAttachment('/worktrees/a-first', 'github.com/acme/robot', 1);
		const newer = projectAttachment('/worktrees/newer', 'github.com/acme/robot', 1);

		for (const attachments of [
			[older, lexicalTie, newer],
			[newer, older, lexicalTie]
		]) {
			expect(Object.keys(buildDesktopProjectAttachmentsByPath(attachments))).toEqual([
				'/worktrees/a-first'
			]);
		}
	});

	it('keeps unrelated local directories with the same display repository key', () => {
		const indexed = buildDesktopProjectAttachmentsByPath([
			projectAttachment('/clients/acme', 'acme', 1, 'available', 'directory:/clients/acme'),
			projectAttachment('/archive/acme', 'acme', 2, 'available', 'directory:/archive/acme')
		]);

		expect(Object.keys(indexed)).toEqual(['/clients/acme', '/archive/acme']);
	});

	it('finds the surviving attachment after a changed repository is deduplicated', () => {
		const canonical = projectAttachment('/worktrees/existing', 'github.com/acme/replacement', 1);
		const attachments = { '/worktrees/existing': canonical };

		expect(
			findCanonicalProjectAttachment(attachments, {
				workspacePath: '/worktrees/changed',
				repositoryKey: 'github.com/acme/replacement',
				attachmentKey: canonical.attachmentKey
			})
		).toBe(canonical);
		expect(
			findCanonicalProjectAttachment(attachments, {
				workspacePath: '/worktrees/changed',
				repositoryKey: 'github.com/acme/original',
				attachmentKey: 'remote:github.com/acme/original'
			})
		).toBeUndefined();
	});

	it('replaces the displayed directory when the same repository is attached again', () => {
		const current = {
			'/worktrees/main': projectAttachment('/worktrees/main', 'github.com/acme/robot', 2),
			'/projects/other': projectAttachment('/projects/other', 'github.com/acme/other', 1)
		};

		const feature = projectAttachment('/worktrees/feature', 'github.com/acme/robot', 3);

		expect(upsertDesktopProjectAttachment(current, feature)).toEqual({
			'/projects/other': current['/projects/other'],
			'/worktrees/feature': feature
		});
	});

	it('matches canonical directory identity rather than another drive with the same repository key', () => {
		const otherDrive = projectAttachment('E:\\', 'workspace', 1, 'available', 'directory:E:\\');
		const attachments = { 'E:\\': otherDrive };
		expect(
			findCanonicalProjectAttachment(attachments, {
				workspacePath: 'D:\\',
				repositoryKey: 'workspace',
				attachmentKey: 'directory:D:\\'
			})
		).toBeUndefined();
		expect(
			findCanonicalProjectAttachment(attachments, {
				workspacePath: 'E:\\',
				repositoryKey: 'workspace',
				attachmentKey: 'directory:E:\\'
			})
		).toBe(otherDrive);
	});
});
