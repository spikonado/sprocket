import type { Id } from '@convex/_generated/dataModel';
import type { SchematicNets } from '$lib/kicad-viewer/scene';
import type { IntegrationPackage } from '../../../../../integrations/catalog';
import type { Infer } from 'convex/values';
import {
	vRunStatus,
	type LinkedPullRequest,
	type WorkspaceInstruction
} from '@convex/lib/validators';

export type LocalAttachmentAvailability = 'available' | 'unavailable';

export type { WorkspaceInstruction };

export type RunStatus = Infer<typeof vRunStatus>;

export type Project = {
	repositoryKey: string;
	displayName: string;
	workspacePath: string;
	localAttachmentAvailability?: LocalAttachmentAvailability;
	localAttachmentError?: string;
};

export type ThreadSummary = {
	threadId: Id<'threadRecords'>;
	repositoryKey: string;
	title: string;
	selectedModel: string;
	reasoningEffort: string;
	serviceTier: string;
	lastMessageAt: number;
	threadStatus: 'active' | 'archived';
	status: RunStatus;
};

export type MessageAttachment = {
	/** Missing once the file is deleted. */
	fileId?: Id<'files'>;
	name: string;
	mediaType: string;
	size: number;
};

export type AgentRunRequest = {
	userId: string;
	submissionId: string;
	threadId?: Id<'threadRecords'>;
	repositoryKey?: string;
	prompt: string;
	fileIds: Id<'files'>[];
	selectedModel: string;
	reasoningEffort: string;
	serviceTier: string;
	workspacePath: string;
	continuationOfRunId?: Id<'runs'>;
	client?: 'desktop' | 'web' | 'cli';
	posthogSessionId?: string;
};

export type AgentRunStart = {
	runId: Id<'runs'>;
	threadId: Id<'threadRecords'>;
};

export type LocalUserRequest = {
	userId: string;
};

export type TranscriptUploadRequest = {
	userId: string;
	name: string;
	file: File;
	threadId?: Id<'threadRecords'>;
};

export type TranscriptUploadResult = Required<MessageAttachment> | { error: string };

export type TranscriptDiscardRequest = {
	userId: string;
	fileId: Id<'files'>;
	threadId?: Id<'threadRecords'>;
};

export type TranscriptScopeRequest = {
	userId: string;
	threadId: Id<'threadRecords'>;
};

export type McpToolDisplay = {
	server?: string;
	tool?: string;
	arguments?: string;
	result?: string;
};

export type PollTargetKind = 'command' | 'subagent' | 'pullRequest' | 'question' | 'checkout';

export type PollTargetDisplay = {
	kind: PollTargetKind;
	summary: string;
	state: 'waiting' | 'changed' | 'unchanged' | 'failed';
	outcome?: string;
	detail?: string;
	command?: string;
	url?: string;
};

export type TranscriptRow = { id: string; runId: string } & (
	| { kind: 'prompt'; text: string; attachments: MessageAttachment[] }
	| { kind: 'text'; text: string; running: boolean }
	| { kind: 'work'; toolCounts: Record<string, number>; running: boolean }
	| { kind: 'reasoning'; label: string; running: boolean; text?: string }
	| {
			kind: 'tool';
			name: string;
			label?: string;
			title?: string;
			summary: string;
			commands?: { start: number; text: string }[];
			hasMore: boolean;
			status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
			error?: string;
			action?:
				| { kind: 'openFile'; name: string; path: string; fallbackPath?: string }
				| { kind: 'openUrl'; url: string }
				| { kind: 'saveCard' };
			mcp?: McpToolDisplay;
			targets?: PollTargetDisplay[];
	  }
);

export type TranscriptSnapshot = {
	type: 'snapshot';
	rows: TranscriptRow[];
	nextBefore: number | null;
	stale: boolean;
};

export type TranscriptEvent =
	| TranscriptSnapshot
	| { type: 'downloading' }
	| {
			type: 'batch';
			updates: Array<
				| { type: 'row'; row: TranscriptRow }
				| { type: 'append'; rowId: string; offset: number; text: string }
			>;
	  };

export type TranscriptRowsRequest = TranscriptScopeRequest & {
	before: number;
};

export type TranscriptRowRequest = TranscriptScopeRequest & { rowId: string };

export type TranscriptWorkRequest = TranscriptRowRequest & { before?: number };

export type FilesystemBrowseEntry = {
	name: string;
	fullPath: string;
};

export type FilesystemBrowseResult = {
	parentPath: string;
	missing: string;
	entries: FilesystemBrowseEntry[];
	volumeList: boolean;
};

export type LocalFolders = {
	homePath: string;
	repositories: FilesystemBrowseEntry[];
	folders: FilesystemBrowseEntry[];
};

export type SkillSummary = {
	name: string;
	description: string;
	disableModelInvocation: boolean;
};

export type WorkspaceSkillsResult = {
	skills: SkillSummary[];
	warnings: string[];
};

export type ArtifactsWatchRequest = {
	userId: string;
	repositoryKey: string;
};

export type LocalArtifact = {
	_id: string;
	userId: string;
	repositoryKey: string;
	title: string;
	revision: number;
	updatedAt: number;
	content: string;
	localPath?: string;
};

export type ArtifactSyncEvent = {
	artifactIds: string[];
};

export type ChatGptAccount = {
	connectionId: string;
	label: string;
	connected: boolean;
};

export type ChatGptStatus = {
	accounts: ChatGptAccount[];
	loginAvailable: boolean;
	error?: string;
};

export type ChatGptBrowserLoginStart = {
	state: string;
	authorizeUrl: string;
};

export type ToolInstall =
	| { state: 'notInstalled' }
	| { state: 'installing' }
	| { state: 'installed' }
	| { state: 'failed'; error: string };

export type SignInStatus =
	| { state: 'idle' }
	| { state: 'starting' }
	| { state: 'waiting'; url: string; code: string | null }
	| { state: 'failed'; error: string };

export type GitHubHostStatus = {
	host: string;
	enabled: boolean;
	source: 'environment' | 'gitHubCli' | null;
	login: string | null;
	problem: string | null;
};

export type GitHubStatus = {
	install: ToolInstall;
	cliVersion: string | null;
	hosts: GitHubHostStatus[];
};

export type RepositoryVisibility = 'public' | 'private';

export type GitHubSettingsUpdate = {
	host: { host: string; enabled: boolean };
};

export type IntegrationPreference = { id: string; enabled: boolean };

export type SignInPrompt =
	| { kind: 'link'; url: string; code: string | null; acceptsCode: boolean }
	| { kind: 'qr'; qr: string }
	| { kind: 'slashCommand'; command: string }
	| { kind: 'finishing' };

export type IntegrationSetupState =
	| { state: 'notInstalled' }
	| { state: 'installing' }
	| { state: 'signingIn'; prompt: SignInPrompt | null }
	| { state: 'installed' }
	| { state: 'failed'; error: string };

export type IntegrationBundleStatus = Pick<IntegrationPackage, 'id' | 'name' | 'description'> &
	IntegrationSetupState & {
		updateAvailable: boolean;
		version: string | null;
	};

export type ProviderCliUpdate = {
	id: string;
	name: string;
	installing: boolean;
	updateAvailable: boolean;
	error: string | null;
};

export type ToolPolicy = 'enabled' | 'ask' | 'disabled';

/** Env and header values are write-only, so connectors list their names only. */
export type McpConnector = {
	id: string;
	name: string;
	transport:
		| { type: 'stdio'; command: string; args: string[]; env: string[] }
		| { type: 'http'; url: string; headers: string[] };
};

/** `id` is bare; the store it lands in adds the prefix. */
export type NewMcpConnector = {
	id: string;
	name: string;
	transport:
		| { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
		| { type: 'http'; url: string; headers: Record<string, string> };
};

export type McpTool = {
	name: string;
	title?: string | null;
	description?: string | null;
	readOnly: boolean;
	destructive: boolean;
	policy: ToolPolicy;
};

export type ChatGptBrowserLoginResult = {
	status: 'pending' | 'complete' | 'error';
	error?: string;
};

export type ClaudeCodeStatus = {
	state: 'notInstalled' | 'installing' | 'outdated' | 'installed';
	version: string | null;
	minimumVersion: string;
	installCommand: string;
	error: string | null;
};

export type ClaudeCodeLoginStart = {
	loginId: string;
	url: string;
};

export type MuseStatus = {
	state: 'notInstalled' | 'installing' | 'outdated' | 'signedOut' | 'planRequired' | 'ready';
	version: string | null;
	minimumVersion: string;
	installCommand: string;
	account: string | null;
	error: string | null;
};

export type MuseLoginStart = {
	loginId: string;
	verificationUrl: string;
	userCode: string;
};

export type GrokLoginStart = {
	loginId: string;
	verificationUrl: string;
	userCode: string;
};

export type GrokStatus = {
	connected: boolean;
	account: string | null;
	loginAvailable: boolean;
	error?: string;
	login?: GrokLoginStart;
};

export type WorkspaceSearchEntry = {
	path: string;
	kind: 'file' | 'directory';
};

export type WorkspaceSearchResult = {
	entries: WorkspaceSearchEntry[];
	scanning: boolean;
};

export type WorkspaceGitStatus =
	'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'ignored';

export type WorkspaceFilesResult = {
	directories: string[];
	files: string[];
	gitStatus: { path: string; status: WorkspaceGitStatus }[];
	scanning: boolean;
	truncated: boolean;
};

export type WorkspaceFileContent = {
	content: string | null;
	version: string;
	size: number;
	unsupported: 'binary' | 'tooLarge' | null;
};

export type DiskEvent<T> = ({ kind: 'snapshot' } & T) | { kind: 'error'; message: string };

export type WatchHandlers<T> = { onEvent: (event: T) => void; signal: AbortSignal };

export type SubscriptionHandlers<T> = WatchHandlers<T> & { onError: (error: Error) => void };

export type WorkspaceFileWriteResult = { status: 'saved' | 'conflict'; version: string };

export type WorkspaceFileTarget = { workspacePath: string; path: string };

export type RunningCommand = {
	sessionId: string;
	command: string;
	title?: string;
	workdir: string;
	startedAt: number;
};

export type BrowserStatus = {
	state: 'installing' | 'ready' | 'error';
	error: string | null;
};

export type BrowserSessionStatus = {
	active: boolean;
};

/** A root thread that retention deleted from the cloud while its copy stayed on this machine. */
export type LocalThreadCopy = {
	threadId: Id<'threadRecords'>;
	title: string | null;
	repositoryKey: string;
	lastMessageAt: number;
};

export type LocalApi = {
	ensureBrowser: (signal?: AbortSignal) => Promise<BrowserStatus>;
	browserDashboardUrl: string;
	watchBrowserStatus: (handlers: WatchHandlers<BrowserStatus>) => Promise<void>;
	watchBrowserSession: (
		request: TranscriptScopeRequest,
		handlers: SubscriptionHandlers<BrowserSessionStatus>
	) => Promise<void>;
	watchRunningCommands: (
		request: TranscriptScopeRequest,
		handlers: SubscriptionHandlers<RunningCommand[]>
	) => Promise<void>;
	terminateCommand: (
		request: TranscriptScopeRequest & { sessionId: string }
	) => Promise<{ terminated: boolean }>;
	browseFilesystem: (input: { path: string }) => Promise<FilesystemBrowseResult>;
	listLocalFolders: () => Promise<LocalFolders>;
	listWorkspaceSkills: (input: { workspacePath: string }) => Promise<WorkspaceSkillsResult>;
	searchWorkspace: (
		input: { workspacePath: string; query: string },
		signal?: AbortSignal
	) => Promise<WorkspaceSearchResult>;
	watchWorkspaceFiles: (
		input: { workspacePath: string },
		handlers: WatchHandlers<DiskEvent<WorkspaceFilesResult>>
	) => Promise<void>;
	workspaceEntryKind: (
		input: WorkspaceFileTarget,
		signal?: AbortSignal
	) => Promise<'file' | 'directory'>;
	watchWorkspaceFile: (
		input: WorkspaceFileTarget,
		handlers: WatchHandlers<DiskEvent<WorkspaceFileContent>>
	) => Promise<void>;
	kicadScene: (
		input: WorkspaceFileTarget,
		signal?: AbortSignal
	) => Promise<{ scene: ReadableStream<Uint8Array<ArrayBuffer>>; version: string }>;
	/** A `.kicad_sch` or a `.kicad_pro`'s schematic, with every sheet it reaches. */
	kicadSchematic: (
		input: WorkspaceFileTarget,
		signal?: AbortSignal
	) => Promise<{ scene: ReadableStream<Uint8Array<ArrayBuffer>>; version: string }>;
	/**
	 * The schematic's nets from KiCad's netlist, which takes seconds on large schematics. `version`
	 * is the scene version they name.
	 */
	kicadSchematicNets: (
		input: WorkspaceFileTarget,
		signal?: AbortSignal
	) => Promise<{ nets: SchematicNets; version: string }>;
	/** Sends the combined version of the schematic's sources whenever any of them changes. */
	watchKicadSchematic: (
		input: WorkspaceFileTarget,
		handlers: WatchHandlers<DiskEvent<{ version: string }>>
	) => Promise<void>;
	/** KiCad's GLB of the board's component models, or `null` when no footprint has a model. */
	kicadModels: (
		input: WorkspaceFileTarget,
		signal?: AbortSignal
	) => Promise<ReadableStream<Uint8Array<ArrayBuffer>> | null>;
	writeWorkspaceFile: (
		input: WorkspaceFileTarget & { content: string; expectedVersion: string | null }
	) => Promise<WorkspaceFileWriteResult>;
	createWorkspaceFile: (input: WorkspaceFileTarget & { directory: boolean }) => Promise<void>;
	renameWorkspaceFile: (input: {
		workspacePath: string;
		from: string;
		to: string;
	}) => Promise<void>;
	deleteWorkspaceFile: (input: WorkspaceFileTarget) => Promise<void>;
	resolveWorkspacePath: (input: {
		workspacePath: string;
		createIfMissing?: boolean;
	}) => Promise<WorkspacePathResolution>;
	listProjectAttachments: () => Promise<ProjectAttachment[]>;
	attachProject: (attachment: ProjectAttachmentRequest) => Promise<ProjectAttachment>;
	removeProject: (input: { workspacePath: string }) => Promise<void>;
	runAgent: (request: AgentRunRequest) => Promise<AgentRunStart>;
	fetchTranscriptRows: (
		request: TranscriptRowsRequest,
		signal?: AbortSignal
	) => Promise<TranscriptSnapshot>;
	fetchTranscriptRow: (
		request: TranscriptRowRequest,
		signal?: AbortSignal
	) => Promise<{ row: TranscriptRow }>;
	watchTranscript: (
		request: TranscriptScopeRequest & { before?: number },
		handlers: WatchHandlers<TranscriptEvent>
	) => Promise<void>;
	watchTranscriptWork: (
		request: TranscriptWorkRequest,
		handlers: WatchHandlers<TranscriptEvent>
	) => Promise<void>;
	watchTranscriptItem: (
		request: TranscriptRowRequest,
		handlers: WatchHandlers<TranscriptEvent>
	) => Promise<void>;
	transcriptAttachmentUrl: (request: TranscriptScopeRequest & { fileId: Id<'files'> }) => string;
	uploadTranscriptAttachment: (request: TranscriptUploadRequest) => Promise<TranscriptUploadResult>;
	discardTranscriptAttachment: (request: TranscriptDiscardRequest) => Promise<boolean>;
	openArtifact: (
		request: ArtifactsWatchRequest & { artifactId: string },
		signal?: AbortSignal
	) => Promise<LocalArtifact | null>;
	deleteArtifact: (request: ArtifactsWatchRequest & { artifactId: string }) => Promise<void>;
	watchArtifactSync: (
		request: ArtifactsWatchRequest,
		handlers: SubscriptionHandlers<ArtifactSyncEvent>
	) => Promise<void>;
	requestRunCancellation: (request: LocalUserRequest & { runId: Id<'runs'> }) => Promise<void>;
	regenerateThreadTitle: (
		request: LocalUserRequest & { threadId: Id<'threadRecords'> }
	) => Promise<void>;
	listLocalThreadCopies: (request: LocalUserRequest) => Promise<LocalThreadCopy[]>;
	deleteLocalThreadCopy: (
		request: LocalUserRequest & { threadId: Id<'threadRecords'> }
	) => Promise<void>;
	fetchPullRequestStates: (
		request: LocalUserRequest & {
			pullRequests: Pick<LinkedPullRequest, 'repository' | 'number'>[];
		}
	) => Promise<LinkedPullRequest[]>;
	startAccountSession: (request: LocalUserRequest) => Promise<void>;
	endAccountSession: (request: LocalUserRequest) => Promise<void>;
	fetchChatGptStatus: (request: LocalUserRequest) => Promise<ChatGptStatus>;
	startChatGptBrowserLogin: (
		request: LocalUserRequest & { connectionId?: string }
	) => Promise<ChatGptBrowserLoginStart>;
	fetchChatGptBrowserLoginResult: (
		request: LocalUserRequest & { state: string }
	) => Promise<ChatGptBrowserLoginResult>;
	finishChatGptBrowserLogin: (request: LocalUserRequest & { callbackUrl: string }) => Promise<void>;
	cancelChatGptBrowserLogin: (request: LocalUserRequest & { state: string }) => Promise<void>;
	reorderChatGptAccounts: (
		request: LocalUserRequest & { connectionIds: string[] }
	) => Promise<void>;
	disconnectChatGptAccount: (
		request: LocalUserRequest & { connectionId: string }
	) => Promise<string | null>;
	fetchGitHubStatus: (userId: string) => Promise<GitHubStatus>;
	updateGitHubSettings: (userId: string, update: GitHubSettingsUpdate) => Promise<GitHubStatus>;
	cloneRepository: (input: {
		userId: string;
		source: string;
		parentPath: string;
	}) => Promise<WorkspacePathResolution>;
	createGitHubRepository: (input: {
		userId: string;
		name: string;
		visibility: RepositoryVisibility;
		parentPath: string;
	}) => Promise<WorkspacePathResolution>;
	signOutGitHub: (userId: string, host: string) => Promise<GitHubStatus>;
	fetchConnectorSignIn: (userId: string, host: string) => Promise<SignInStatus>;
	startConnectorSignIn: (userId: string, host: string) => Promise<SignInStatus>;
	cancelConnectorSignIn: (userId: string, host: string) => Promise<SignInStatus>;
	fetchIntegrationBundles: (userId: string) => Promise<IntegrationBundleStatus[]>;
	fetchIntegrationBundle: (userId: string, id: string) => Promise<IntegrationBundleStatus>;
	installIntegration: (userId: string, id: string) => Promise<IntegrationBundleStatus>;
	/** Updates the software without signing in, as the update bar does. */
	updateIntegration: (userId: string, id: string) => Promise<IntegrationBundleStatus>;
	submitIntegrationCode: (
		userId: string,
		id: string,
		code: string
	) => Promise<IntegrationBundleStatus>;
	cancelIntegrationSignIn: (userId: string, id: string) => Promise<IntegrationBundleStatus>;
	uninstallIntegration: (userId: string, id: string) => Promise<IntegrationBundleStatus>;
	fetchMcpConnectors: (userId: string) => Promise<McpConnector[]>;
	addMcpConnector: (userId: string, connector: NewMcpConnector) => Promise<McpConnector>;
	removeMcpConnector: (userId: string, id: string) => Promise<void>;
	fetchMcpTools: (userId: string, id: string) => Promise<McpTool[]>;
	setMcpToolPolicy: (userId: string, id: string, tool: string, policy: ToolPolicy) => Promise<void>;
	fetchClaudeCodeStatus: (userId: string) => Promise<ClaudeCodeStatus>;
	installClaudeCode: (userId: string) => Promise<ClaudeCodeStatus>;
	startClaudeCodeLogin: (userId: string) => Promise<ClaudeCodeLoginStart>;
	finishClaudeCodeLogin: (userId: string, loginId: string, code: string) => Promise<string>;
	cancelClaudeCodeLogin: (userId: string, loginId: string) => Promise<void>;
	fetchMuseStatus: (userId: string) => Promise<MuseStatus>;
	installMuse: (userId: string) => Promise<MuseStatus>;
	startMuseLogin: (userId: string) => Promise<MuseLoginStart>;
	cancelMuseLogin: (userId: string, loginId: string) => Promise<void>;
	fetchProviderCliUpdates: (userId: string) => Promise<ProviderCliUpdate[]>;
	updateProviderCli: (userId: string, id: string) => Promise<ProviderCliUpdate>;
	fetchGrokStatus: (userId: string) => Promise<GrokStatus>;
	startGrokLogin: (userId: string) => Promise<GrokLoginStart>;
	cancelGrokLogin: (userId: string, loginId: string) => Promise<void>;
	disconnectGrok: (userId: string) => Promise<string | null>;
};

export type WorkspacePathResolution = {
	workspacePath: string;
	displayName: string;
	repositoryKey: string;
	attachmentKey: string;
};

export type ProjectAttachmentRequest = {
	workspacePath: string;
	replaceWorkspacePath?: string;
};

export type ProjectAttachment = {
	workspacePath: string;
	repositoryKey: string;
	attachmentKey: string;
	displayName: string;
	availability: LocalAttachmentAvailability;
	lastValidatedAt: number;
	lastUsedAt: number;
	lastMessageSentAt?: number;
	unavailableReason?: string;
};
