import { createClient, type User } from '@workos-inc/authkit-js';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import { usesLoopbackBrowserAuth } from '../../../desktop/local-config.mjs';
import { ensureLocalSession, resolveLocalApiBaseUrl } from '$lib/local/client';
import { localSocket } from '$lib/local/socket';
import { isServerRejection } from '$lib/local/transport';
import type { SubscriptionHandlers } from '$lib/types/sprocket';
import { createStore, selectStore } from './store';

export type AuthUser = Pick<
	User,
	'id' | 'email' | 'firstName' | 'lastName' | 'profilePictureUrl'
> & {
	signupToken?: string;
};

type AuthStatus = {
	isLoading: boolean;
	isReady: boolean;
	isConfigured: boolean;
	isWaitingForBrowserSignIn: boolean;
	browserSignInUrl: string | null;
	user: AuthUser | null;
	nativeSession: 'notRequired' | 'loading' | 'ready' | 'mismatch' | 'unavailable';
	error: string | null;
};

const initialState: AuthStatus = {
	isLoading: true,
	isReady: false,
	isConfigured: true,
	isWaitingForBrowserSignIn: false,
	browserSignInUrl: null,
	user: null,
	nativeSession: 'notRequired',
	error: null
};

export const authState = createStore<AuthStatus>(initialState);

export const convexAuthUserId = selectStore(authState, (state) => state.user?.id ?? null);

export const convexAuthLoading = selectStore(
	authState,
	(state) => !state.isReady || state.isLoading
);

export const convexAuthRetryVersion = createStore(0);

export const convexAuthRetryPending = createStore(false);

type AuthClient = Pick<
	Awaited<ReturnType<typeof createClient>>,
	'getUser' | 'getAccessToken' | 'signIn' | 'signUp' | 'signOut' | 'getSignInUrl' | 'getSignUpUrl'
>;

type AuthBootstrapClient = {
	query: (
		query: typeof api.authBootstrap.getClientConfig,
		args: Record<string, never>
	) => Promise<{ workosClientId: string }>;
};

type AuthFlow = 'signIn' | 'signUp';

type DesktopSignInAttempt = {
	abort: AbortController;
	loginId: string | null;
};

type NativeTokenOutcome =
	| { kind: 'session'; accessToken: string; user: AuthUser }
	| { kind: 'signedOut' }
	| { kind: 'transient'; error: string }
	| { kind: 'unauthorized'; error: string }
	| { kind: 'mismatch'; error: string }
	| { kind: 'error'; error: string }
	| { kind: 'stale' };

const DESKTOP_LOGIN_POLL_INTERVAL_MS = 1_500;

const DESKTOP_LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;

const DESKTOP_LOGIN_REQUEST_TIMEOUT_MS = 15_000;

const TRANSIENT_AUTH_ERROR = "Couldn't reach the sign-in service right now.";

const SESSION_REFRESH_ERROR = "Couldn't refresh your session.";

const AUTH_RETRY_INITIAL_DELAY_MS = 1_000;

const AUTH_RETRY_MAX_DELAY_MS = 15_000;

const ACCOUNT_BINDING_ERROR =
	'This device is signed in with a different account. Sign out, then sign in with the same account.';

export type AuthRuntime = {
	createAuthKitClient: (...args: Parameters<typeof createClient>) => Promise<AuthClient>;
	resolveLocalApiBaseUrl: () => string | null;
	ensureLocalSession: (baseUrl: string) => Promise<void>;
	/** Delivers an event on subscribe and after each sign-in or sign-out on the machine. */
	watchAuthChanges: (baseUrl: string, handlers: SubscriptionHandlers<number>) => Promise<void>;
};

const productionAuthRuntime: AuthRuntime = {
	createAuthKitClient: createClient,
	resolveLocalApiBaseUrl,
	ensureLocalSession,
	watchAuthChanges: (baseUrl, handlers) =>
		localSocket(baseUrl).subscribe({ kind: 'authChanges' }, z.number(), handlers)
};

let authRuntime: AuthRuntime = productionAuthRuntime;

let machineAuthEnabled = false;

export function setAuthRuntime(nextRuntime: AuthRuntime) {
	authRuntime = nextRuntime;
}

function currentWindow() {
	return globalThis.window ?? null;
}

let authClientPromise: Promise<AuthClient | null> | null = null;

let authConfigPromise: Promise<{ workosClientId: string }> | null = null;

let bootstrapClient: AuthBootstrapClient | null = null;

let isSigningOut = false;

let desktopSignInAttempt: DesktopSignInAttempt | null = null;

let authGeneration = 0;

let nativeAuthWatch: AbortController | null = null;

let nativeSessionRetryTimer: ReturnType<typeof setTimeout> | null = null;

let nativeTokenInflight: {
	generation: number;
	forceRefreshToken: boolean;
	promise: Promise<NativeTokenOutcome>;
} | null = null;

export function resetAuthRuntime() {
	nativeAuthWatch?.abort();
	nativeAuthWatch = null;
	clearNativeSessionRetry();
	desktopSignInAttempt?.abort.abort();
	desktopSignInAttempt = null;
	authClientPromise = null;
	authConfigPromise = null;
	bootstrapClient = null;
	isSigningOut = false;
	authGeneration = 0;
	nativeTokenInflight = null;
	authRuntime = productionAuthRuntime;
	machineAuthEnabled = false;
	convexAuthRetryVersion.set(0);
	convexAuthRetryPending.set(false);
	authState.set(initialState);
}

const errorMessagePayloadSchema = z.object({ error: z.string().optional() });

const desktopLoginStartSchema = z.object({ authorizationUrl: z.url(), loginId: z.string() });

const nativeAuthUserSchema = z.object({
	id: z.string(),
	email: z.email(),
	firstName: z.string().nullable().optional(),
	lastName: z.string().nullable().optional(),
	profilePictureUrl: z.string().nullable().optional()
});

const nativeSessionTokenSchema = z
	.object({
		accessToken: z.string(),
		signupToken: z.uuidv4().optional().catch(undefined),
		user: nativeAuthUserSchema
	})
	.nullable();

const desktopLoginResultSchema = z.discriminatedUnion('status', [
	z.object({ status: z.literal('signedOut') }),
	z.object({ status: z.literal('pending') }),
	z.object({
		status: z.literal('authenticated'),
		user: z.object({ id: z.string(), email: z.email() })
	}),
	z.object({ status: z.literal('unavailable'), error: z.string() }),
	z.object({ status: z.literal('failed'), error: z.string() })
]);

function toAuthUser(user: {
	id: string;
	email: string;
	firstName?: string | null;
	lastName?: string | null;
	profilePictureUrl?: string | null;
}): AuthUser {
	return {
		id: user.id,
		email: user.email,
		firstName: user.firstName ?? null,
		lastName: user.lastName ?? null,
		profilePictureUrl: user.profilePictureUrl ?? null
	};
}

function signedOutState(overrides: Partial<AuthStatus> = {}): AuthStatus {
	return {
		isLoading: false,
		isReady: true,
		isConfigured: true,
		isWaitingForBrowserSignIn: false,
		browserSignInUrl: null,
		user: null,
		nativeSession: 'notRequired',
		error: null,
		...overrides
	};
}

function isTransientHttpStatus(status: number) {
	return (
		status === 408 ||
		status === 429 ||
		status === 500 ||
		status === 502 ||
		status === 503 ||
		status === 504
	);
}

function isMachineApp() {
	return Boolean(machineAuthEnabled || getDesktopBridge() || isLoopbackBrowserApp());
}

function isRemoteMachineApp() {
	return machineAuthEnabled && !getDesktopBridge() && !isLoopbackBrowserApp();
}

function invalidateAuthGeneration() {
	clearNativeSessionRetry();
	authGeneration += 1;
	nativeTokenInflight = null;
	settleSupersededOperations();
}

function settleSupersededOperations() {
	convexAuthRetryPending.set(false);
	authState.update((current) => (current.isLoading ? { ...current, isLoading: false } : current));
}

function reinstallConvexAuth() {
	convexAuthRetryVersion.update((version) => version + 1);
}

function authRetryDelayMs(attempt: number) {
	return Math.min(AUTH_RETRY_INITIAL_DELAY_MS * 2 ** attempt, AUTH_RETRY_MAX_DELAY_MS);
}

function clearNativeSessionRetry() {
	if (nativeSessionRetryTimer !== null) {
		clearTimeout(nativeSessionRetryTimer);
		nativeSessionRetryTimer = null;
	}
}

function getAuthBootstrapClient() {
	if (bootstrapClient) {
		return bootstrapClient;
	}

	throw new Error('Auth bootstrap is not initialized.');
}

async function getAuthConfig() {
	if (authConfigPromise) {
		return await authConfigPromise;
	}

	authConfigPromise = getAuthBootstrapClient().query(api.authBootstrap.getClientConfig, {});

	try {
		return await authConfigPromise;
	} catch (error) {
		authConfigPromise = null;
		throw error;
	}
}

async function getClientId() {
	const config = await getAuthConfig();

	return config.workosClientId?.trim() || undefined;
}

function getDesktopBridge() {
	const appWindow = currentWindow();

	if (!appWindow) {
		return null;
	}

	const bridge = appWindow.sprocketDesktopBridge;

	if (!bridge?.openExternal || !bridge.focusWindow) {
		return null;
	}

	return bridge;
}

function isLoopbackBrowserApp() {
	const appWindow = currentWindow();

	if (!appWindow) {
		return false;
	}

	return usesLoopbackBrowserAuth(appWindow.location.hostname, false);
}

async function establishLocalSession() {
	const baseUrl = authRuntime.resolveLocalApiBaseUrl();

	if (!baseUrl) {
		throw new Error('Unable to resolve the Sprocket server URL.');
	}

	await authRuntime.ensureLocalSession(baseUrl);
}

async function getAuthClient() {
	if (!currentWindow()) {
		return null;
	}

	if (authClientPromise) {
		return await authClientPromise;
	}

	authClientPromise = (async () => {
		const clientId = await getClientId();

		if (!clientId) {
			authState.set(signedOutState({ isConfigured: false }));

			return null;
		}

		let client: AuthClient | null = null;

		try {
			client = await authRuntime.createAuthKitClient(clientId, {
				redirectUri: `${currentWindow()?.location.origin}/callback`,
				onRedirectCallback: () => {
					window.location.replace('/');
				},
				onRefresh: () => {
					const sdkUser = client?.getUser() ?? null;
					authState.update((current) => ({
						...current,
						user: sdkUser ? toAuthUser(sdkUser) : null,
						error: null
					}));
				},
				onRefreshFailure: () => {
					// authkit-js already keeps the stored session on transient
					// refresh failures and clears it only for terminal ones.
					const sdkUser = client?.getUser() ?? null;
					authState.update((current) => ({
						...current,
						user: sdkUser ? toAuthUser(sdkUser) : null,
						error:
							current.user && !sdkUser && !isSigningOut
								? 'Session refresh failed. Sign in again.'
								: current.error
					}));
				}
			});

			const user = client.getUser();
			authState.set({
				isLoading: false,
				isReady: true,
				isConfigured: true,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				user: user ? toAuthUser(user) : null,
				nativeSession: authState.getSnapshot().nativeSession,
				error: null
			});

			return client;
		} catch (error) {
			authClientPromise = null;
			throw error;
		}
	})();

	return await authClientPromise;
}

export async function initializeAuth(
	convexClient: AuthBootstrapClient,
	options: { machine?: boolean } = {}
) {
	machineAuthEnabled = options.machine === true;
	bootstrapClient = convexClient;
	const generation = authGeneration;
	const previous = authState.getSnapshot();
	authState.set({
		...previous,
		isLoading: true,
		nativeSession: isMachineApp() && !previous.user ? 'loading' : previous.nativeSession
	});

	try {
		if (isMachineApp()) {
			if (isRemoteMachineApp() && currentWindow()?.location.protocol !== 'https:') {
				throw new Error('Remote Sprocket access requires HTTPS.');
			}

			await initializeInstalledAuth(generation);

			return;
		}

		await initializeHostedAuth();
	} catch (error) {
		if (generation !== authGeneration) {
			return;
		}

		authState.update((current) => ({
			...current,
			isLoading: false,
			isReady: true,
			isWaitingForBrowserSignIn: false,
			browserSignInUrl: null,
			nativeSession: current.nativeSession === 'loading' ? 'unavailable' : current.nativeSession,
			error: error instanceof Error ? error.message : "Couldn't check your sign-in status."
		}));
	}
}

function watchNativeAuthentication() {
	const baseUrl = authRuntime.resolveLocalApiBaseUrl();

	if (nativeAuthWatch || !baseUrl) return;
	const watch = new AbortController();
	nativeAuthWatch = watch;

	const onChange = () => {
		if (nativeAuthWatch !== watch || isSigningOut) return;
		invalidateAuthGeneration();
		const generation = authGeneration;
		void initializeInstalledAuth(generation);
	};

	void authRuntime.watchAuthChanges(baseUrl, {
		signal: watch.signal,
		onEvent: onChange,
		onError: (error) => {
			if (!isServerRejection(error)) return;
			watch.abort();

			if (nativeAuthWatch === watch) nativeAuthWatch = null;
		}
	});
}

async function initializeHostedAuth() {
	const client = await getAuthClient();
	const user = client?.getUser() ?? null;
	authState.update((current) => {
		if (!current.isConfigured) {
			return {
				...current,
				isLoading: false,
				isReady: true
			};
		}

		return {
			isLoading: false,
			isReady: true,
			isConfigured: true,
			isWaitingForBrowserSignIn: false,
			browserSignInUrl: null,
			user: user ? toAuthUser(user) : null,
			nativeSession: 'notRequired',
			error: null
		};
	});
}

async function initializeInstalledAuth(generation: number, attempt = 0) {
	let outcome: NativeTokenOutcome;

	try {
		await establishLocalSession();
		outcome = await requestNativeSessionToken(false, generation);
		watchNativeAuthentication();
	} catch (error) {
		outcome = {
			kind: 'transient',
			error: error instanceof Error ? error.message : TRANSIENT_AUTH_ERROR
		};
	}

	if (generation !== authGeneration) return;
	applyNativeInitializeOutcome(outcome);

	if (outcome.kind === 'transient' && authState.getSnapshot().nativeSession === 'unavailable') {
		clearNativeSessionRetry();
		nativeSessionRetryTimer = setTimeout(() => {
			nativeSessionRetryTimer = null;
			void initializeInstalledAuth(generation, attempt + 1);
		}, authRetryDelayMs(attempt));
	}
}

function applyNativeInitializeOutcome(outcome: NativeTokenOutcome) {
	switch (outcome.kind) {
		case 'session':
			authState.set({
				isLoading: false,
				isReady: true,
				isConfigured: true,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				user: outcome.user,
				nativeSession: 'ready',
				error: null
			});

			return;
		case 'signedOut':
			authState.set(signedOutState());

			return;
		case 'transient':
			authState.update((current) => ({
				...current,
				isLoading: false,
				isReady: true,
				nativeSession: current.nativeSession === 'loading' ? 'unavailable' : current.nativeSession,
				error: current.nativeSession === 'loading' ? outcome.error : current.error
			}));

			return;
		case 'unauthorized':
			authState.update((current) => ({
				...current,
				isLoading: false,
				isReady: true,
				nativeSession: 'unavailable',
				error: outcome.error
			}));

			return;
		case 'mismatch':
			authState.update((current) => ({
				...current,
				isLoading: false,
				isReady: true,
				nativeSession: 'mismatch',
				error: outcome.error
			}));

			return;
		case 'stale':
			return;
		case 'error':
			authState.update((current) => ({
				...current,
				isLoading: false,
				isReady: true,
				nativeSession: current.nativeSession === 'loading' ? 'unavailable' : current.nativeSession,
				error: outcome.error
			}));
	}
}

async function clearNativeSession() {
	const response = await fetch('/api/auth/native-session', {
		method: 'DELETE',
		credentials: 'include'
	});

	if (!response.ok) {
		throw new Error(
			await errorMessageFromFailedResponse(response, "Couldn't sign out of your Sprocket session.")
		);
	}
}

async function clearBrowserSession() {
	const response = await fetch('/api/auth/session', {
		method: 'DELETE',
		credentials: 'include'
	});

	if (!response.ok) {
		throw new Error(
			await errorMessageFromFailedResponse(response, "Couldn't sign out of your browser session.")
		);
	}
}

export async function reconcileNativeAuthentication() {
	if (!isMachineApp()) {
		return;
	}

	const generation = authGeneration;
	const outcome = await requestNativeSessionToken(false, generation);

	if (generation !== authGeneration) return;
	applyNativeInitializeOutcome(outcome);
}

async function requestNativeSessionToken(
	forceRefreshToken: boolean,
	generation: number
): Promise<NativeTokenOutcome> {
	if (generation !== authGeneration) {
		return { kind: 'stale' };
	}

	const inflight = nativeTokenInflight;

	if (inflight && inflight.generation === generation) {
		const shared = await inflight.promise;

		if (generation !== authGeneration) {
			return { kind: 'stale' };
		}

		if (!forceRefreshToken || inflight.forceRefreshToken) {
			return shared;
		}
	}

	const promise = fetchNativeSessionToken(forceRefreshToken);
	nativeTokenInflight = { generation, forceRefreshToken, promise };

	try {
		const outcome = await promise;

		if (generation !== authGeneration) {
			return { kind: 'stale' };
		}

		return outcome;
	} finally {
		if (nativeTokenInflight?.promise === promise) {
			nativeTokenInflight = null;
		}
	}
}

async function fetchNativeSessionToken(forceRefreshToken: boolean): Promise<NativeTokenOutcome> {
	let response: Response;

	try {
		response = await fetch('/api/auth/native-session/token', {
			method: 'POST',
			credentials: 'include',
			signal: AbortSignal.timeout(30_000),
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ forceRefreshToken })
		});
	} catch (error) {
		return {
			kind: 'transient',
			error: error instanceof Error ? error.message : TRANSIENT_AUTH_ERROR
		};
	}

	if (response.status === 401) {
		return {
			kind: 'unauthorized',
			error: await errorMessageFromFailedResponse(
				response,
				'Your local Sprocket session is unavailable. Reload the app to reconnect.'
			)
		};
	}

	if (response.status === 409) {
		return {
			kind: 'mismatch',
			error: await errorMessageFromFailedResponse(response, ACCOUNT_BINDING_ERROR)
		};
	}

	if (isTransientHttpStatus(response.status)) {
		return {
			kind: 'transient',
			error: await errorMessageFromFailedResponse(response, TRANSIENT_AUTH_ERROR)
		};
	}

	if (!response.ok) {
		return {
			kind: 'error',
			error: await errorMessageFromFailedResponse(response, "Couldn't read your Sprocket session.")
		};
	}

	const parsed = nativeSessionTokenSchema.safeParse(await response.json().catch(() => undefined));

	if (!parsed.success) {
		return { kind: 'error', error: 'Sprocket returned an invalid session response.' };
	}

	if (parsed.data === null) {
		return { kind: 'signedOut' };
	}

	return {
		kind: 'session',
		accessToken: parsed.data.accessToken,
		user: { ...toAuthUser(parsed.data.user), signupToken: parsed.data.signupToken }
	};
}

async function errorMessageFromFailedResponse(
	response: Response,
	fallback: string
): Promise<string> {
	const parsed = errorMessagePayloadSchema.safeParse(await response.json().catch(() => null));

	return parsed.success ? (parsed.data.error ?? fallback) : fallback;
}

async function startDesktopLogin(
	attempt: DesktopSignInAttempt,
	flow: AuthFlow
): Promise<{ authorizationUrl: string; loginId: string }> {
	let response: Response;

	try {
		response = await fetch('/api/auth/desktop-login/start', {
			method: 'POST',
			credentials: 'include',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ flow }),
			signal: AbortSignal.timeout(DESKTOP_LOGIN_REQUEST_TIMEOUT_MS)
		});
	} catch (error) {
		if (error instanceof DOMException && error.name === 'TimeoutError') {
			throw new Error('Sign-in took too long to start.', {
				cause: error
			});
		}

		throw error;
	}

	if (!response.ok) {
		throw new Error(await errorMessageFromFailedResponse(response, "Couldn't start sign-in."));
	}

	const payload = desktopLoginStartSchema.safeParse(await response.json());

	if (!payload.success) {
		throw new Error("Couldn't start sign-in because the sign-in link was invalid.");
	}

	attempt.loginId = payload.data.loginId;

	if (!isCurrentDesktopSignIn(attempt)) {
		cancelServerLogin(attempt.loginId);
		throw new DOMException('Aborted', 'AbortError');
	}

	return payload.data;
}

function cancelServerLogin(loginId: string) {
	void fetch('/api/auth/desktop-login/cancel', {
		method: 'POST',
		credentials: 'include',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ loginId })
	}).catch(() => {});
}

function isCurrentDesktopSignIn(attempt: DesktopSignInAttempt): boolean {
	return desktopSignInAttempt === attempt && !attempt.abort.signal.aborted;
}

function requireCurrentDesktopSignIn(attempt: DesktopSignInAttempt): void {
	if (!isCurrentDesktopSignIn(attempt)) {
		throw new DOMException('Aborted', 'AbortError');
	}
}

async function fetchDesktopLoginResult(loginId: string, signal: AbortSignal) {
	let response: Response;

	try {
		response = await fetch('/api/auth/desktop-login/result', {
			method: 'POST',
			credentials: 'include',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ loginId }),
			signal: AbortSignal.any([signal, AbortSignal.timeout(DESKTOP_LOGIN_REQUEST_TIMEOUT_MS)])
		});
	} catch (error) {
		if (signal.aborted) throw error;

		return null;
	}

	if (isTransientHttpStatus(response.status)) return null;

	if (!response.ok) {
		throw new Error(
			await errorMessageFromFailedResponse(response, 'Failed to check desktop sign-in status.')
		);
	}

	return desktopLoginResultSchema.parse(await response.json());
}

async function pollDesktopLoginResult(
	loginId: string,
	signal: AbortSignal
): Promise<{ id: string; email: string }> {
	const startedAt = Date.now();

	while (!signal.aborted) {
		if (Date.now() - startedAt > DESKTOP_LOGIN_TIMEOUT_MS) {
			throw new Error('Sign-in timed out before completing.');
		}

		const result = await fetchDesktopLoginResult(loginId, signal);

		if (result?.status === 'failed') {
			throw new Error(result.error || 'Sign-in failed.');
		}

		if (result?.status === 'authenticated') {
			return result.user;
		}

		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => {
				signal.removeEventListener('abort', onAbort);
				resolve();
			}, DESKTOP_LOGIN_POLL_INTERVAL_MS);

			function onAbort() {
				clearTimeout(timeout);
				reject(new DOMException('Aborted', 'AbortError'));
			}

			signal.addEventListener('abort', onAbort, { once: true });
		});
	}

	throw new DOMException('Aborted', 'AbortError');
}

async function authenticateWithMachineBrowser(flow: AuthFlow) {
	const bridge = getDesktopBridge();

	if (!isMachineApp()) {
		throw new Error('Browser sign-in is unavailable.');
	}

	abandonDesktopSignIn();

	const attempt: DesktopSignInAttempt = {
		abort: new AbortController(),
		loginId: null
	};

	desktopSignInAttempt = attempt;

	authState.update((current) => ({
		...current,
		isWaitingForBrowserSignIn: true,
		browserSignInUrl: null,
		error: null
	}));

	try {
		await establishLocalSession();
		requireCurrentDesktopSignIn(attempt);
		const { authorizationUrl, loginId } = await startDesktopLogin(attempt, flow);

		authState.update((current) => ({
			...current,
			browserSignInUrl: authorizationUrl
		}));
		requireCurrentDesktopSignIn(attempt);

		if (bridge) {
			void bridge.openExternal(authorizationUrl).catch((error) => {
				if (!isCurrentDesktopSignIn(attempt)) {
					return;
				}

				const detail = error instanceof Error ? error.message.trim() : '';
				authState.update((current) => ({
					...current,
					error: detail || 'Automatic browser open failed.'
				}));
			});
		} else {
			const opened = window.open(authorizationUrl, '_blank');

			if (opened) {
				try {
					opened.opener = null;
				} catch {}
			} else {
				authState.update((current) => ({
					...current,
					error: 'Your browser blocked the sign-in window.'
				}));
			}
		}

		const nativeUser = await pollDesktopLoginResult(loginId, attempt.abort.signal);
		requireCurrentDesktopSignIn(attempt);

		if (bridge) {
			try {
				await bridge.focusWindow();
			} catch (error) {
				if (isCurrentDesktopSignIn(attempt)) {
					console.warn('Failed to focus desktop window after sign-in', error);
				}
			}
		}

		requireCurrentDesktopSignIn(attempt);
		await completeInstalledSignIn(attempt, nativeUser);
	} catch (error) {
		if (desktopSignInAttempt !== attempt) {
			return;
		}

		if (error instanceof DOMException && error.name === 'AbortError') {
			authState.update((current) => ({
				...current,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				error: null
			}));

			return;
		}

		if (attempt.loginId) cancelServerLogin(attempt.loginId);

		authState.update((current) => ({
			...current,
			isWaitingForBrowserSignIn: false,
			browserSignInUrl: null,
			error: error instanceof Error ? error.message : 'Failed to sign in with the browser.'
		}));
	} finally {
		if (desktopSignInAttempt === attempt) {
			desktopSignInAttempt = null;
		}
	}
}

async function completeInstalledSignIn(
	attempt: DesktopSignInAttempt,
	nativeUser: { id: string; email: string }
) {
	invalidateAuthGeneration();
	const generation = authGeneration;
	const outcome = await requestNativeSessionToken(false, generation);
	requireCurrentDesktopSignIn(attempt);

	if (outcome.kind === 'stale') {
		return;
	}

	applyNativeLoginOutcome(outcome, toAuthUser(nativeUser));
	// The watch stops when the server rejects the old session, so start it again.
	watchNativeAuthentication();
}

function applyNativeLoginOutcome(outcome: NativeTokenOutcome, fallbackUser: AuthUser) {
	switch (outcome.kind) {
		case 'session':
			authState.set({
				isLoading: false,
				isReady: true,
				isConfigured: true,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				user: outcome.user,
				nativeSession: 'ready',
				error: null
			});

			return;
		case 'transient':
			authState.set({
				isLoading: false,
				isReady: true,
				isConfigured: true,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				user: fallbackUser,
				nativeSession: 'ready',
				error: null
			});

			return;
		case 'signedOut':
			authState.set(
				signedOutState({
					error: "Sign-in didn't finish. Sign in again."
				})
			);

			return;
		case 'unauthorized':
			authState.update((current) => ({
				...current,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				nativeSession: 'unavailable',
				error: outcome.error
			}));

			return;
		case 'mismatch':
			authState.update((current) => ({
				...current,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				nativeSession: 'mismatch',
				error: outcome.error
			}));

			return;
		case 'error':
			authState.update((current) => ({
				...current,
				isWaitingForBrowserSignIn: false,
				browserSignInUrl: null,
				nativeSession: 'unavailable',
				error: outcome.error
			}));

			return;
		case 'stale':
			return;
	}
}

function abandonDesktopSignIn() {
	const attempt = desktopSignInAttempt;
	desktopSignInAttempt = null;
	attempt?.abort.abort();

	if (attempt?.loginId) cancelServerLogin(attempt.loginId);
}

export function cancelDesktopSignIn() {
	abandonDesktopSignIn();
	authState.update((current) => ({
		...current,
		isWaitingForBrowserSignIn: false,
		browserSignInUrl: null,
		error: null
	}));
}

export function clearDesktopSignInOpenError() {
	authState.update((current) => {
		if (!current.isWaitingForBrowserSignIn || current.error === null) {
			return current;
		}

		return {
			...current,
			error: null
		};
	});
}

async function authenticate(flow: AuthFlow) {
	if (isMachineApp()) {
		await authenticateWithMachineBrowser(flow);

		return;
	}

	const client = await getAuthClient();

	if (!client) {
		return;
	}

	const clientId = await getClientId();

	if (!clientId) {
		return;
	}

	if (flow === 'signUp') {
		await client.signUp();

		return;
	}

	await client.signIn();
}

export async function signIn() {
	await authenticate('signIn');
}

export async function signUp() {
	await authenticate('signUp');
}

export async function signOut() {
	cancelDesktopSignIn();
	isSigningOut = true;
	invalidateAuthGeneration();
	authState.update((current) => ({ ...current, isLoading: true }));

	const errors: string[] = [];
	let browserSignOutFailed = false;
	let remainingBrowserUser: AuthUser | null = null;

	try {
		if (isMachineApp()) {
			try {
				if (isRemoteMachineApp()) {
					await clearBrowserSession();
				} else {
					await clearNativeSession();
				}
			} catch (error) {
				errors.push(
					error instanceof Error ? error.message : "Couldn't sign out of your Sprocket session."
				);
			}
		} else {
			const client = await getAuthClient();

			if (!client) {
				authState.set(signedOutState());

				return;
			}

			try {
				await client.signOut({ navigate: false, returnTo: window.location.origin });
			} catch (error) {
				browserSignOutFailed = true;
				const sdkUser = client.getUser();
				remainingBrowserUser = sdkUser ? toAuthUser(sdkUser) : null;
				errors.push(error instanceof Error ? error.message : 'Failed to clear browser session.');
			}
		}

		convexAuthRetryPending.set(false);

		if (isMachineApp() && !isRemoteMachineApp() && errors.length > 0) {
			const generation = authGeneration;
			const outcome = await requestNativeSessionToken(false, generation);

			if (generation !== authGeneration || outcome.kind === 'stale') {
				return;
			}

			if (outcome.kind === 'signedOut') {
				authState.set(
					signedOutState({
						error: errors.join(' ')
					})
				);

				return;
			}

			// Only an authoritative signed-out response can clear the retained account.
			authState.update((current) => ({
				...current,
				user: outcome.kind === 'session' ? outcome.user : current.user,
				isLoading: false,
				nativeSession: outcome.kind === 'session' || current.user ? 'ready' : current.nativeSession,
				error: errors.join(' ')
			}));

			return;
		}

		authState.set(
			signedOutState({
				user: browserSignOutFailed ? remainingBrowserUser : null,
				nativeSession: errors.length === 0 ? 'notRequired' : 'unavailable',
				error: errors.length === 0 ? null : errors.join(' ')
			})
		);
	} catch (error) {
		authState.update((current) => ({
			...current,
			isLoading: false,
			error: error instanceof Error ? error.message : 'Failed to sign out.'
		}));
	} finally {
		isSigningOut = false;
	}
}

export async function getAccessToken({
	forceRefreshToken = false
}: { forceRefreshToken?: boolean } = {}) {
	if (isMachineApp()) {
		const generation = authGeneration;
		const outcome = await requestNativeSessionToken(forceRefreshToken, generation);

		if (generation !== authGeneration || outcome.kind === 'stale') {
			return null;
		}

		return applyNativeAccessTokenOutcome(outcome, generation);
	}

	return await getAuthKitAccessToken({ forceRefreshToken });
}

// Retries in place because Convex stops its socket to reauthenticate and restarts it only when
// the current fetcher settles. Reinstalling auth mid-fetch leaves the socket stopped for good.
// Returning null tells Convex the user is signed out.
export async function getConvexAccessToken(options: { forceRefreshToken: boolean }) {
	const userId = authState.getSnapshot().user?.id;

	if (!userId) return null;
	const retryVersion = convexAuthRetryVersion.getSnapshot();

	const isCurrentFetch = () =>
		authState.getSnapshot().user?.id === userId &&
		convexAuthRetryVersion.getSnapshot() === retryVersion;

	for (let attempt = 0; ; attempt += 1) {
		const generation = authGeneration;

		try {
			if (isMachineApp() && authState.getSnapshot().nativeSession === 'unavailable') {
				await establishLocalSession();
			}

			const token = await getAccessToken(options);

			if (token || generation === authGeneration) return token;
		} catch (error) {
			if (!isCurrentFetch() || authState.getSnapshot().nativeSession === 'mismatch') return null;
			authState.update((current) => ({
				...current,
				error:
					error instanceof Error
						? error.message
						: "Couldn't refresh your Sprocket session right now."
			}));
		}

		if (!isCurrentFetch()) return null;
		await new Promise((resolve) => setTimeout(resolve, authRetryDelayMs(attempt)));

		if (!isCurrentFetch()) return null;
	}
}

function applyNativeAccessTokenOutcome(outcome: NativeTokenOutcome, generation: number) {
	if (generation !== authGeneration) {
		return null;
	}

	switch (outcome.kind) {
		case 'session':
			authState.update((current) => ({
				...current,
				user: outcome.user,
				nativeSession: 'ready',
				error: null
			}));

			return outcome.accessToken;
		case 'signedOut':
			authState.update((current) => ({
				...current,
				user: null,
				nativeSession: 'notRequired',
				error: null
			}));

			return null;
		case 'transient':
			throw new Error(outcome.error);
		case 'unauthorized':
			authState.update((current) => ({
				...current,
				nativeSession: 'unavailable',
				error: outcome.error
			}));
			throw new Error(outcome.error);
		case 'mismatch':
			authState.update((current) => ({
				...current,
				nativeSession: 'mismatch',
				error: outcome.error
			}));
			throw new Error(outcome.error);
		case 'error':
			throw new Error(outcome.error);
		case 'stale':
			return null;
	}
}

async function getAuthKitAccessToken({ forceRefreshToken }: { forceRefreshToken: boolean }) {
	const client = await getAuthClient();

	if (!client) {
		return null;
	}

	try {
		return await client.getAccessToken({ forceRefresh: forceRefreshToken });
	} catch (error) {
		if (error instanceof Error && error.name === 'LoginRequiredError') {
			authState.update((current) => ({ ...current, user: null }));

			return null;
		}

		throw error;
	}
}

export type ConvexAuthRetryAdvance = {
	clearPending: boolean;
	sawLoadingDuringRetry: boolean;
};

export function advanceConvexAuthRetryPending(args: {
	retryPending: boolean;
	isAuthenticated: boolean;
	isLoading: boolean;
	sawLoadingDuringRetry: boolean;
}): ConvexAuthRetryAdvance {
	if (!args.retryPending) {
		return { clearPending: false, sawLoadingDuringRetry: false };
	}

	if (args.isAuthenticated) {
		return { clearPending: true, sawLoadingDuringRetry: args.sawLoadingDuringRetry };
	}

	if (args.isLoading) {
		return { clearPending: false, sawLoadingDuringRetry: true };
	}

	if (args.sawLoadingDuringRetry) {
		return { clearPending: true, sawLoadingDuringRetry: true };
	}

	return { clearPending: false, sawLoadingDuringRetry: false };
}

async function refreshSession(generation: number) {
	if (isMachineApp()) {
		await establishLocalSession();

		if (generation !== authGeneration) return false;
	}

	const token = await getAccessToken({ forceRefreshToken: true });

	if (generation !== authGeneration) return false;

	if (!token) {
		throw new Error('Your session has expired. Sign in again.');
	}

	reinstallConvexAuth();

	return true;
}

export async function retryConvexAuthentication() {
	const generation = authGeneration;
	authState.update((current) => ({ ...current, isLoading: true, error: null }));
	convexAuthRetryPending.set(true);

	try {
		if (!(await refreshSession(generation))) return;
		authState.update((current) => ({ ...current, isLoading: false, error: null }));
	} catch (error) {
		if (generation !== authGeneration) return;
		convexAuthRetryPending.set(false);
		authState.update((current) => ({
			...current,
			isLoading: false,
			error: error instanceof Error ? error.message : SESSION_REFRESH_ERROR
		}));
	}
}

export async function retrySessionRefresh() {
	const generation = authGeneration;

	try {
		if (!(await refreshSession(generation))) return;
		authState.update((current) => ({ ...current, error: null }));
	} catch (error) {
		if (generation !== authGeneration) return;
		authState.update((current) => ({
			...current,
			error: error instanceof Error ? error.message : SESSION_REFRESH_ERROR
		}));
	}
}
