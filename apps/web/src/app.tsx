import {
	useCallback,
	type ComponentProps,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState
} from 'react';
import { Settings } from 'lucide-react';
import {
	useAction,
	useConvex,
	useConvexAuth,
	useMutation,
	useQuery_experimental as useConvexQueryResult
} from 'convex/react';
import type { FunctionArgs, FunctionReference } from 'convex/server';
import type { Doc, Id } from '@convex/_generated/dataModel';
import { api } from '@convex/_generated/api';
import { convexId } from '$lib/convex-id';
import { analyticsClient } from '$lib/analytics';
import {
	advanceConvexAuthRetryPending,
	authState,
	cancelDesktopSignIn,
	clearDesktopSignInOpenError,
	convexAuthRetryPending,
	convexAuthUserId,
	reconcileNativeAuthentication,
	retryConvexAuthentication,
	retrySessionRefresh,
	signIn,
	signOut as authSignOut,
	signUp
} from '$lib/auth';
import { useStore } from '$lib/store';
import { useLatest } from '$lib/use-latest';
import AuthGate from '$lib/components/home/auth-gate';
import BrowserSignInOverlay from '$lib/components/home/browser-signin-overlay';
import CalmCentered from '$lib/components/home/calm-centered';
import PromptComposer from '$lib/components/home/prompt-composer';
import ConversationNotices from '$lib/components/home/conversation-notices';
import SpikonadoUnavailableNotice, {
	useSprocketUsage
} from '$lib/components/home/spikonado-unavailable-notice';
import PurchaseApprovals from '$lib/components/home/purchase-approvals';
import CreateThreadHeading from '$lib/components/home/create-thread-heading';
import '$lib/components/home/create-thread.css';
import '$lib/components/home/inbox.css';
import InboxSidebar, { type SidebarChildrenResolver } from '$lib/components/home/inbox-sidebar';
import InboxLoadMore from '$lib/components/home/inbox-load-more';
import SettingsAccount from '$lib/components/home/settings-account';
import SettingsAiUsage from '$lib/components/home/settings-ai-usage';
import RunUsageFooter from '$lib/components/home/run-usage-footer';
import SettingsGeneral from '$lib/components/home/settings-general';
import SettingsPayments from '$lib/components/home/settings-payments';
import SettingsCredentials from '$lib/components/home/settings-credentials';
import {
	apiKeyProviders,
	providerConfigKey,
	type ApiKeyProvider
} from '$lib/components/home/api-key-card';
import SettingsProviders from '$lib/components/home/settings-providers';
import SettingsVersionControl from '$lib/components/home/settings-version-control';
import SettingsConnectors from '$lib/components/home/settings-connectors';
import SettingsSidebar, { type SettingsPage } from '$lib/components/home/settings-sidebar';
import ThreadTranscript from '$lib/components/home/thread-transcript';
import SidePanel from '$lib/components/home/side-panel';
import { useExistingThreadCwd } from '$lib/home/thread-cwd';
import ArtifactScreenFullscreen, {
	requestArtifactFullscreen
} from '$lib/components/home/artifact-screen-fullscreen';
import { useArtifactPanel } from '$lib/home/artifact-panel';
import { useArtifactContents, useArtifactList } from '$lib/home/artifact-queries';
import ProjectPicker, { type ProjectSelection } from '$lib/components/home/project-picker';
import {
	attachLocalProject as attachLocalProjectForPath,
	compareProjectRecency,
	findCanonicalProjectAttachment,
	launchAgentRun,
	lifecycleResumeKind,
	refreshDesktopProjectAttachments as refreshDesktopProjectAttachmentsFromDesktop,
	projectFromAttachment,
	resolveSubmissionId,
	upsertDesktopProjectAttachment,
	verifyProjectAttachment as verifyProjectAttachmentForExecution,
	type ProjectState
} from '$lib/home/desktop';
import { convexClientErrorMessage } from '$lib/convex-error';
import { useAsyncResource } from '$lib/async-resource';
import {
	MarkdownFileLinksContext,
	openMarkdownLink,
	type MarkdownFileLinks
} from '$lib/chat/markdown-file-links';
import { useComposerAttachments } from '$lib/home/composer-attachments';
import { launchErrorMessage } from '$lib/chat/provider-errors';
import {
	getComposerRecoveryKey,
	useSubmissionTracker,
	type ComposerRecovery
} from '$lib/home/submission-tracker';
import { completionProviderIds, type CompletionProvider } from '@convex/lib/validators';
import { enabledProviders } from '@convex/lib/providerOrder';
import {
	fetchGatewayModelCatalog,
	getCatalogModel,
	serviceTierLabel,
	type CatalogModelId,
	type ModelCatalog
} from '$lib/chat/model-catalog';
import { isLifecycleInProgress } from '@convex/lib/runCancellation';
import {
	beginPendingAgentLaunch,
	clearPendingAgentLaunch,
	dataForThread,
	findThreadById,
	findProjectByRepositoryKey,
	findProjectByWorkspacePath,
	isActiveThread,
	isAgentLaunchPending,
	isLatestRunReadyForThread,
	resolveInitialDraftSelection,
	resolvePendingAgentLaunch,
	resolvePendingCreatedThreadId,
	resolveProjectThreadSelection,
	threadRecordToSummary,
	type PendingAgentLaunch,
	type PendingAgentLaunches
} from '$lib/project/threads';
import {
	CLOSED_INBOX_SECTIONS,
	inboxSectionOpen,
	useRevealInboxThread,
	useThreadInbox
} from '$lib/project/inbox';
import {
	usePullRequestRefresher,
	useShownPullRequests,
	type PullRequestRefresher,
	type PullRequestStateSync
} from '$lib/project/pullRequestRefresh';
import {
	useExpandedThreads,
	useRevealPaginatedThread,
	useSelectedThreadAncestryReveal,
	useThreadChildren,
	type UseExpandedThreads
} from '$lib/project/useThreadTree';
import type { Settlement } from '@convex/lib/inboxState';
import { useTranscriptStore } from '$lib/home/transcript-store';
import { clearLaunchHash, readWorkspaceLaunchFromHash, resolveLocalApi } from '$lib/local/client';
import { isServerRejection } from '$lib/local/transport';
import { captureThreadStart } from '$lib/analytics';
import { applyTheme, resolveTheme, type SprocketTheme } from '$lib/theme';
import { useLocalCliStatus } from '$lib/home/local-cli-status';
import type { LocalApi, ThreadSummary, ProjectAttachment } from '$lib/types/sprocket';
import type { ComposerAttachment } from '$lib/chat/attachments';
import { cn } from '$lib/utils';

type ConvexQuery = FunctionReference<'query'>;

function usePageQuery<Query extends ConvexQuery>(query: Query, args: FunctionArgs<Query> | 'skip') {
	const result = useConvexQueryResult({ query, args });

	if (result.status === 'error') return { data: undefined, error: result.error };

	if (result.status === 'pending') return { data: undefined, error: null };

	return { data: result.data, error: null };
}

const localServerRequiredMessage = 'Connect to a running Sprocket server to use this project.';

const pendingUploadsMessage =
	'Wait for file uploads to finish, or remove failed files before sending.';

function mergeAttachments(current: ComposerAttachment[], added: ComposerAttachment[]) {
	const addedFileIds = new Set(added.flatMap((attachment) => attachment.fileId ?? []));

	return [
		...current.filter((attachment) => !attachment.fileId || !addedFileIds.has(attachment.fileId)),
		...added
	];
}

const submissionPreparationTimeoutMs = 30_000;

type SidebarProps = ComponentProps<typeof InboxSidebar>;

function InboxSidebarContainer(
	props: Omit<SidebarProps, 'expansion' | 'resolveChildren'> & {
		repositoryKeys: string[];
		pullRequestRefresher: PullRequestRefresher | null;
	}
) {
	const { pullRequestRefresher, ...sidebarProps } = props;
	const expansion = useExpandedThreads(props.signedInUserId);

	const openSections = props.sections.filter((section) =>
		inboxSectionOpen(props.openSections, section.state)
	);

	useShownPullRequests(
		pullRequestRefresher,
		openSections.flatMap((section) => section.rows)
	);

	const selectedPath = useSelectedThreadAncestryReveal({
		currentThreadId: props.currentThreadId,
		enabled: props.mutationsEnabled,
		expansion
	});

	const rootId = selectedPath[0] ?? null;

	const rootQuery = useConvexQueryResult({
		query: api.threads.getByThreadId,
		args: props.mutationsEnabled && rootId ? { threadId: rootId } : 'skip'
	});

	useRevealInboxThread(
		rootQuery.status === 'success' ? rootQuery.data : null,
		props.repositoryKeys,
		openSections
	);

	const resolveChildren: SidebarChildrenResolver = useCallback(
		({ threadId, renderRows }) => (
			<ExpandedThreadChildren
				expansion={expansion}
				threadId={threadId}
				renderRows={renderRows}
				selectedPath={selectedPath}
				pullRequestRefresher={pullRequestRefresher}
			/>
		),
		[expansion, selectedPath, pullRequestRefresher]
	);

	return <InboxSidebar {...sidebarProps} expansion={expansion} resolveChildren={resolveChildren} />;
}

function ExpandedThreadChildren({
	expansion,
	threadId,
	renderRows,
	selectedPath,
	pullRequestRefresher
}: Parameters<SidebarChildrenResolver>[0] & {
	expansion: UseExpandedThreads;
	selectedPath: readonly Id<'threadRecords'>[];
	pullRequestRefresher: PullRequestRefresher | null;
}) {
	const children = useThreadChildren(threadId);

	useShownPullRequests(pullRequestRefresher, children.rows);

	const parentIndex = selectedPath.indexOf(threadId);
	useRevealPaginatedThread(
		parentIndex >= 0 ? (selectedPath[parentIndex + 1] ?? null) : null,
		children
	);

	useEffect(() => {
		expansion.registerChildren(threadId, children.rows);
	}, [expansion, threadId, children.rows]);

	return (
		<>
			{renderRows(children.rows)}
			<InboxLoadMore section={children} />
		</>
	);
}

export type AppRuntime = {
	resolveLocalApi: () => Promise<LocalApi>;
	fetchGatewayModelCatalog: (signal: AbortSignal) => Promise<ModelCatalog>;
};

const productionAppRuntime: AppRuntime = { resolveLocalApi, fetchGatewayModelCatalog };

function getComposerScope(threadId: Id<'threadRecords'> | null, workspacePath: string | null) {
	return threadId ? `thread:${threadId}` : workspacePath ? `draft:${workspacePath}` : null;
}

function loadErrorMessage(error: Error, fallback: string) {
	return convexClientErrorMessage(error) || fallback;
}

export default function App({ runtime = productionAppRuntime }: { runtime?: AppRuntime }) {
	const convexAuth = useConvexAuth();
	const convexClient = useConvex();
	const auth = useStore(authState);
	const retryPending = useStore(convexAuthRetryPending);
	const signedInUserId = useStore(convexAuthUserId);
	const isSignedIn = Boolean(signedInUserId);
	const signedInUserIdRef = useLatest(signedInUserId);
	const nativeAuthLoading = auth.nativeSession === 'loading';

	const nativeAuthBlocked =
		auth.nativeSession === 'mismatch' || auth.nativeSession === 'unavailable';

	const nativeSignInRequired = auth.nativeSession === 'mismatch';

	const localSessionReady =
		auth.isReady &&
		!auth.isLoading &&
		isSignedIn &&
		(auth.nativeSession === 'notRequired' || auth.nativeSession === 'ready');

	const authReady = localSessionReady && convexAuth.isAuthenticated;

	// The shell's first screen needs only the local server, so it renders while Convex is still authenticating.
	const shellReady = authReady || (localSessionReady && convexAuth.isLoading && !retryPending);

	const authConnectionFailed =
		isSignedIn &&
		auth.isReady &&
		!auth.isLoading &&
		!retryPending &&
		!convexAuth.isLoading &&
		!convexAuth.isAuthenticated;

	const authGateBlocked = authConnectionFailed || nativeAuthBlocked;

	const [sawAuthLoadingDuringRetry, setSawAuthLoadingDuringRetry] = useState(false);
	useEffect(() => {
		const next = advanceConvexAuthRetryPending({
			retryPending,
			isAuthenticated: convexAuth.isAuthenticated,
			isLoading: convexAuth.isLoading,
			sawLoadingDuringRetry: sawAuthLoadingDuringRetry
		});

		if (sawAuthLoadingDuringRetry !== next.sawLoadingDuringRetry) {
			setSawAuthLoadingDuringRetry(next.sawLoadingDuringRetry);
		}

		if (next.clearPending) {
			convexAuthRetryPending.set(false);
		}
	}, [retryPending, convexAuth.isAuthenticated, convexAuth.isLoading, sawAuthLoadingDuringRetry]);

	const getMyProviderConfiguration = useAction(api.providerCredentials.getMyConfiguration);
	const renameThreadRecord = useMutation(api.threads.rename);
	const settleThreadRecord = useMutation(api.threads.settle);
	const unsettleThreadRecord = useMutation(api.threads.unsettle);
	const snoozeThreadRecord = useMutation(api.threads.snooze);
	const wakeThreadRecord = useMutation(api.threads.wake);
	const moveThreadRecord = useMutation(api.threads.moveToProject);
	const deleteThreadRecord = useMutation(api.threads.remove);
	const answerAgentQuestion = useMutation(api.agentQuestions.answer);
	const skipAgentQuestion = useMutation(api.agentQuestions.skip);
	const setThemePreference = useMutation(api.uiPreferences.setTheme);
	const enableProvider = useMutation(api.uiPreferences.enableProvider);
	const removeProviderFromOrder = useMutation(api.uiPreferences.removeProvider);
	const removeApiKey = useAction(api.providerCredentials.removeApiKey);
	const removeClaudeToken = useAction(api.providerCredentials.removeClaudeToken);
	const ensureMySubscription = useMutation(api.billing.ensureMySubscription);
	const updatePullRequestStates = useMutation(api.pullRequests.updateStates);

	const [catalog, setCatalog] = useState<
		{ status: 'loading' | 'failed' | 'retrying' } | { status: 'loaded'; value: ModelCatalog }
	>({ status: 'loading' });

	const modelCatalog = catalog.status === 'loaded' ? catalog.value : undefined;

	const [providerConfiguration, setProviderConfiguration] = useAsyncResource(
		authReady ? signedInUserId : null,
		() => getMyProviderConfiguration({})
	);

	const savedProviders =
		providerConfiguration.status === 'loaded' ? providerConfiguration.value : null;

	const savedProvidersRef = useLatest(savedProviders);
	const claudeTokenSaved = savedProviders?.claude === true;

	const apiKeysSaved = useMemo(() => {
		const saved = (provider: ApiKeyProvider) =>
			savedProviders?.[providerConfigKey(provider)] === true;

		return {
			openai: saved('openai'),
			anthropic: saved('anthropic'),
			vercel: saved('vercel'),
			openrouter: saved('openrouter'),
			opencode: saved('opencode'),
			'opencode-go': saved('opencode-go'),
			morph: saved('morph'),
			google: saved('google'),
			xai: saved('xai'),
			vertex: saved('vertex')
		};
	}, [savedProviders]);

	const providerConfigurationError =
		providerConfiguration.status === 'failed'
			? loadErrorMessage(providerConfiguration.error, 'Couldn’t load provider settings.')
			: null;

	const [localConnection] = useAsyncResource('local-server', async () => {
		const client = await runtime.resolveLocalApi();
		await reconcileNativeAuthentication();
		void refreshDesktopProjectAttachments(client).catch((error) => {
			setCurrentError(
				error instanceof Error ? error.message : 'Failed to load local project attachments.'
			);
		});

		return client;
	});

	const localApi = localConnection.status === 'loaded' ? localConnection.value : null;
	const localApiRef = useLatest(localApi);

	const [chatGptStatusResource, setChatGptStatus] = useAsyncResource(
		authReady && localApi ? signedInUserId : null,
		() => localApi!.fetchChatGptStatus({ userId: signedInUserId! })
	);

	const chatGptStatus =
		chatGptStatusResource.status === 'loaded' ? chatGptStatusResource.value : null;

	const chatGptStatusError =
		chatGptStatusResource.status === 'failed'
			? loadErrorMessage(chatGptStatusResource.error, 'Couldn’t load ChatGPT connection status.')
			: (chatGptStatus?.error ?? null);

	const [grokStatusResource, setGrokStatus] = useAsyncResource(
		authReady && localApi ? signedInUserId : null,
		() => localApi!.fetchGrokStatus(signedInUserId!)
	);

	const grokStatus = grokStatusResource.status === 'loaded' ? grokStatusResource.value : null;

	const grokStatusError =
		grokStatusResource.status === 'failed'
			? loadErrorMessage(grokStatusResource.error, 'Couldn’t load Grok connection status.')
			: (grokStatus?.error ?? null);

	const ensureSubscriptionAttemptedFor = useRef<string | null>(null);

	useEffect(() => {
		if (!authReady || !auth.user || ensureSubscriptionAttemptedFor.current === auth.user.id) return;
		const { id, signupToken } = auth.user;
		ensureSubscriptionAttemptedFor.current = id;

		const signup = signupToken ? { token: signupToken, client: analyticsClient() } : undefined;

		void ensureMySubscription({ expectedSubject: id, signup }).catch(() => {
			// Optional attribution must not block account creation.
			if (signup) return ensureMySubscription({ expectedSubject: id }).catch(() => {});
		});
	}, [authReady, auth.user, ensureMySubscription]);

	const [currentWorkspacePath, setCurrentWorkspacePath] = useState<string | null>(null);
	const [currentRepositoryKey, setCurrentRepositoryKey] = useState<string | null>(null);
	const [currentThreadId, setCurrentThreadId] = useState<Id<'threadRecords'> | null>(null);
	const [draftWorkspacePath, setDraftWorkspacePath] = useState<string | null>(null);
	const [selectedModel, setSelectedModel] = useState<CatalogModelId>();

	const [selectedReasoningEffort, setSelectedReasoningEffort] = useState<string>();

	const [serviceTier, setServiceTier] = useState('standard');
	const [prompt, setPrompt] = useState('');
	const [selectedQuestionOptionId, setSelectedQuestionOptionId] = useState<string | null>(null);
	const [answeringAgentQuestion, setAnsweringAgentQuestion] = useState(false);

	const [composerContinuationOfRunId, setComposerContinuationOfRunId] = useState<Id<'runs'> | null>(
		null
	);

	const [autoSubmitComposerContinuation, setAutoSubmitComposerContinuation] = useState(false);
	const [currentError, setCurrentError] = useState<string | null>(null);
	const [retryingSession, setRetryingSession] = useState(false);

	const [pendingAgentLaunches, setPendingAgentLaunches] = useState<PendingAgentLaunches>({});
	const [hasResolvedInitialSelection, setHasResolvedInitialSelection] = useState(false);
	const projectSelectionGeneration = useRef(0);

	const [pendingCreatedThreadId, setPendingCreatedThreadId] = useState<Id<'threadRecords'> | null>(
		null
	);

	const [desktopProjectAttachmentsByPath, setDesktopProjectAttachmentsByPath] = useState<
		Record<string, ProjectAttachment>
	>({});

	const desktopProjectAttachmentsRef = useRef(desktopProjectAttachmentsByPath);

	const [hasLoadedDesktopProjectAttachments, setHasLoadedDesktopProjectAttachments] =
		useState(false);

	const [selectionUserId, setSelectionUserId] = useState<string | null>(null);
	const [projectPickerOpen, setProjectPickerOpen] = useState(false);
	const [projectPickerMode, setProjectPickerMode] = useState<'add' | 'reconnect'>('add');

	const [projectPickerExpectedDisplayName, setProjectPickerExpectedDisplayName] = useState<
		string | undefined
	>(undefined);

	const [projectPickerReconnectWorkspacePath, setProjectPickerReconnectWorkspacePath] = useState<
		string | null
	>(null);

	const [settingsOpen, setSettingsOpen] = useState(false);
	const [settingsPage, setSettingsPage] = useState<SettingsPage>('general');
	const [sidebarOpen, setSidebarOpen] = useState(true);
	const [viewportWidth, setViewportWidth] = useState(0);
	const sidebarVisible = sidebarOpen || (settingsOpen && viewportWidth >= 768);
	const inboxVisible = sidebarOpen && !settingsOpen;
	const inboxEnabled = authReady && inboxVisible;
	const [projectFilter, setProjectFilter] = useState<string[]>([]);
	const [openInboxSections, setOpenInboxSections] = useState(CLOSED_INBOX_SECTIONS);
	const [threadSearch, setThreadSearch] = useState('');
	const [pendingProjectLaunches, setPendingProjectLaunches] = useState<string[]>([]);
	const [initialProjectLaunchResolved, setInitialProjectLaunchResolved] = useState(false);
	const providersOpen = settingsOpen && settingsPage === 'providers';

	const cliUserId = authReady ? signedInUserId : null;

	const claudeCode = useLocalCliStatus({
		localApi,
		userId: cliUserId,
		refreshKey: providersOpen,
		fetchStatus: (api, userId) => api.fetchClaudeCodeStatus(userId),
		failureMessage: 'Couldn’t check Claude Code on this computer.'
	});

	const muse = useLocalCliStatus({
		localApi,
		userId: cliUserId,
		refreshKey: providersOpen,
		fetchStatus: (api, userId) => api.fetchMuseStatus(userId),
		failureMessage: 'Couldn’t check Muse on this computer.'
	});

	const [createThreadComposerElement, setCreateThreadComposerElement] =
		useState<HTMLElement | null>(null);

	const submissions = useSubmissionTracker();
	const latestSubmissionSequencesByRecoveryScope = useRef(new Map<string, number>()).current;
	const nextAgentLaunchId = useRef(0);
	const nextSubmissionSequence = useRef(0);
	const lastSyncedComposerThreadId = useRef<Id<'threadRecords'> | null>(null);
	const desktopProjectAttachmentsGeneration = useRef(0);
	const [projectLaunchInFlight, setProjectLaunchInFlight] = useState(false);
	const lastAppliedThemePreferences = useRef<Partial<Doc<'uiPreferences'>> | undefined>(undefined);
	const [pendingTheme, setPendingTheme] = useState<SprocketTheme | null>(null);
	const themeSaveGeneration = useRef(0);

	const composerAttachments = useComposerAttachments({
		context: {
			api: localApi,
			userId: signedInUserId,
			threadId: currentThreadId
		},
		onError: setCurrentError,
		localServerRequiredMessage
	});

	const transcript = useTranscriptStore();
	const artifactPanel = useArtifactPanel();
	const artifactRepositoryKey = convexAuth.isAuthenticated ? currentRepositoryKey : null;

	const artifactList = useArtifactList(artifactRepositoryKey);

	const artifactContents = useArtifactContents(
		localApi,
		signedInUserId,
		artifactRepositoryKey,
		artifactPanel.shownArtifactKeys.filter((key) =>
			artifactList.artifacts.some((artifact) => artifact.key === key)
		)
	);

	const fullscreenArtifact =
		artifactList.artifacts.find((artifact) => artifact.key === artifactPanel.fullscreenKey) ?? null;

	const [artifactFullscreenRequest, setArtifactFullscreenRequest] =
		useState<Promise<boolean> | null>(null);

	const authenticatedQueryArgs = signedInUserId && convexAuth.isAuthenticated ? {} : 'skip';

	const uiPreferencesQuery = usePageQuery(api.uiPreferences.getMine, authenticatedQueryArgs);

	const modelProviders = useMemo(
		() => enabledProviders(uiPreferencesQuery.data?.providerOrder, completionProviderIds),
		[uiPreferencesQuery.data?.providerOrder]
	);

	const sprocketUsage = useSprocketUsage(
		uiPreferencesQuery.data?.providerOrder,
		uiPreferencesQuery.data !== undefined
	);

	const authenticatedThreadQueryArgs =
		currentThreadId && authenticatedQueryArgs !== 'skip' ? { threadId: currentThreadId } : 'skip';

	const activeThreadQuery = usePageQuery(api.threads.getByThreadId, authenticatedThreadQueryArgs);

	const lifecycleQuery = usePageQuery(
		api.chat.selectedThreadLifecycle,
		authenticatedThreadQueryArgs
	);

	const pendingAgentQuestionQuery = usePageQuery(
		api.agentQuestions.headPendingForThread,
		authenticatedThreadQueryArgs
	);

	const pendingApprovalsQuery = usePageQuery(
		api.payments.pendingThreadApprovals,
		authenticatedThreadQueryArgs
	);

	const pendingApprovals = (pendingApprovalsQuery.data ?? []).filter(
		(purchase) => purchase.threadId === currentThreadId
	);

	const queryError =
		uiPreferencesQuery.error ??
		activeThreadQuery.error ??
		lifecycleQuery.error ??
		pendingAgentQuestionQuery.error ??
		pendingApprovalsQuery.error;

	const [workspaceTheme, setWorkspaceTheme] = useState<SprocketTheme>(resolveTheme(null));
	useEffect(() => {
		if (!authReady) {
			lastAppliedThemePreferences.current = undefined;
			setPendingTheme(null);
			themeSaveGeneration.current += 1;

			return;
		}

		const preferences = uiPreferencesQuery.data;

		if (preferences === undefined) return;

		if (pendingTheme !== null) return;

		if (preferences === lastAppliedThemePreferences.current) return;
		lastAppliedThemePreferences.current = preferences;
		const nextTheme = resolveTheme(preferences?.theme);
		setWorkspaceTheme(nextTheme);
		applyTheme(nextTheme);
	}, [authReady, uiPreferencesQuery.data, pendingTheme]);

	async function handleThemeChange(theme: SprocketTheme) {
		const previous = workspaceTheme;
		const generation = ++themeSaveGeneration.current;
		setPendingTheme(theme);
		setWorkspaceTheme(theme);
		applyTheme(theme);

		try {
			await setThemePreference({ theme });
		} catch (error) {
			if (generation !== themeSaveGeneration.current) return;
			setWorkspaceTheme(previous);
			applyTheme(previous);
			setCurrentError(error instanceof Error ? error.message : 'Failed to save theme preference.');
		} finally {
			if (generation === themeSaveGeneration.current) setPendingTheme(null);
		}
	}

	const orderedProjectAttachments = useMemo(
		() => Object.values(desktopProjectAttachmentsByPath).sort(compareProjectRecency),
		[desktopProjectAttachmentsByPath]
	);

	const projects = useMemo<ProjectState[]>(
		() => orderedProjectAttachments.map(projectFromAttachment),
		[orderedProjectAttachments]
	);

	const inboxProjects = useMemo(
		() => [...new Map(projects.map((project) => [project.repositoryKey, project])).values()],
		[projects]
	);

	const inboxProjectKeys = useMemo(
		() =>
			projectFilter.length > 0
				? projectFilter
				: inboxProjects.map((project) => project.repositoryKey),
		[projectFilter, inboxProjects]
	);

	useEffect(() => {
		const attachedKeys = new Set(inboxProjects.map((project) => project.repositoryKey));
		const attachedFilter = projectFilter.filter((key) => attachedKeys.has(key));

		if (attachedFilter.length !== projectFilter.length) setProjectFilter(attachedFilter);
	}, [inboxProjects, projectFilter]);

	const inbox = useThreadInbox({
		userId: authReady ? signedInUserId : null,
		visible: inboxVisible,
		repositoryKeys: inboxProjectKeys,
		openSections: openInboxSections,
		search: threadSearch
	});

	const currentActiveThread = dataForThread(activeThreadQuery.data, currentThreadId);
	const currentThreadDeleted = activeThreadQuery.data === null;

	const threads = useMemo<ThreadSummary[]>(() => {
		const summaries =
			inbox.sections
				.find((section) => section.state === 'unsettled')
				?.rows.map(threadRecordToSummary) ?? [];

		if (
			!currentActiveThread ||
			summaries.some((thread) => thread.threadId === currentActiveThread._id)
		) {
			return summaries;
		}

		return [threadRecordToSummary(currentActiveThread), ...summaries];
	}, [inbox.sections, currentActiveThread]);

	const recentModelIds = useMemo(
		() => [
			...new Set(
				threads
					.toSorted((a, b) => b.lastMessageAt - a.lastMessageAt)
					.map((thread) => thread.selectedModel)
			)
		],
		[threads]
	);

	const currentLifecycle = dataForThread(lifecycleQuery.data, currentThreadId);

	const pullRequestStateSync = useMemo<PullRequestStateSync | null>(
		() =>
			localApi && authReady && signedInUserId
				? {
						fetchStates: (pullRequests) =>
							localApi.fetchPullRequestStates({ userId: signedInUserId, pullRequests }),
						updateStates: (updates) => updatePullRequestStates({ updates })
					}
				: null,
		[localApi, authReady, signedInUserId, updatePullRequestStates]
	);

	const pullRequestRefresher = usePullRequestRefresher(pullRequestStateSync);

	const selectedThreadRows = useMemo(
		() => (currentActiveThread ? [currentActiveThread] : []),
		[currentActiveThread]
	);

	useShownPullRequests(pullRequestRefresher, selectedThreadRows);

	const runState = currentLifecycle?.run ?? null;
	const runEnded = runState?.completedAt !== undefined;
	const pendingAgentQuestion = dataForThread(pendingAgentQuestionQuery.data, currentThreadId);

	useEffect(() => {
		const threadId = currentThreadId;

		if (transcript.threadId !== threadId) transcript.selectThread(threadId);
	}, [currentThreadId, transcript]);

	const currentThreadIdRef = useLatest(currentThreadId);
	const currentWorkspacePathRef = useLatest(currentWorkspacePath);
	const currentRepositoryKeyRef = useLatest(currentRepositoryKey);
	const draftWorkspacePathRef = useLatest(draftWorkspacePath);

	useEffect(() => {
		const threadId = currentThreadId;
		const api = localApi;

		if (!threadId || !api || !isSignedIn || !signedInUserId) return;

		return transcript.watch({
			api,
			userId: signedInUserId,
			threadId,
			isCurrent: () => currentThreadIdRef.current === threadId
		});
	}, [currentThreadId, currentThreadIdRef, localApi, isSignedIn, transcript, signedInUserId]);

	const currentProject = useMemo<ProjectState | null>(() => {
		if (currentWorkspacePath) {
			return findProjectByWorkspacePath(projects, currentWorkspacePath);
		}

		if (!currentRepositoryKey) return null;

		return findProjectByRepositoryKey(projects, currentRepositoryKey);
	}, [projects, currentWorkspacePath, currentRepositoryKey]);

	const currentProjectPath = currentProject?.workspacePath ?? currentWorkspacePath;

	const composerProjectPaths = useMemo(() => {
		if (!currentProjectPath || !localApi) return null;

		return {
			workspacePath: currentProjectPath,
			search: (query: string, signal: AbortSignal) =>
				localApi.searchWorkspace({ workspacePath: currentProjectPath, query }, signal)
		};
	}, [currentProjectPath, localApi]);

	const threadCwd = useExistingThreadCwd(
		localApi,
		currentActiveThread?.cwd,
		currentActiveThread?.status
	);

	const projectWorkspacePath = currentProject?.workspacePath;

	const questionImageScope = useMemo(
		() => ({ workspacePath: threadCwd ?? projectWorkspacePath }),
		[threadCwd, projectWorkspacePath]
	);

	const markdownFileLinks = useMemo<MarkdownFileLinks | null>(() => {
		const roots = [threadCwd, projectWorkspacePath].filter((root): root is string => !!root);

		if (!localApi) return null;

		return {
			roots,
			open: (target) => {
				artifactPanel.setFullscreenKey(null);
				void openMarkdownLink(target, {
					roots,
					entryKind: (entry) => localApi.workspaceEntryKind(entry),
					openFile: (file) => artifactPanel.openFile(file),
					openDirectory: (directory) => artifactPanel.openDirectory(directory)
				});
			}
		};
	}, [localApi, threadCwd, projectWorkspacePath, artifactPanel]);

	const composerProjectSkills = useMemo(() => {
		const workspacePath = currentProject?.workspacePath ?? null;
		const api = localApi;

		return {
			workspacePath,
			load: async () => {
				if (!api || !workspacePath) return [];
				const result = await api.listWorkspaceSkills({ workspacePath });

				for (const warning of result.warnings) {
					console.warn(`sprocket skills: ${warning}`);
				}

				return result.skills;
			}
		};
	}, [currentProject, localApi]);

	const currentProjectThreads = useMemo<ThreadSummary[]>(() => {
		if (!currentProject?.repositoryKey) return [];

		return threads
			.filter(
				(thread) => thread.repositoryKey === currentProject.repositoryKey && isActiveThread(thread)
			)
			.sort((left, right) => right.lastMessageAt - left.lastMessageAt);
	}, [threads, currentProject]);

	useLayoutEffect(() => {
		const scope =
			signedInUserId && currentRepositoryKey
				? {
						userId: signedInUserId,
						repositoryKey: currentRepositoryKey
					}
				: null;

		artifactPanel.selectScope(scope, currentThreadId);
	}, [artifactPanel, signedInUserId, currentRepositoryKey, currentThreadId]);

	const deleteArtifact =
		currentRepositoryKey && convexAuth.isAuthenticated
			? async (artifactId: string) => {
					if (!localApi || !signedInUserId) {
						throw new Error(localServerRequiredMessage);
					}

					await localApi.deleteArtifact({
						userId: signedInUserId,
						repositoryKey: currentRepositoryKey,
						artifactId
					});
				}
			: undefined;

	const currentComposerScope = getComposerScope(currentThreadId, currentProjectPath);

	const currentRecoveredSubmission = (() => {
		const userId = signedInUserIdRef.current;

		if (!userId || !currentComposerScope) return undefined;

		return submissions.recoveredSubmission(getComposerRecoveryKey(userId, currentComposerScope));
	})();

	const isRetryableQueuedRun =
		currentLifecycle?.phase === 'queued' && currentRecoveredSubmission != null;

	const isRunInProgress =
		currentLifecycle != null &&
		isLifecycleInProgress(currentLifecycle.phase) &&
		!isRetryableQueuedRun;

	const isStopAvailable =
		runState != null &&
		((isRunInProgress && currentLifecycle?.phase !== 'cancellation_requested') ||
			(!isRunInProgress && pendingAgentQuestion != null));

	const hasPendingAgentLaunch = isAgentLaunchPending(pendingAgentLaunches, currentThreadId);

	const latestRunResumeKind =
		hasPendingAgentLaunch || isRunInProgress
			? null
			: lifecycleResumeKind(currentLifecycle?.phase ?? 'idle', currentLifecycle?.run?.failureKind);

	const canContinueWorking = latestRunResumeKind != null && !currentLifecycle?.run?.promptUnsent;

	const isLatestRunReady = isLatestRunReadyForThread({
		threadId: currentThreadId,
		pendingCreatedThreadId,
		hasLatestRunData: Boolean(currentLifecycle)
	});

	const isSubmittingPrompt = Boolean(
		currentComposerScope && submissions.isSubmitting(currentComposerScope)
	);

	const conversationError =
		(currentThreadId && transcript.threadId === currentThreadId ? transcript.error : null) ??
		currentError ??
		(queryError ? convexClientErrorMessage(queryError) : null);

	const runError =
		(latestRunResumeKind === 'failed' || latestRunResumeKind === 'crash') && !isSubmittingPrompt
			? (runState?.lastError ?? null)
			: null;

	const model = selectedModel ? getCatalogModel(modelCatalog, selectedModel) : undefined;

	const requiresOwnProvider =
		model && (model.byokOnly || !model.serviceTiers.includes(serviceTier));

	const canSend = Boolean(
		currentProjectPath &&
		(currentThreadId || localApi) &&
		sprocketUsage?.available !== false &&
		(pendingAgentQuestion || (selectedModel && selectedReasoningEffort)) &&
		currentProject?.localAttachmentAvailability === 'available' &&
		!isSubmittingPrompt &&
		!answeringAgentQuestion &&
		!hasPendingAgentLaunch &&
		((!isRunInProgress && isLatestRunReady) || pendingAgentQuestion)
	);

	function newThreadHint() {
		if (currentThreadId || currentProject?.localAttachmentAvailability !== 'available') return null;

		if (!localApi) return localServerRequiredMessage;

		if (!model || isSubmittingPrompt || sprocketUsage?.available === false) return null;

		if (auth.error || queryError) return null;

		if (requiresOwnProvider) {
			const canSwitchTier = !model.byokOnly && model.serviceTiers.includes('standard');

			return (
				<>
					{model.byokOnly ? model.label : serviceTierLabel(serviceTier)} requires your own provider.{' '}
					{canSwitchTier ? (
						<button type="button" onClick={() => setServiceTier('standard')}>
							Use Standard
						</button>
					) : (
						'Choose another model'
					)}{' '}
					or{' '}
					<button type="button" onClick={() => openSettings('providers')}>
						{sprocketUsage?.available ? 'connect a provider' : 'check providers'}
					</button>
					.
				</>
			);
		}

		return !currentError && canSend && sprocketUsage?.available && !composerAttachments.items.length
			? 'Sprocket AI is ready. No API key needed.'
			: null;
	}

	const threadHint = newThreadHint();

	async function handleRetrySessionRefresh() {
		if (retryingSession) return;
		setRetryingSession(true);

		try {
			await retrySessionRefresh();
		} finally {
			setRetryingSession(false);
		}
	}

	const recentProjectDirectories = useMemo(() => {
		const seen = new Set<string>();
		const recents: Array<{ workspacePath: string; displayName: string }> = [];

		for (const attachment of orderedProjectAttachments) {
			if (attachment.availability !== 'available' || seen.has(attachment.workspacePath)) {
				continue;
			}

			seen.add(attachment.workspacePath);

			const displayName =
				attachment.workspacePath.split(/[/\\]/).filter(Boolean).at(-1) ?? attachment.workspacePath;

			recents.push({ workspacePath: attachment.workspacePath, displayName });
		}

		return recents;
	}, [orderedProjectAttachments]);

	function publishDesktopProjectAttachments(attachments: Record<string, ProjectAttachment>) {
		desktopProjectAttachmentsRef.current = attachments;
		setDesktopProjectAttachmentsByPath(attachments);
		setHasLoadedDesktopProjectAttachments(true);
	}

	async function refreshDesktopProjectAttachments(
		client = localApiRef.current
	): Promise<Record<string, ProjectAttachment>> {
		const refreshGeneration = ++desktopProjectAttachmentsGeneration.current;
		const selectedWorkspacePath = currentWorkspacePathRef.current;
		const selectionGeneration = projectSelectionGeneration.current;
		const nextAttachments = await refreshDesktopProjectAttachmentsFromDesktop(client);

		if (refreshGeneration !== desktopProjectAttachmentsGeneration.current) {
			return desktopProjectAttachmentsRef.current;
		}

		publishDesktopProjectAttachments(nextAttachments);

		if (!selectedWorkspacePath || selectionGeneration !== projectSelectionGeneration.current) {
			return nextAttachments;
		}

		let selectedAttachment: ProjectAttachment | undefined = nextAttachments[selectedWorkspacePath];

		if (!selectedAttachment && client) {
			const resolution = await client.resolveWorkspacePath({
				workspacePath: selectedWorkspacePath
			});

			if (
				refreshGeneration !== desktopProjectAttachmentsGeneration.current ||
				selectionGeneration !== projectSelectionGeneration.current
			) {
				return desktopProjectAttachmentsRef.current;
			}

			selectedAttachment = findCanonicalProjectAttachment(nextAttachments, resolution);
		}

		if (!selectedAttachment) return nextAttachments;

		const repositoryChanged = selectedAttachment.repositoryKey !== currentRepositoryKeyRef.current;

		if (selectedAttachment.workspacePath !== selectedWorkspacePath || repositoryChanged) {
			const draft = draftWorkspacePathRef.current === selectedWorkspacePath;
			bumpProjectSelectionGeneration();
			setCurrentWorkspacePath(selectedAttachment.workspacePath);
			setCurrentRepositoryKey(selectedAttachment.repositoryKey);
			setDraftWorkspacePath(draft ? selectedAttachment.workspacePath : null);

			if (repositoryChanged) {
				setCurrentThreadId(null);
				setPendingCreatedThreadId(null);
			}
		}

		return nextAttachments;
	}

	async function signOut() {
		const api = localApi;
		const userId = signedInUserIdRef.current;

		if (api && userId) {
			await api.endAccountSession({ userId }).catch(() => {});
		}

		await authSignOut();
	}

	const registerAccountSession = useEffectEvent((api: LocalApi, userId: string) => {
		void api.startAccountSession({ userId }).catch((error) => {
			if (localApiRef.current === api && signedInUserIdRef.current === userId) {
				setCurrentError(
					error instanceof Error ? error.message : 'Failed to register this Sprocket process.'
				);
			}
		});
	});

	useEffect(() => {
		if (!localApi || !signedInUserId || !authReady) return;
		registerAccountSession(localApi, signedInUserId);
	}, [localApi, signedInUserId, authReady]);

	function applyProjectSelection(
		workspacePath: string,
		threadId: Id<'threadRecords'> | null = null,
		draft = false,
		repositoryKey?: string
	) {
		const project = findProjectByWorkspacePath(projects, workspacePath);
		const nextRepositoryKey = repositoryKey ?? project?.repositoryKey ?? null;
		setCurrentWorkspacePath(workspacePath);
		setCurrentRepositoryKey(nextRepositoryKey);
		setCurrentThreadId(threadId);
		setDraftWorkspacePath(draft ? workspacePath : null);

		if (threadId !== pendingCreatedThreadId) {
			setPendingCreatedThreadId(null);
		}
	}

	function bumpProjectSelectionGeneration() {
		return ++projectSelectionGeneration.current;
	}

	function setProjectSelection(
		workspacePath: string,
		threadId: Id<'threadRecords'> | null = null,
		draft = false,
		preserveError = false,
		repositoryKey?: string
	) {
		const generation = bumpProjectSelectionGeneration();

		if (!preserveError) setCurrentError(null);
		applyProjectSelection(workspacePath, threadId, draft, repositoryKey);

		return generation;
	}

	async function attachLocalProject(
		workspacePath: string,
		replaceWorkspacePath?: string,
		client = localApiRef.current
	) {
		if (!client) {
			throw new Error(localServerRequiredMessage);
		}

		const attachment = await attachLocalProjectForPath({
			localApi: client,
			workspacePath,
			replaceWorkspacePath
		});

		desktopProjectAttachmentsGeneration.current += 1;
		publishDesktopProjectAttachments(
			upsertDesktopProjectAttachment(
				desktopProjectAttachmentsRef.current,
				attachment,
				replaceWorkspacePath
			)
		);

		return attachment;
	}

	async function removeProject({ workspacePath }: { workspacePath: string }) {
		const client = localApiRef.current;
		const userId = signedInUserIdRef.current;

		if (!client || !userId) {
			setCurrentError(localServerRequiredMessage);

			return;
		}

		try {
			await client.removeProject({ workspacePath });
		} catch (error) {
			setCurrentError(error instanceof Error ? error.message : 'Failed to remove project.');

			return;
		}

		if (client !== localApiRef.current || userId !== signedInUserIdRef.current) return;

		desktopProjectAttachmentsGeneration.current += 1;

		const remaining = Object.fromEntries(
			Object.entries(desktopProjectAttachmentsRef.current).filter(
				([path]) => path !== workspacePath
			)
		);

		publishDesktopProjectAttachments(remaining);

		if (currentWorkspacePathRef.current === workspacePath) {
			const scope = getComposerScope(currentThreadIdRef.current, workspacePath);
			const latestPrompt = promptRef.current;

			const finishedAttachments = composerAttachments
				.snapshot()
				.filter((attachment) => attachment.status !== 'uploading');

			if (scope && (latestPrompt || finishedAttachments.length > 0)) {
				submissions.storeRecovery(userId, scope, {
					message: '',
					prompt: latestPrompt,
					attachments: finishedAttachments,
					continuationOfRunId: composerContinuationOfRunIdRef.current ?? undefined,
					autoSubmit: false
				});
			}

			setPrompt('');
			composerAttachments.clear({ discard: false });
			bumpProjectSelectionGeneration();
			setCurrentWorkspacePath(null);
			setCurrentRepositoryKey(null);
			setCurrentThreadId(null);
			setDraftWorkspacePath(null);
			setPendingCreatedThreadId(null);
			setComposerContinuationOfRunId(null);
			setAutoSubmitComposerContinuation(false);
			setSelectedQuestionOptionId(null);
		}
	}

	function openProject(
		workspacePath: string,
		selection: { threadId?: Id<'threadRecords'> | null; draft?: boolean } = {}
	) {
		const project = findProjectByWorkspacePath(projects, workspacePath);

		if (!project) {
			setCurrentError('Choose a project first.');

			return;
		}

		const selectionGeneration = setProjectSelection(
			workspacePath,
			selection.threadId,
			selection.draft
		);

		void verifyProject(project.workspacePath).catch((error) => {
			if (selectionGeneration === projectSelectionGeneration.current) {
				setCurrentError(error instanceof Error ? error.message : 'Failed to attach project.');
			}
		});
	}

	function openProjectPicker(
		mode: 'add' | 'reconnect' = 'add',
		workspacePath: string | null = null
	) {
		if (!localApi) {
			setCurrentError(localServerRequiredMessage);

			return;
		}

		setProjectPickerMode(mode);
		setProjectPickerReconnectWorkspacePath(workspacePath);

		const reconnectProject =
			mode === 'reconnect' && workspacePath
				? findProjectByWorkspacePath(projects, workspacePath)
				: undefined;

		setProjectPickerExpectedDisplayName(reconnectProject?.displayName);
		setProjectPickerOpen(true);
		setCurrentError(null);
	}

	async function handleProjectSelected(selection: ProjectSelection) {
		if (!localApi) {
			setCurrentError(localServerRequiredMessage);

			return;
		}

		const pickerUserId = signedInUserIdRef.current;

		if (!pickerUserId) {
			setCurrentError('User session is not ready.');

			return;
		}

		try {
			if (projectPickerMode === 'reconnect' && projectPickerReconnectWorkspacePath) {
				await reconnectProjectSelection(
					selection,
					projectPickerReconnectWorkspacePath,
					pickerUserId
				);

				return;
			}

			await addProjectSelection(selection, pickerUserId);
		} catch (error) {
			if (signedInUserIdRef.current !== pickerUserId) return;
			setCurrentError(error instanceof Error ? error.message : 'Failed to attach project.');
			throw error;
		}
	}

	async function addProjectSelection(
		selection: ProjectSelection,
		expectedUserId: string,
		client?: LocalApi
	) {
		const attachment = await attachLocalProject(selection.workspacePath, undefined, client);

		if (signedInUserIdRef.current !== expectedUserId) return;
		setProjectSelection(attachment.workspacePath, null, true, false, attachment.repositoryKey);
		setCurrentError(null);
	}

	async function reconnectProjectSelection(
		selection: ProjectSelection,
		previousWorkspacePath: string,
		expectedUserId: string,
		client?: LocalApi
	) {
		const previousProject = findProjectByWorkspacePath(projects, previousWorkspacePath);

		const attachment = await attachLocalProject(
			selection.workspacePath,
			previousWorkspacePath === selection.workspacePath ? undefined : previousWorkspacePath,
			client
		);

		if (signedInUserIdRef.current !== expectedUserId) return;

		const keepThread =
			previousProject?.repositoryKey === attachment.repositoryKey
				? currentThreadIdRef.current
				: null;

		setProjectSelection(
			attachment.workspacePath,
			keepThread,
			false,
			false,
			attachment.repositoryKey
		);
		setCurrentError(null);
	}

	function queueProjectLaunch(workspacePath: string | null | undefined) {
		const normalizedPath = workspacePath?.trim();

		if (!normalizedPath) return;
		setPendingProjectLaunches((launches) => [...launches, normalizedPath]);
	}

	async function takeDesktopProjectLaunches() {
		const bridge = window.sprocketDesktopBridge;

		if (!bridge?.takeWorkspaceLaunch) return;

		for (;;) {
			const workspacePath = await bridge.takeWorkspaceLaunch();

			if (!workspacePath) return;
			queueProjectLaunch(workspacePath);
		}
	}

	async function openLaunchedProject(workspacePath: string, client: LocalApi, userId: string) {
		const selection = await client.resolveWorkspacePath({ workspacePath });

		if (signedInUserIdRef.current !== userId) return;
		await addProjectSelection(selection, userId, client);
	}

	async function verifyProject(workspacePath: string) {
		await verifyProjectAttachmentForExecution({
			localApi,
			refreshDesktopProjectAttachments: async () => {
				await refreshDesktopProjectAttachments();
			},
			workspacePath
		});
	}

	function reconnectProject(workspacePath: string) {
		openProjectPicker('reconnect', workspacePath);
	}

	function handleProviderConfigurationChange(change: {
		provider: ApiKeyProvider | 'claude' | 'azure';
		configured: boolean;
	}) {
		const saved = savedProvidersRef.current;

		if (saved) {
			setProviderConfiguration({
				...saved,
				[providerConfigKey(change.provider)]: change.configured
			});
		}
	}

	async function removeProvider(provider: CompletionProvider): Promise<string | null> {
		const keyProvider =
			provider === 'azure' ? provider : apiKeyProviders.find((candidate) => candidate === provider);

		if (keyProvider) {
			await removeApiKey({ provider: keyProvider });
			handleProviderConfigurationChange({ provider: keyProvider, configured: false });

			return null;
		}

		if (provider === 'claude') {
			await removeClaudeToken({});
			handleProviderConfigurationChange({ provider, configured: false });

			return null;
		}

		if (provider === 'grok' && localApi && signedInUserId) {
			const warning = await localApi.disconnectGrok(signedInUserId);
			await removeProviderFromOrder({ provider });
			setGrokStatus(await localApi.fetchGrokStatus(signedInUserId));

			return warning;
		}

		if (provider !== 'chatgpt' || !localApi || !signedInUserId) {
			await removeProviderFromOrder({ provider });

			return null;
		}

		const warnings: string[] = [];
		const status = await localApi.fetchChatGptStatus({ userId: signedInUserId });

		for (const account of status.accounts) {
			const warning = await localApi.disconnectChatGptAccount({
				userId: signedInUserId,
				connectionId: account.connectionId
			});

			if (warning) warnings.push(warning);
		}

		await removeProviderFromOrder({ provider });
		setChatGptStatus(await localApi.fetchChatGptStatus({ userId: signedInUserId }));

		return warnings.length > 0 ? warnings.join(' ') : null;
	}

	function startThreadDraftForProject(workspacePath: string) {
		openProject(workspacePath, { draft: true });
		void focusCreateThreadComposer();
	}

	function pickPreferredProject(candidates: ProjectState[]): ProjectState | null {
		const current = findProjectByWorkspacePath(candidates, currentWorkspacePath);

		return (
			(current?.localAttachmentAvailability === 'available' ? current : null) ??
			candidates.find((project) => project.localAttachmentAvailability === 'available') ??
			current ??
			candidates[0] ??
			null
		);
	}

	function resolveFilteredProject(keys: string[]): ProjectState | null {
		if (keys.length !== 1) return null;

		return pickPreferredProject(projects.filter((project) => project.repositoryKey === keys[0]));
	}

	function handleProjectFilter(keys: string[]) {
		setProjectFilter(keys);

		if (currentThreadId) return;

		const project = resolveFilteredProject(keys);

		if (project && project.workspacePath !== currentWorkspacePath) {
			openProject(project.workspacePath, { draft: true });
		}
	}

	function startThreadDraft() {
		const project = resolveFilteredProject(projectFilter) ?? pickPreferredProject(projects);

		if (!project) {
			openProjectPicker('add');

			return;
		}

		startThreadDraftForProject(project.workspacePath);

		if (matchMedia('(max-width: 767px)').matches) setSidebarOpen(false);
	}

	async function openPurchaseThread(threadId: Id<'threadRecords'>) {
		const thread = await convexClient.query(api.threads.getByThreadId, { threadId });

		if (!thread) throw new Error('This thread was deleted.');

		if (!findProjectByRepositoryKey(projects, thread.repositoryKey)) {
			throw new Error('Add this thread’s project to Sprocket to open it.');
		}

		setSettingsOpen(false);
		setSettingsPage('general');
		selectInboxThread(thread);
	}

	async function focusCreateThreadComposer() {
		await Promise.resolve();
		createThreadComposerElement?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
	}

	function selectThread(thread: ThreadSummary, workspacePath: string) {
		openProject(workspacePath, { threadId: thread.threadId });
	}

	function selectInboxThread(thread: Doc<'threadRecords'>) {
		const project = findProjectByRepositoryKey(projects, thread.repositoryKey);

		if (!project) return;
		selectThread(threadRecordToSummary(thread), project.workspacePath);

		if (matchMedia('(max-width: 767px)').matches) setSidebarOpen(false);
	}

	async function loadTranscriptAttachment(fileId: Id<'files'>) {
		const api = localApi;
		const threadId = currentThreadId;
		const userId = signedInUserIdRef.current;

		if (!api || !threadId || !userId) return null;
		const blob = await api.fetchTranscriptAttachment({ userId, threadId, fileId });

		return blob ? URL.createObjectURL(blob) : null;
	}

	async function changeInboxState(thread: Doc<'threadRecords'>, state: Settlement) {
		const expectedUserId = signedInUserIdRef.current;
		const request = { threadId: thread._id };

		if (state === 'settled') await settleThreadRecord(request);
		else await unsettleThreadRecord(request);

		if (
			signedInUserIdRef.current === expectedUserId &&
			state === 'settled' &&
			currentThreadIdRef.current === thread._id
		) {
			leaveCurrentThread();
		}
	}

	function leaveCurrentThread() {
		setCurrentThreadId(null);
		setDraftWorkspacePath(currentWorkspacePathRef.current);
		bumpProjectSelectionGeneration();
		setCurrentError(null);
	}

	const leaveCurrentThreadRef = useLatest(leaveCurrentThread);

	useEffect(() => {
		if (currentThreadDeleted) leaveCurrentThreadRef.current();
	}, [currentThreadDeleted, leaveCurrentThreadRef]);

	async function settleAgentQuestion(action: 'answer' | 'skip', optionId?: string) {
		const question = pendingAgentQuestion;
		const threadId = currentThreadId;
		const userId = signedInUserIdRef.current;

		if (!question || !threadId || !userId || answeringAgentQuestion) return;

		const serviceApproval = question.detail?.type === 'serviceApproval';

		if (serviceApproval && action === 'answer' && !optionId) return;

		const answerOptionId = optionId ?? selectedQuestionOptionId;
		const answerAttachments = serviceApproval ? [] : composerAttachments.snapshot();

		if (
			action === 'answer' &&
			answerAttachments.some((attachment) => attachment.status !== 'ready')
		) {
			setCurrentError(pendingUploadsMessage);

			return;
		}

		const answerFileIds = answerAttachments.flatMap((attachment) =>
			attachment.fileId ? [attachment.fileId] : []
		);

		if (action === 'answer' && !answerOptionId && !prompt.trim() && !answerFileIds.length) return;

		setAnsweringAgentQuestion(true);
		setCurrentError(null);
		const submittedPrompt = prompt;
		const submittedOptionId = selectedQuestionOptionId;
		const answerText = serviceApproval ? undefined : submittedPrompt.trim();
		const submittedModel = selectedModel;
		const submittedReasoningEffort = selectedReasoningEffort;
		const submittedServiceTier = serviceTier;
		let continuationPrompt: string | null = null;
		let continuationOfRunId: Id<'runs'> | undefined;
		let continuationAttachments: ComposerAttachment[] = [];

		if (!serviceApproval) setPrompt('');
		setSelectedQuestionOptionId(null);

		try {
			const answered =
				action === 'answer'
					? await answerAgentQuestion({
							threadId,
							questionId: question.questionId,
							optionId: answerOptionId ?? undefined,
							text: answerText || undefined,
							fileIds: answerFileIds.length ? answerFileIds : undefined
						})
					: null;

			const result =
				answered ?? (await skipAgentQuestion({ threadId, questionId: question.questionId }));

			const acceptedFileIds = new Set(
				answered?.question.answer?.attachments?.map((attachment) => attachment.fileId)
			);

			if (acceptedFileIds.size) {
				composerAttachments.replace(
					composerAttachments
						.snapshot()
						.filter((attachment) => !attachment.fileId || !acceptedFileIds.has(attachment.fileId))
				);
			}

			if (result.continuation) {
				continuationPrompt = result.continuation.prompt;
				continuationOfRunId = result.continuation.runId;

				continuationAttachments = (result.continuation.attachments ?? []).map((attachment) => ({
					localId: attachment.fileId,
					name: attachment.name,
					mediaType: attachment.mediaType,
					size: attachment.size,
					status: 'ready',
					fileId: attachment.fileId
				}));
			}
		} catch (error) {
			if (
				signedInUserIdRef.current === userId &&
				currentThreadIdRef.current === threadId &&
				pendingAgentQuestionRef.current?.questionId === question.questionId
			) {
				setPrompt(submittedPrompt);
				setSelectedQuestionOptionId(submittedOptionId);
				setCurrentError(error instanceof Error ? error.message : String(error));
			}
		} finally {
			if (signedInUserIdRef.current === userId) setAnsweringAgentQuestion(false);
		}

		if (signedInUserIdRef.current !== userId) return;

		if (continuationPrompt !== null && currentThreadIdRef.current !== threadId) {
			submissions.storeRecovery(userId, `thread:${threadId}`, {
				message: 'Continuing from your answer when you return to this thread.',
				prompt: continuationPrompt,
				attachments: continuationAttachments,
				fileIds: continuationAttachments.flatMap((attachment) =>
					attachment.fileId ? [attachment.fileId] : []
				),
				reasoningEffort: submittedReasoningEffort,
				serviceTier: submittedServiceTier,
				selectedModel: submittedModel,
				continuationOfRunId,
				autoSubmit: true
			});

			return;
		}

		if (continuationPrompt !== null) {
			setComposerContinuationOfRunId(continuationOfRunId ?? null);
			setPrompt(continuationPrompt);
			composerAttachments.replace(
				mergeAttachments(composerAttachments.snapshot(), continuationAttachments)
			);

			await submitPrompt(
				{ answeredQuestionId: question.questionId, continuationOfRunId },
				continuationPrompt
			);
		}
	}

	const pendingAgentQuestionRef = useLatest(pendingAgentQuestion);

	async function submitPrompt(
		options?: {
			answeredQuestionId: Id<'agentQuestions'>;
			continuationOfRunId: Id<'runs'> | undefined;
		},
		promptOverride?: string
	) {
		const currentQuestion = pendingAgentQuestionRef.current;

		if (currentQuestion) {
			if (
				options?.answeredQuestionId &&
				currentQuestion.questionId !== options.answeredQuestionId
			) {
				setCurrentError('Answer the new agent question before continuing.');

				return;
			}

			if (!options?.answeredQuestionId) {
				await settleAgentQuestion('answer');

				return;
			}
		}

		const promptText = promptOverride ?? prompt;

		if (isSubmittingPrompt) return;

		if (!promptText.trim() && composerAttachments.items.length === 0) return;

		if (composerAttachments.items.some((attachment) => attachment.status !== 'ready')) {
			setCurrentError(pendingUploadsMessage);

			return;
		}

		let workspacePath = currentProjectPath;

		if (!workspacePath) {
			setCurrentError('Choose a project first.');

			return;
		}

		if (!localApi) {
			setCurrentError(localServerRequiredMessage);

			return;
		}

		if (!selectedModel || !selectedReasoningEffort) return;

		if (currentThreadId && !isLatestRunReady) {
			setCurrentError('Loading thread state before sending.');

			return;
		}

		if (!canSend) {
			setCurrentError(
				isRunInProgress || hasPendingAgentLaunch || isSubmittingPrompt
					? 'Wait for the current agent launch or run to finish.'
					: currentProject?.localAttachmentAvailability === 'available'
						? 'You need an active project before sending.'
						: 'This project needs to be attached before sending.'
			);

			return;
		}

		const selectedThreadId = currentThreadId;
		let submittedRepositoryKey = currentRepositoryKey;

		if (!submittedRepositoryKey) {
			setCurrentError('Choose a project first.');

			return;
		}

		const submittedUserId = signedInUserIdRef.current;

		if (!submittedUserId) {
			setCurrentError('User session is not ready.');

			return;
		}

		const isSubmittedUserCurrent = () => signedInUserIdRef.current === submittedUserId;
		const submittedPrompt = promptText.trim();
		const submittedAttachments = composerAttachments.snapshot();

		const submittedFileIds = submittedAttachments.flatMap((attachment) =>
			attachment.fileId ? [attachment.fileId] : []
		);

		const submittedModel = selectedModel;
		const submittedReasoningEffort = selectedReasoningEffort;
		const submittedServiceTier = serviceTier;

		const submittedContinuationOfRunId =
			options?.continuationOfRunId ?? composerContinuationOfRunId ?? undefined;

		const previousRunId = selectedThreadId ? (runState?.runId ?? null) : null;

		let submissionScope = selectedThreadId
			? `thread:${selectedThreadId}`
			: `draft:${workspacePath}`;

		const originatingRecoveryScope = submissionScope;
		let recoveryScope = originatingRecoveryScope;

		const originatingRecoveryKey = getComposerRecoveryKey(
			submittedUserId,
			originatingRecoveryScope
		);

		const recoveredSubmission = submissions.recoveredSubmission(originatingRecoveryKey);
		const freshSubmissionId = crypto.randomUUID();

		const threadSubmissionId = resolveSubmissionId({
			latestRun:
				!selectedThreadId || !currentLifecycle || currentLifecycle.phase === 'idle'
					? null
					: {
							runId: runState?.runId,
							status: isLifecycleInProgress(currentLifecycle.phase) ? 'queued' : 'completed',
							submissionId: currentRecoveredSubmission?.submissionId ?? ''
						},
			newSubmissionId: freshSubmissionId,
			prompt: submittedPrompt,
			fileIds: submittedFileIds,
			reasoningEffort: submittedReasoningEffort,
			serviceTier: submittedServiceTier,
			continuationOfRunId: submittedContinuationOfRunId,
			recoveredSubmission: recoveredSubmission
				? { ...recoveredSubmission, selectedModel: recoveredSubmission.selectedModel }
				: undefined,
			selectedModel: submittedModel
		});

		const runSubmissionId = threadSubmissionId;
		submissions.clearRecovery(submittedUserId, originatingRecoveryScope);
		let launchedThreadId: Id<'threadRecords'> | null = null;
		let agentLaunchId: number | null = null;

		const captureStartError = (httpStatus?: number) => {
			if (selectedThreadId || launchedThreadId) return;
			captureThreadStart(agentLaunchId === null ? 'workspace_error' : 'launch_error', httpStatus);
		};

		const submissionSequence = ++nextSubmissionSequence.current;
		let submissionTrackingKey = getComposerRecoveryKey(submittedUserId, originatingRecoveryScope);
		latestSubmissionSequencesByRecoveryScope.set(submissionTrackingKey, submissionSequence);

		const isSubmissionCurrent = () =>
			latestSubmissionSequencesByRecoveryScope.get(submissionTrackingKey) === submissionSequence;

		const sessionChangedMessage =
			'Your session changed before the agent started. Return to this account and send the prompt again.';

		const submissionDelayMessage =
			'This request is still preparing. Wait for it to finish before trying again.';

		const submissionRecovery = (
			message: string | null,
			submissionId: string
		): ComposerRecovery => ({
			message,
			prompt: submittedPrompt,
			attachments: submittedAttachments,
			fileIds: submittedFileIds,
			reasoningEffort: submittedReasoningEffort,
			serviceTier: submittedServiceTier,
			selectedModel: submittedModel,
			continuationOfRunId: submittedContinuationOfRunId,
			autoSubmit: false,
			submissionId
		});

		const recoverSubmission = (message: string | null, { freshSubmission = false } = {}) => {
			const reusedSubmissionId =
				!selectedThreadId && recoveryScope === originatingRecoveryScope
					? threadSubmissionId
					: runSubmissionId;

			submissions.storeRecovery(
				submittedUserId,
				recoveryScope,
				submissionRecovery(message, freshSubmission ? crypto.randomUUID() : reusedSubmissionId)
			);
		};

		const clearSubmissionDelay = () => {
			submissions.clearRecovery(submittedUserId, recoveryScope);

			if (isSubmittedUserCurrent()) {
				setCurrentError((error) => (error === submissionDelayMessage ? null : error));
			}
		};

		const submissionTimeoutId = window.setTimeout(() => {
			if (
				latestSubmissionSequencesByRecoveryScope.get(submissionTrackingKey) !== submissionSequence
			) {
				return;
			}

			if (!selectedThreadId && isSubmittedUserCurrent()) captureThreadStart('workspace_timeout');
			recoverSubmission(submissionDelayMessage);
			submissions.finishSubmitting(submissionScope, submissionSequence);
			latestSubmissionSequencesByRecoveryScope.delete(submissionTrackingKey);
		}, submissionPreparationTimeoutMs);

		setPrompt('');
		setCurrentError(null);
		submissions.startSubmitting(submissionScope, submissionSequence);

		try {
			if (!selectedThreadId) {
				captureThreadStart('attempted');
				const resolution = await localApi.resolveWorkspacePath({ workspacePath });

				if (!isSubmissionCurrent()) return;

				if (resolution.repositoryKey !== submittedRepositoryKey) {
					const nextAttachments = await refreshDesktopProjectAttachments();

					if (!isSubmissionCurrent()) return;
					const canonicalAttachment = findCanonicalProjectAttachment(nextAttachments, resolution);

					if (!canonicalAttachment) {
						throw new Error('The repository changed and its project attachment is unavailable.');
					}

					workspacePath = canonicalAttachment.workspacePath;
					submittedRepositoryKey = canonicalAttachment.repositoryKey;
					setProjectSelection(workspacePath, null, true, true, submittedRepositoryKey);

					const nextSubmissionScope = `draft:${workspacePath}`;

					if (nextSubmissionScope !== submissionScope) {
						submissions.finishSubmitting(submissionScope, submissionSequence);
						latestSubmissionSequencesByRecoveryScope.delete(submissionTrackingKey);
						submissionScope = nextSubmissionScope;
						recoveryScope = nextSubmissionScope;
						submissionTrackingKey = getComposerRecoveryKey(submittedUserId, nextSubmissionScope);
						latestSubmissionSequencesByRecoveryScope.set(submissionTrackingKey, submissionSequence);
						submissions.startSubmitting(submissionScope, submissionSequence);
					}
				}
			}

			const threadId = selectedThreadId;

			if (!isSubmissionCurrent()) return;

			if (!isSubmittedUserCurrent()) {
				recoverSubmission(sessionChangedMessage);

				return;
			}

			launchedThreadId = threadId;
			clearSubmissionDelay();
			window.clearTimeout(submissionTimeoutId);
			const launchId = ++nextAgentLaunchId.current;
			agentLaunchId = launchId;

			const launch: PendingAgentLaunch = {
				launchId,
				previousRunId
			};

			if (runState?.startedAt) launch.previousStartedAt = runState.startedAt;

			if (threadId) {
				setPendingAgentLaunches((launches) => beginPendingAgentLaunch(launches, threadId, launch));
			}

			const clearLaunch = () => {
				if (!threadId) return;

				const nextPendingAgentLaunches = clearPendingAgentLaunch(
					pendingAgentLaunchesRef.current,
					threadId,
					launchId
				);

				if (nextPendingAgentLaunches !== pendingAgentLaunchesRef.current) {
					setPendingAgentLaunches(nextPendingAgentLaunches);
				}
			};

			await launchAgentRun({
				userId: submittedUserId,
				localApi,
				onError: (error) => {
					if (!isSubmissionCurrent() || !isSubmittedUserCurrent()) return;
					captureStartError(isServerRejection(error) ? error.status : undefined);
					clearLaunch();
					recoverSubmission(
						launchErrorMessage(error, model?.label ?? submittedModel, submittedServiceTier),
						{ freshSubmission: isServerRejection(error) }
					);
				},
				onStarted: (runId, createdThreadId) => {
					if (isSubmittedUserCurrent()) {
						void refreshDesktopProjectAttachments().catch(() => {});
					}

					if (!isSubmissionCurrent() || !isSubmittedUserCurrent()) return;
					launchedThreadId = createdThreadId;
					submissions.holdLaunchedPrompt(submittedUserId, `thread:${createdThreadId}`, {
						runId,
						recovery: submissionRecovery(null, crypto.randomUUID())
					});

					if (
						currentThreadIdRef.current !== selectedThreadId ||
						currentWorkspacePathRef.current !== workspacePath
					)
						return;

					if (!selectedThreadId) {
						artifactPanel.adoptDraft(createdThreadId);
						setPendingCreatedThreadId(createdThreadId);
						bumpProjectSelectionGeneration();
						setCurrentThreadId(createdThreadId);
						setDraftWorkspacePath(null);
					}

					composerAttachments.clear({ discard: false });

					if (composerContinuationOfRunIdRef.current === submittedContinuationOfRunId) {
						setComposerContinuationOfRunId(null);
						setAutoSubmitComposerContinuation(false);
					}
				},
				threadId: threadId ?? undefined,
				repositoryKey: threadId ? undefined : submittedRepositoryKey,
				prompt: submittedPrompt,
				fileIds: submittedFileIds,
				selectedModel: submittedModel,
				submissionId: runSubmissionId,
				reasoningEffort: submittedReasoningEffort,
				serviceTier: submittedServiceTier,
				workspacePath,
				continuationOfRunId: submittedContinuationOfRunId
			});
		} catch (error) {
			if (launchedThreadId && agentLaunchId !== null) {
				setPendingAgentLaunches(
					clearPendingAgentLaunch(pendingAgentLaunchesRef.current, launchedThreadId, agentLaunchId)
				);
			}

			if (!isSubmissionCurrent()) return;

			if (!isSubmittedUserCurrent()) {
				recoverSubmission(sessionChangedMessage);

				return;
			}

			captureStartError(isServerRejection(error) ? error.status : undefined);
			recoverSubmission(
				error instanceof Error
					? launchErrorMessage(error, model?.label ?? submittedModel, submittedServiceTier)
					: 'Failed to send prompt.'
			);
			void refreshDesktopProjectAttachments().catch(() => {});
		} finally {
			window.clearTimeout(submissionTimeoutId);
			submissions.finishSubmitting(submissionScope, submissionSequence);

			if (
				agentLaunchId === null &&
				latestSubmissionSequencesByRecoveryScope.get(submissionTrackingKey) === submissionSequence
			) {
				latestSubmissionSequencesByRecoveryScope.delete(submissionTrackingKey);
			}
		}
	}

	const runStateRef = useLatest(runState);
	const pendingAgentLaunchesRef = useLatest(pendingAgentLaunches);
	const composerContinuationOfRunIdRef = useLatest(composerContinuationOfRunId);
	const promptRef = useLatest(prompt);

	async function cancelRun() {
		if (!isStopAvailable) return;
		const expectedUserId = signedInUserIdRef.current;
		const expectedThreadId = currentThreadId;
		const expectedRunId = runState?.runId;

		if (!expectedThreadId || !expectedRunId) return;

		try {
			await convexClient.mutation(api.agentRuntime.requestCancellation, {
				runId: expectedRunId
			});
		} catch (error) {
			if (
				signedInUserIdRef.current !== expectedUserId ||
				currentThreadIdRef.current !== expectedThreadId ||
				runStateRef.current?.runId !== expectedRunId
			)
				return;
			setCurrentError(error instanceof Error ? error.message : 'Failed to stop run.');
		}
	}

	async function continueWorking() {
		if (
			!canContinueWorking ||
			!runState ||
			!currentThreadId ||
			!currentProjectPath ||
			!selectedModel ||
			!selectedReasoningEffort ||
			hasPendingAgentLaunch ||
			isSubmittingPrompt
		) {
			return;
		}

		if (!localApi) {
			setCurrentError(localServerRequiredMessage);

			return;
		}

		const threadId = currentThreadId;
		const userId = signedInUserIdRef.current;

		if (!userId) return;
		const previousRunId = runState.runId;
		const previousStartedAt = runState.startedAt;
		const launchId = ++nextAgentLaunchId.current;

		const launch: PendingAgentLaunch = {
			launchId,
			previousRunId,
			previousStartedAt
		};

		setPendingAgentLaunches((launches) => beginPendingAgentLaunch(launches, threadId, launch));

		const clearLaunch = () =>
			setPendingAgentLaunches((launches) => clearPendingAgentLaunch(launches, threadId, launchId));

		await launchAgentRun({
			userId,
			localApi,
			onError: (error) => {
				clearLaunch();

				if (signedInUserIdRef.current !== userId || currentThreadIdRef.current !== threadId) return;
				setCurrentError(error.message);
			},
			onStarted: () => {},
			threadId,
			prompt: '',
			fileIds: [],
			selectedModel,
			reasoningEffort: selectedReasoningEffort,
			serviceTier,
			submissionId: crypto.randomUUID(),
			workspacePath: currentProjectPath,
			continuationOfRunId: previousRunId
		});
	}

	const resetForSignedInUser = useEffectEvent((userId: string | null) => {
		const previousUserId = selectionUserId;
		const previousThreadId = currentThreadId;
		setSelectionUserId(userId);
		setHasResolvedInitialSelection(false);
		setCurrentWorkspacePath(null);
		setCurrentRepositoryKey(null);
		setCurrentThreadId(null);
		setDraftWorkspacePath(null);
		setPendingCreatedThreadId(null);
		setPendingAgentLaunches({});
		ensureSubscriptionAttemptedFor.current = null;
		lastSyncedComposerThreadId.current = null;
		bumpProjectSelectionGeneration();
		setPrompt('');
		setAnsweringAgentQuestion(false);
		setSelectedQuestionOptionId(null);
		setComposerContinuationOfRunId(null);
		setAutoSubmitComposerContinuation(false);
		composerAttachments.clear({
			discard: true,
			userId: previousUserId,
			threadId: previousThreadId
		});
		setCurrentError(null);
		setSelectedModel(modelCatalog?.defaultModelId);
		setSelectedReasoningEffort(undefined);
		setServiceTier('standard');
		setProjectPickerOpen(false);
		setProjectPickerReconnectWorkspacePath(null);
		setProjectPickerExpectedDisplayName(undefined);
		artifactPanel.reset();
	});

	useEffect(() => {
		if (selectionUserId === signedInUserId) return;
		resetForSignedInUser(signedInUserId);
	}, [signedInUserId, selectionUserId]);

	useEffect(() => {
		if (!pendingCreatedThreadId) return;

		const nextPendingCreatedThreadId = resolvePendingCreatedThreadId({
			pendingCreatedThreadId,
			threads
		});

		if (nextPendingCreatedThreadId !== pendingCreatedThreadId) {
			setPendingCreatedThreadId(nextPendingCreatedThreadId);
		}
	}, [pendingCreatedThreadId, threads]);

	const startPendingProjectLaunch = useEffectEvent(
		(workspacePath: string, client: LocalApi, userId: string) => {
			setPendingProjectLaunches((launches) => launches.slice(1));
			setProjectLaunchInFlight(true);
			setHasResolvedInitialSelection(true);
			setProjectPickerOpen(false);
			setSettingsOpen(false);
			setCurrentError(null);
			void openLaunchedProject(workspacePath, client, userId)
				.catch((error) => {
					if (signedInUserIdRef.current === userId) {
						setHasResolvedInitialSelection(false);
						setCurrentError(
							error instanceof Error ? error.message : 'Failed to open the requested project.'
						);
					}
				})
				.finally(() => {
					setProjectLaunchInFlight(false);
				});
		}
	);

	useEffect(() => {
		const workspacePath = pendingProjectLaunches[0];

		if (
			!workspacePath ||
			projectLaunchInFlight ||
			!authReady ||
			!localApi ||
			!signedInUserId ||
			!hasLoadedDesktopProjectAttachments
		) {
			return;
		}

		startPendingProjectLaunch(workspacePath, localApi, signedInUserId);
	}, [
		pendingProjectLaunches,
		projectLaunchInFlight,
		localApi,
		signedInUserId,
		authReady,
		hasLoadedDesktopProjectAttachments
	]);

	useEffect(() => {
		const thread = currentActiveThread;
		const threadId = thread?._id ?? null;

		if (threadId === lastSyncedComposerThreadId.current) return;
		lastSyncedComposerThreadId.current = threadId;
		setComposerContinuationOfRunId(null);
		setAutoSubmitComposerContinuation(false);

		if (!thread) return;
		setSelectedModel(thread.selectedModel);
		setSelectedReasoningEffort(thread.reasoningEffort);
		setServiceTier(thread.serviceTier ?? 'standard');
	}, [currentActiveThread]);

	useEffect(() => {
		if (!signedInUserId || !currentThreadId || !currentLifecycle?.run) return;

		submissions.settleLaunchedPrompt(
			signedInUserId,
			`thread:${currentThreadId}`,
			currentLifecycle.run,
			!isLifecycleInProgress(currentLifecycle.phase)
		);
	}, [signedInUserId, currentThreadId, currentLifecycle, submissions]);

	useEffect(() => {
		const userId = signedInUserId;
		const recoveryScope = getComposerScope(currentThreadId, currentProjectPath);

		if (!userId || !recoveryScope) return;
		const recoveryKey = getComposerRecoveryKey(userId, recoveryScope);
		const recovery = submissions.recovery(recoveryKey);

		if (!recovery) return;

		if (prompt !== '' && prompt !== recovery.prompt) return;

		if (prompt === '') setPrompt(recovery.prompt);

		if (recovery.attachments?.length) {
			composerAttachments.replace(
				mergeAttachments(composerAttachments.snapshot(), recovery.attachments)
			);
		}

		setComposerContinuationOfRunId(recovery.continuationOfRunId ?? null);
		setAutoSubmitComposerContinuation(
			recovery.autoSubmit === true && recovery.continuationOfRunId !== undefined
		);

		setCurrentError(recovery.message);
		submissions.restoreRecovery(recoveryKey, recovery);
	}, [
		signedInUserId,
		currentThreadId,
		currentProjectPath,
		prompt,
		composerAttachments,
		submissions
	]);

	const submitRestoredContinuation = useEffectEvent(() => {
		void submitPrompt();
	});

	useEffect(() => {
		if (
			!autoSubmitComposerContinuation ||
			!composerContinuationOfRunId ||
			!canSend ||
			pendingAgentQuestion ||
			!localApi ||
			(!prompt.trim() && composerAttachments.items.length === 0) ||
			composerAttachments.items.some((attachment) => attachment.status !== 'ready')
		) {
			return;
		}

		setAutoSubmitComposerContinuation(false);
		submitRestoredContinuation();
	}, [
		autoSubmitComposerContinuation,
		composerContinuationOfRunId,
		canSend,
		pendingAgentQuestion,
		localApi,
		prompt,
		composerAttachments
	]);

	const adoptInitialDraftSelection = useEffectEvent((workspacePath: string | null) => {
		setHasResolvedInitialSelection(true);

		if (!workspacePath) return;
		const selectionGeneration = setProjectSelection(workspacePath, null, true, true);
		void verifyProject(workspacePath).catch((error) => {
			if (selectionGeneration === projectSelectionGeneration.current) {
				setCurrentError(error instanceof Error ? error.message : 'Failed to attach project.');
			}
		});
		void focusCreateThreadComposer();
	});

	useEffect(() => {
		const selection = resolveInitialDraftSelection({
			hasResolvedInitialSelection,
			initialProjectLaunchResolved,
			hasPendingProjectLaunches: pendingProjectLaunches.length > 0,
			projectLaunchInFlight,
			hasLoadedProjects: hasLoadedDesktopProjectAttachments,
			signedInUserId,
			projects
		});

		if (!selection) return;
		adoptInitialDraftSelection(selection.workspacePath);
	}, [
		hasResolvedInitialSelection,
		initialProjectLaunchResolved,
		pendingProjectLaunches.length,
		projectLaunchInFlight,
		hasLoadedDesktopProjectAttachments,
		signedInUserId,
		projects
	]);

	const syncWorkspaceToThread = useEffectEvent((threadProject: ProjectState) => {
		setProjectSelection(
			threadProject.workspacePath,
			currentThreadId,
			draftWorkspacePath === threadProject.workspacePath,
			true
		);
	});

	useEffect(() => {
		const activeThreadSummary = currentThreadId ? findThreadById(threads, currentThreadId) : null;

		const threadProject =
			currentProject?.repositoryKey === activeThreadSummary?.repositoryKey
				? currentProject
				: findProjectByRepositoryKey(projects, activeThreadSummary?.repositoryKey);

		if (threadProject && threadProject.workspacePath !== currentWorkspacePath) {
			syncWorkspaceToThread(threadProject);
		}
	}, [
		threads,
		currentProject,
		currentThreadId,
		currentWorkspacePath,
		projects,
		draftWorkspacePath
	]);

	const selectProjectThread = useEffectEvent(
		(workspacePath: string, nextThreadId: Id<'threadRecords'> | null) => {
			setProjectSelection(workspacePath, nextThreadId, draftWorkspacePath === workspacePath, true);
		}
	);

	useEffect(() => {
		const currentThreads = currentProjectThreads;

		if (!hasResolvedInitialSelection || !currentWorkspacePath) return;

		const nextThreadId = resolveProjectThreadSelection({
			threads: currentThreads,
			currentThreadId,
			currentWorkspacePath,
			draftWorkspacePath
		});

		if (nextThreadId === currentThreadId) return;
		selectProjectThread(currentWorkspacePath, nextThreadId);
	}, [
		currentProjectThreads,
		hasResolvedInitialSelection,
		currentWorkspacePath,
		currentThreadId,
		draftWorkspacePath
	]);

	useEffect(() => {
		let nextPendingAgentLaunches = pendingAgentLaunches;

		if (currentThreadId && runState?.runId) {
			nextPendingAgentLaunches = resolvePendingAgentLaunch(
				nextPendingAgentLaunches,
				currentThreadId,
				runState.runId,
				runState.startedAt
			);
		}

		if (nextPendingAgentLaunches !== pendingAgentLaunches) {
			setPendingAgentLaunches(nextPendingAgentLaunches);
		}
	}, [currentThreadId, runState, pendingAgentLaunches]);

	useEffect(() => {
		const media = matchMedia('(max-width: 767px)');
		setSidebarOpen(!media.matches);
		setViewportWidth(window.innerWidth);
		const updateViewportWidth = () => setViewportWidth(window.innerWidth);
		window.addEventListener('resize', updateViewportWidth);

		return () => window.removeEventListener('resize', updateViewportWidth);
	}, []);

	useEffect(() => {
		if (catalog.status !== 'loading' && catalog.status !== 'retrying') return;

		const request = new AbortController();
		const { signal } = request;

		async function load() {
			try {
				const value = await runtime.fetchGatewayModelCatalog(signal);

				if (!signal.aborted) setCatalog({ status: 'loaded', value });
			} catch {
				if (!signal.aborted) setCatalog({ status: 'failed' });
			}
		}

		void load();

		return () => request.abort();
	}, [catalog.status, runtime]);

	const watchProjectLaunches = useEffectEvent(() => {
		const bridge = window.sprocketDesktopBridge;

		const unsubscribe = bridge?.onWorkspaceLaunch
			? bridge.onWorkspaceLaunch(() => {
					void takeDesktopProjectLaunches();
				})
			: undefined;

		const workspacePath = readWorkspaceLaunchFromHash();

		if (workspacePath) {
			queueProjectLaunch(workspacePath);
			clearLaunchHash();
		}

		if (bridge?.takeWorkspaceLaunch) {
			void takeDesktopProjectLaunches().finally(() => setInitialProjectLaunchResolved(true));
		} else {
			setInitialProjectLaunchResolved(true);
		}

		return unsubscribe;
	});

	useEffect(() => watchProjectLaunches(), []);

	async function focusSidebarControl(open: boolean) {
		await Promise.resolve();
		document
			.querySelector<HTMLButtonElement>(
				open ? '.inbox-sidebar-host button' : '.inbox-floating-controls button'
			)
			?.focus();
	}

	async function openSidebar() {
		setSidebarOpen(true);
		await focusSidebarControl(true);
	}

	async function closeSidebar() {
		setSidebarOpen(false);
		await focusSidebarControl(false);
	}

	function openSettings(page: SettingsPage = 'general') {
		setSettingsPage(page);
		setSettingsOpen(true);
	}

	async function openSettingsFromFloatingControls() {
		openSettings();

		if (viewportWidth < 768) setSidebarOpen(true);
		await focusSidebarControl(true);
	}

	async function leaveSettings() {
		setSettingsOpen(false);
		setSettingsPage('general');
		await focusSidebarControl(sidebarOpen);
	}

	if (localConnection.status === 'loading') {
		return (
			<CalmCentered
				title="Connecting to Sprocket…"
				description="Looking for a running Sprocket server on this machine."
				busy={true}
			/>
		);
	}

	if (localConnection.status === 'failed') {
		return <CalmCentered title="Connect to Sprocket" description={localConnection.error.message} />;
	}

	if (!shellReady) {
		return (
			<div className="bg-background h-dvh overflow-hidden">
				<AuthGate
					authState={{
						isLoading:
							!auth.isReady ||
							auth.isLoading ||
							nativeAuthLoading ||
							retryPending ||
							(isSignedIn && convexAuth.isLoading),
						isConfigured: auth.isConfigured,
						isAuthenticated: isSignedIn,
						connectionFailed: authGateBlocked,
						error: auth.error
					}}
					overlayOpen={auth.isWaitingForBrowserSignIn}
					onSignIn={() => void signIn()}
					onSignOut={() => void signOut()}
					onRetry={() => void (nativeSignInRequired ? signIn() : retryConvexAuthentication())}
					retryLabel={nativeSignInRequired ? 'Finish sign-in' : 'Retry'}
					onSignUp={() => void signUp()}
				/>
				<BrowserSignInOverlay
					open={auth.isWaitingForBrowserSignIn}
					signInUrl={auth.browserSignInUrl}
					error={auth.error}
					onCancel={cancelDesktopSignIn}
					onClearOpenError={clearDesktopSignInOpenError}
				/>
			</div>
		);
	}

	return (
		<div className="relative h-dvh overflow-hidden">
			<div
				className={cn(
					'app-workspace-shell inbox-layout',
					!sidebarVisible && 'sidebar-hidden',
					settingsOpen && 'settings-open'
				)}
				inert={fullscreenArtifact ? true : undefined}
			>
				{sidebarOpen && (
					<button
						className="inbox-sidebar-backdrop fixed inset-0 z-[140] bg-black/40 md:hidden"
						type="button"
						aria-label="Close sidebar"
						onClick={() => void closeSidebar()}
					/>
				)}
				<div className="inbox-sidebar-host" inert={!sidebarVisible}>
					{settingsOpen ? (
						<SettingsSidebar
							activePage={settingsPage}
							theme={workspaceTheme}
							onThemeChange={(theme) => void handleThemeChange(theme)}
							onBack={() => void leaveSettings()}
							onNavigate={(nextPage) => {
								setSettingsPage(nextPage);

								if (matchMedia('(max-width: 767px)').matches) void closeSidebar();
							}}
						/>
					) : (
						<InboxSidebarContainer
							signedInUserId={signedInUserId}
							localApi={localApi}
							pullRequestRefresher={inboxEnabled ? pullRequestRefresher : null}
							repositoryKeys={inboxProjectKeys}
							sections={inbox.sections}
							resultScope={inbox.resultScope}
							readPausedRows={sidebarOpen ? undefined : inbox.readPausedRows}
							projects={inboxProjects}
							models={modelCatalog?.models ?? []}
							selectedProjects={projectFilter}
							currentThreadId={currentThreadId}
							openSections={openInboxSections}
							onOpenSectionsChange={setOpenInboxSections}
							search={threadSearch}
							onSearchChange={setThreadSearch}
							mutationsEnabled={inboxEnabled}
							theme={workspaceTheme}
							onThemeChange={(theme) => void handleThemeChange(theme)}
							onClose={() => void closeSidebar()}
							onFilter={handleProjectFilter}
							onSelect={selectInboxThread}
							onNew={startThreadDraft}
							onAddProject={() => openProjectPicker('add')}
							onRemoveProject={localApi ? removeProject : undefined}
							onSettings={() => openSettings()}
							onChange={changeInboxState}
							onSnooze={async (thread, wakeAt) => {
								await snoozeThreadRecord({ threadId: thread._id, wakeAt });
							}}
							onWake={async (thread) => {
								await wakeThreadRecord({ threadId: thread._id });
							}}
							onRename={async (thread, title) => {
								await renameThreadRecord({ threadId: thread._id, title });
							}}
							onRegenerateTitle={async (thread) => {
								if (!localApi || !signedInUserId) {
									throw new Error('Connect to Sprocket on your machine to regenerate titles.');
								}

								await localApi.regenerateThreadTitle({
									userId: signedInUserId,
									threadId: thread._id
								});
							}}
							onMove={async (thread, project) => {
								await moveThreadRecord({
									threadId: thread._id,
									repositoryKey: project.repositoryKey
								});
							}}
							onDelete={async (thread) => {
								await deleteThreadRecord({ threadId: thread._id });
							}}
						/>
					)}
				</div>

				{!sidebarVisible && (
					<div className="inbox-floating-controls">
						<button
							className="inbox-icon touch-target"
							type="button"
							aria-label="Open sidebar"
							title="Open sidebar"
							onClick={() => void openSidebar()}
						>
							<img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className="size-6" />
						</button>
						<button
							className="inbox-icon touch-target"
							type="button"
							aria-label="Settings"
							title="Settings"
							data-ph-capture-attribute-action="open_settings"
							onClick={() => void openSettingsFromFloatingControls()}
						>
							<Settings size={16} />
						</button>
					</div>
				)}

				<main
					className={cn(
						'relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden',
						settingsOpen && !sidebarVisible && 'pl-14'
					)}
					inert={sidebarOpen && viewportWidth < 768}
				>
					{settingsOpen ? (
						settingsPage === 'general' ? (
							<SettingsGeneral
								modelCatalog={modelCatalog}
								enabledProviders={modelProviders}
								recentModelIds={recentModelIds}
								onOpenProviderSettings={() => openSettings('providers')}
							/>
						) : settingsPage === 'aiUsage' ? (
							<SettingsAiUsage modelCatalog={modelCatalog} />
						) : settingsPage === 'providers' ? (
							<SettingsProviders onRemove={removeProvider}>
								{signedInUserId && (
									<SettingsCredentials
										userId={signedInUserId}
										localApi={localApi}
										apiKeysSaved={apiKeysSaved}
										azureSaved={savedProviders?.azure === true}
										models={modelCatalog?.models ?? []}
										claudeTokenSaved={claudeTokenSaved}
										claudeCodeStatus={claudeCode.status}
										claudeCodeStatusError={claudeCode.error}
										museStatus={muse.status}
										museStatusError={muse.error}
										grokStatus={grokStatus}
										grokLoading={grokStatusResource.status === 'loading'}
										grokStatusError={grokStatusError}
										chatGptStatus={chatGptStatus}
										chatGptLoading={chatGptStatusResource.status === 'loading'}
										chatGptStatusError={chatGptStatusError}
										loading={providerConfiguration.status === 'loading'}
										loadError={providerConfigurationError}
										onChatGptStatusChange={setChatGptStatus}
										onClaudeCodeStatusChange={claudeCode.update}
										onMuseStatusChange={muse.update}
										onGrokStatusChange={setGrokStatus}
										onConfigurationChange={handleProviderConfigurationChange}
										onProviderConnected={(provider) =>
											void enableProvider({ provider }).catch(() => {})
										}
										onProviderRemoved={(provider) =>
											void removeProviderFromOrder({ provider }).catch(() => {})
										}
									/>
								)}
							</SettingsProviders>
						) : settingsPage === 'payments' ? (
							<SettingsPayments onOpenThread={openPurchaseThread} />
						) : settingsPage === 'versionControl' ? (
							<SettingsVersionControl />
						) : settingsPage === 'connectors' && signedInUserId ? (
							<SettingsConnectors userId={signedInUserId} localApi={localApi} />
						) : (
							<SettingsAccount
								user={auth.user}
								error={auth.error}
								onSignOut={() => void signOut()}
							/>
						)
					) : (
						<MarkdownFileLinksContext value={markdownFileLinks}>
							<SidePanel
								key={artifactPanel.layoutKey}
								panel={artifactPanel}
								workspacePath={localApi ? currentProject?.workspacePath : undefined}
								threadCwd={threadCwd}
								artifacts={artifactList.artifacts}
								artifactContents={artifactContents}
								onDeleteArtifact={deleteArtifact}
								browserApi={localApi}
								browserSession={currentThreadId}
								filesApi={localApi}
								loading={artifactList.loading}
								error={artifactList.error}
								onOpenFullscreen={(key) => {
									setArtifactFullscreenRequest(requestArtifactFullscreen());
									artifactPanel.setFullscreenKey(key);
								}}
								transcript={
									<>
										{currentThreadId && (
											<ThreadTranscript
												key={currentThreadId}
												store={transcript}
												activeRunId={
													currentLifecycle
														? isLifecycleInProgress(currentLifecycle.phase)
															? (runState?.runId ?? null)
															: null
														: undefined
												}
												project={currentProject}
												cwd={threadCwd}
												artifacts={artifactList.artifacts}
												onOpenArtifact={(artifactId) => artifactPanel.openArtifact(artifactId)}
												loadingOlder={transcript.loadingOlder}
												nextBefore={transcript.nextBefore ?? undefined}
												emptyStateMessage={
													transcript.threadId !== currentThreadId ||
													transcript.history === 'loading' ||
													currentLifecycle == null ||
													isLifecycleInProgress(currentLifecycle.phase)
														? ''
														: transcript.history === 'downloading'
															? 'Loading conversation history...'
															: currentProject
																? 'Start a thread and ask Sprocket to inspect code, edit files, or run project commands.'
																: 'Add a project to begin.'
												}
												onLoadOlder={() => void transcript.loadOlder()}
												loadAttachment={loadTranscriptAttachment}
												renderRunFooter={(runId) => (
													<RunUsageFooter
														runId={convexId<'runs'>().parse(runId)}
														modelCatalog={modelCatalog}
													/>
												)}
											/>
										)}

										<div className={!currentThreadId ? 'create-thread-screen' : 'shrink-0'}>
											{!currentThreadId && (
												<>
													<CreateThreadHeading
														projects={projects}
														workspacePath={currentWorkspacePath}
														onProject={startThreadDraftForProject}
														onAddProject={() => openProjectPicker('add')}
														onRemoveProject={localApi ? removeProject : undefined}
													/>
													{currentProject?.localAttachmentAvailability === 'unavailable' && (
														<p className="create-thread-message">
															Project not connected here.{' '}
															<button
																type="button"
																onClick={() => {
																	if (currentWorkspacePath) reconnectProject(currentWorkspacePath);
																}}
															>
																Connect a local folder
															</button>{' '}
															to start local work.
														</p>
													)}
												</>
											)}

											{catalog.status === 'loading' ? (
												<div className="text-muted-foreground mb-3 text-sm">Loading models…</div>
											) : null}

											<div
												ref={setCreateThreadComposerElement}
												className={!currentThreadId ? 'create-thread-composer' : ''}
											>
												<PromptComposer
													notices={
														<>
															<PurchaseApprovals purchases={pendingApprovals} />
															{sprocketUsage?.available === false ? (
																<SpikonadoUnavailableNotice
																	message={sprocketUsage.message}
																	onOpenProviderSettings={() => openSettings('providers')}
																/>
															) : null}
															<ConversationNotices
																key={currentThreadId}
																error={conversationError}
																authError={
																	auth.error
																		? {
																				message: auth.error,
																				retrying: retryingSession,
																				onRetry: () => void handleRetrySessionRefresh()
																			}
																		: null
																}
																runError={runError}
																reconnecting={Boolean(
																	currentThreadId &&
																	transcript.threadId === currentThreadId &&
																	transcript.stale
																)}
																syncing={Boolean(
																	currentThreadId &&
																	transcript.threadId === currentThreadId &&
																	transcript.history === 'downloading'
																)}
																catalogError={
																	catalog.status === 'failed' || catalog.status === 'retrying'
																}
																catalogLoading={catalog.status === 'retrying'}
																onRetryCatalog={() => setCatalog({ status: 'retrying' })}
																onOpenProviderSettings={() => openSettings('providers')}
															/>
														</>
													}
													prompt={prompt}
													onPromptChange={setPrompt}
													attachments={composerAttachments.items}
													onAttachFiles={(files) => composerAttachments.add(files)}
													onRemoveAttachment={(localId) => composerAttachments.remove(localId)}
													modelCatalog={modelCatalog}
													enabledProviders={modelProviders}
													recentModelIds={recentModelIds}
													onOpenProviderSettings={() => openSettings('providers')}
													selectedModel={selectedModel}
													onSelectedModelChange={setSelectedModel}
													selectedReasoningEffort={selectedReasoningEffort}
													onSelectedReasoningEffortChange={setSelectedReasoningEffort}
													serviceTier={serviceTier}
													onServiceTierChange={setServiceTier}
													pendingQuestion={pendingAgentQuestion}
													runEnded={runEnded}
													showContinueWorking={canContinueWorking}
													onContinueWorking={() => void continueWorking()}
													browserSession={
														currentThreadId && signedInUserId && localApi && authReady
															? {
																	api: localApi,
																	scope: { userId: signedInUserId, threadId: currentThreadId },
																	browserVisible: artifactPanel.isBrowserVisible,
																	onOpenBrowser: () => artifactPanel.openBrowser()
																}
															: null
													}
													runningCommands={
														currentThreadId && signedInUserId && localApi && authReady
															? {
																	api: localApi,
																	scope: { userId: signedInUserId, threadId: currentThreadId }
																}
															: null
													}
													usageThreadId={currentThreadId}
													selectedQuestionOptionId={selectedQuestionOptionId}
													onSelectedQuestionOptionIdChange={setSelectedQuestionOptionId}
													onAnswerQuestion={(optionId) =>
														void settleAgentQuestion('answer', optionId)
													}
													questionConnectorSetup={
														signedInUserId ? { userId: signedInUserId, localApi } : null
													}
													questionImageScope={questionImageScope}
													canSend={canSend}
													restoredDraft={Boolean(
														currentRecoveredSubmission &&
														currentRecoveredSubmission.prompt === prompt.trim() &&
														(currentError || runError)
													)}
													submitting={
														hasPendingAgentLaunch
															? 'agentLaunch'
															: isSubmittingPrompt || answeringAgentQuestion
																? 'request'
																: null
													}
													isRunning={!hasPendingAgentLaunch && isStopAvailable}
													isWorking={!hasPendingAgentLaunch && isRunInProgress && !runEnded}
													projectSkills={composerProjectSkills}
													projectPaths={composerProjectPaths}
													onSubmit={() => void submitPrompt()}
													onCancel={() => void cancelRun()}
													onSkipQuestion={() => void settleAgentQuestion('skip')}
												/>
												{threadHint && (
													<p role="status" className="create-thread-message">
														{threadHint}
													</p>
												)}
											</div>
										</div>
									</>
								}
							/>
						</MarkdownFileLinksContext>
					)}
				</main>
			</div>

			<MarkdownFileLinksContext value={markdownFileLinks}>
				{fullscreenArtifact && artifactFullscreenRequest && (
					<ArtifactScreenFullscreen
						workspacePath={localApi ? currentProject?.workspacePath : undefined}
						artifact={fullscreenArtifact}
						content={artifactContents.get(fullscreenArtifact.key) ?? { status: 'loading' }}
						fullscreenRequest={artifactFullscreenRequest}
						onClose={() => artifactPanel.setFullscreenKey(null)}
					/>
				)}
			</MarkdownFileLinksContext>

			{localApi && projectPickerOpen && (
				<ProjectPicker
					open={projectPickerOpen}
					localApi={localApi}
					userId={signedInUserId ?? null}
					mode={projectPickerMode}
					expectedDisplayName={projectPickerExpectedDisplayName}
					recentProjectPaths={recentProjectDirectories}
					onRemoveProject={removeProject}
					onClose={() => {
						setProjectPickerOpen(false);
						setProjectPickerReconnectWorkspacePath(null);
						setProjectPickerExpectedDisplayName(undefined);
					}}
					onSelect={async (selection) => {
						try {
							await handleProjectSelected(selection);
						} catch {
							await refreshDesktopProjectAttachments();
						}
					}}
				/>
			)}
		</div>
	);
}
