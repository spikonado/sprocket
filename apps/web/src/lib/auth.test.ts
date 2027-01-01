import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@workos-inc/authkit-js';
import type { Store } from './store';
import { z } from 'zod';
import {
	authState,
	convexAuthRetryPending,
	convexAuthRetryVersion,
	getAccessToken,
	getConvexAccessToken,
	initializeAuth,
	resetAuthRuntime,
	retryConvexAuthentication,
	retrySessionRefresh,
	setAuthRuntime,
	signIn,
	signOut,
	type AuthRuntime
} from './auth';

const createAuthKitClient = vi.fn<AuthRuntime['createAuthKitClient']>();

const ensureLocalSession = vi.fn<AuthRuntime['ensureLocalSession']>();

const resolveLocalApiBaseUrl = vi.fn<AuthRuntime['resolveLocalApiBaseUrl']>();

const watchAuthChanges = vi.fn<AuthRuntime['watchAuthChanges']>();

function waitForAbort(_baseUrl: string, { signal }: { signal: AbortSignal }) {
	return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
}

const nativeTokenRequestSchema = z.object({ forceRefreshToken: z.boolean() });

type NativeSessionTokenRequest = z.infer<typeof nativeTokenRequestSchema>;

type TestJsonPayload =
	| NativeSessionTokenRequest
	| {
			accessToken: string;
			signupToken?: string;
			user: {
				id: string;
				email: string;
				firstName: string | null;
				lastName: string | null;
				profilePictureUrl: string | null;
			};
	  }
	| { error: string }
	| { ok: true }
	| {
			status: 'authenticated' | 'signedOut' | 'pending' | 'unavailable' | 'failed';
			user?: { id: string; email: string };
			error?: string;
	  }
	| { authorizationUrl: string; loginId: string }
	| null;

const initialState = get(authState);

const user: User = {
	object: 'user',
	id: 'user-a',
	email: 'a@example.com',
	firstName: null,
	lastName: null,
	profilePictureUrl: null,
	lastSignInAt: null,
	externalId: undefined,
	emailVerified: true,
	createdAt: '',
	updatedAt: ''
};

const nativeUser = {
	id: 'user-a',
	email: 'a@example.com',
	firstName: 'Ada',
	lastName: 'Lovelace',
	profilePictureUrl: null
};

afterEach(() => {
	resetAuthRuntime();
	vi.useRealTimers();
	authState.set(initialState);
});

function get<T>(store: Store<T>): T {
	return store.getSnapshot();
}

describe('installed and hosted auth', () => {
	const convexClient = {
		query: vi.fn(async () => ({ workosClientId: 'client_123' }))
	};

	beforeEach(() => {
		resetAuthRuntime();
		createAuthKitClient.mockReset();
		ensureLocalSession.mockReset();
		resolveLocalApiBaseUrl.mockReset();
		watchAuthChanges.mockReset();
		watchAuthChanges.mockImplementation(waitForAbort);
		convexClient.query.mockClear();
		resolveLocalApiBaseUrl.mockReturnValue('http://localhost:17731');
		ensureLocalSession.mockResolvedValue(undefined);
		setAuthRuntime({
			createAuthKitClient,
			resolveLocalApiBaseUrl,
			ensureLocalSession,
			watchAuthChanges
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('resumes an installed native session without AuthKit JS', async () => {
		stubInstalledWindow();

		const fetch = stubFetch({
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});

		await initializeAuth(convexClient);

		expect(createAuthKitClient).not.toHaveBeenCalled();
		expect(ensureLocalSession).toHaveBeenCalledWith('http://localhost:17731');
		expect(fetch).toHaveBeenCalledWith(
			'/api/auth/native-session/token',
			expect.objectContaining({ method: 'POST', credentials: 'include' })
		);
		expect(requestBodies(fetch, '/api/auth/native-session/token')).toEqual([
			{ forceRefreshToken: false }
		]);
		expect(get(authState)).toMatchObject({
			isReady: true,
			isLoading: false,
			user: nativeUser,
			nativeSession: 'ready',
			error: null
		});
	});

	it('keeps the current native user when a later token refresh is transient', async () => {
		stubInstalledWindow();

		const fetch = stubFetch({
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});

		await initializeAuth(convexClient);
		fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (requestUrl(input).includes('/api/auth/native-session/token')) {
				return jsonResponse(503, {
					error: "Couldn't reach the sign-in service right now."
				});
			}

			return unhandled(input, init);
		});

		await initializeAuth(convexClient);

		expect(get(authState)).toMatchObject({
			user: nativeUser,
			nativeSession: 'ready',
			isReady: true,
			isLoading: false
		});
	});

	it('retries a transient Convex token fetch in place without clearing the native user', async () => {
		vi.useFakeTimers();
		stubInstalledWindow();
		let unavailable = false;
		stubFetch({
			token: () =>
				unavailable
					? jsonResponse(503, { error: 'Temporarily unavailable' })
					: jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});
		await initializeAuth(convexClient);
		unavailable = true;
		const token = getConvexAccessToken({ forceRefreshToken: true });
		await vi.advanceTimersByTimeAsync(3_000);
		expect(get(authState)).toMatchObject({ user: nativeUser, error: 'Temporarily unavailable' });
		unavailable = false;
		await vi.advanceTimersByTimeAsync(4_000);
		await expect(token).resolves.toBe('native-token');
		expect(window.open).not.toHaveBeenCalled();
	});

	it('retries the startup native session check until the host recovers', async () => {
		vi.useFakeTimers();
		stubInstalledWindow();
		let unavailable = true;
		stubFetch({
			token: () =>
				unavailable
					? jsonResponse(503, { error: "Couldn't reach the sign-in service right now." })
					: jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});
		await initializeAuth(convexClient);
		expect(get(authState)).toMatchObject({ user: null, nativeSession: 'unavailable' });
		unavailable = false;
		await vi.advanceTimersByTimeAsync(1_000);
		expect(get(authState)).toMatchObject({
			user: nativeUser,
			nativeSession: 'ready',
			error: null
		});
	});

	it('keeps the native user when host sign-out cannot clear credentials', async () => {
		stubInstalledWindow();
		stubFetch({
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser }),
			nativeSessionDelete: () => jsonResponse(500, { error: 'credential deletion failed' })
		});
		await initializeAuth(convexClient);
		await signOut();
		expect(get(authState)).toMatchObject({
			user: nativeUser,
			nativeSession: 'ready',
			isLoading: false,
			error: 'credential deletion failed'
		});
	});

	it('keeps the native user when the follow-up host check fails after a stuck sign-out', async () => {
		stubInstalledWindow();
		let tokenCalls = 0;
		stubFetch({
			token: () => {
				tokenCalls += 1;

				return tokenCalls === 1
					? jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
					: jsonResponse(503, { error: 'Temporarily unavailable' });
			},
			nativeSessionDelete: () => jsonResponse(500, { error: 'credential deletion failed' })
		});
		await initializeAuth(convexClient);
		await signOut();
		expect(get(authState)).toMatchObject({
			user: nativeUser,
			nativeSession: 'ready',
			isLoading: false,
			error: 'credential deletion failed'
		});
	});

	it('signs the page out when host sign-out fails after the session is already gone', async () => {
		stubInstalledWindow();
		let tokenCalls = 0;
		stubFetch({
			token: () => {
				tokenCalls += 1;

				return tokenCalls === 1
					? jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
					: jsonResponse(200, null);
			},
			nativeSessionDelete: () => jsonResponse(500, { error: 'failed to save sessions' })
		});
		await initializeAuth(convexClient);
		await signOut();
		expect(get(authState)).toMatchObject({
			user: null,
			nativeSession: 'notRequired',
			isLoading: false,
			error: 'failed to save sessions'
		});
	});

	it('settles a retrying Convex token fetch as signed out when the user signs out', async () => {
		vi.useFakeTimers();
		stubInstalledWindow();
		let unavailable = false;
		stubFetch({
			token: () =>
				unavailable
					? jsonResponse(503, { error: 'Temporarily unavailable' })
					: jsonResponse(200, { accessToken: 'native-token', user: nativeUser }),
			nativeSessionDelete: () => jsonResponse(200, { ok: true })
		});
		await initializeAuth(convexClient);
		unavailable = true;
		const token = getConvexAccessToken({ forceRefreshToken: true });
		await vi.advanceTimersByTimeAsync(0);
		await signOut();
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(token).resolves.toBeNull();
		expect(get(authState).user).toBeNull();
	});

	it('keeps the signed-out state clean when a pending local session fails after sign-out', async () => {
		stubInstalledWindow();
		stubFetch({
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser }),
			nativeSessionDelete: () => jsonResponse(200, { ok: true })
		});
		await initializeAuth(convexClient);
		authState.update((current) => ({ ...current, nativeSession: 'unavailable' }));
		const pending = deferred<void>();
		ensureLocalSession.mockImplementationOnce(async () => {
			await pending.promise;
			throw new Error('Local session request timed out');
		});
		const token = getConvexAccessToken({ forceRefreshToken: true });
		await signOut();
		pending.resolve();
		await expect(token).resolves.toBeNull();
		expect(get(authState)).toMatchObject({ user: null, error: null });
	});

	it('signs in through PKCE then the native session without a second AuthKit redirect', async () => {
		const { location } = stubInstalledWindow();

		const fetch = stubFetch({
			desktopStart: () =>
				jsonResponse(200, {
					authorizationUrl: 'https://authkit.example/authorize',
					loginId: 'login-1'
				}),
			desktopResult: () =>
				jsonResponse(200, {
					status: 'authenticated',
					user: { id: nativeUser.id, email: nativeUser.email }
				}),
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});

		await signIn();

		expect(createAuthKitClient).not.toHaveBeenCalled();
		expect(location.href).toBe('http://localhost:17731/');
		expect(get(authState)).toMatchObject({
			user: nativeUser,
			nativeSession: 'ready',
			isWaitingForBrowserSignIn: false,
			error: null
		});
		expect(fetchMethodCalls(fetch, '/api/auth/desktop-login/result')).toEqual(['POST']);
		expect(watchAuthChanges).toHaveBeenCalledWith('http://localhost:17731', {
			signal: expect.any(AbortSignal),
			onEvent: expect.any(Function),
			onError: expect.any(Function)
		});
	});

	it('maps forceRefreshToken through the native session endpoint and does not persist the token', async () => {
		const { localStorage } = stubInstalledWindow();

		const fetch = stubFetch({
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});

		await initializeAuth(convexClient);

		const token = await getAccessToken({ forceRefreshToken: true });

		expect(token).toBe('native-token');
		expect(requestBodies(fetch, '/api/auth/native-session/token')).toEqual([
			{ forceRefreshToken: false },
			{ forceRefreshToken: true }
		]);
		expect(localStorage.setItem).not.toHaveBeenCalled();
		expect(get(authState)).not.toHaveProperty('accessToken');
	});

	it('keeps polling the same login through transient failures', async () => {
		vi.useFakeTimers();
		stubInstalledWindow();
		let polls = 0;

		const fetch = stubFetch({
			desktopStart: () =>
				jsonResponse(200, {
					authorizationUrl: 'https://authkit.example/native',
					loginId: 'login-1'
				}),
			desktopResult: () => {
				polls += 1;

				if (polls === 1) return jsonResponse(503, { error: 'Unavailable' });

				if (polls === 2) return jsonResponse(200, { status: 'unavailable', error: 'Retry' });

				return jsonResponse(200, { status: 'authenticated', user: nativeUser });
			},
			token: () => jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});

		const login = signIn();
		await vi.advanceTimersByTimeAsync(3_100);
		await login;
		expect(polls).toBe(3);
		expect(requestBodies(fetch, '/api/auth/desktop-login/result')).toEqual(
			Array(3).fill({ loginId: 'login-1' })
		);
		expect(get(authState).user).toEqual(nativeUser);
		expect(fetch.mock.calls.filter(([input]) => requestUrl(input).endsWith('/start'))).toHaveLength(
			1
		);
	});

	it('shares inflight native token requests', async () => {
		stubInstalledWindow();
		const pending = deferred<Response>();

		const fetch = stubFetch({
			token: () => pending.promise
		});

		const first = getAccessToken();
		const second = getAccessToken();
		pending.resolve(jsonResponse(200, { accessToken: 'shared-token', user: nativeUser }));

		expect(await first).toBe('shared-token');
		expect(await second).toBe('shared-token');
		expect(requestBodies(fetch, '/api/auth/native-session/token')).toEqual([
			{ forceRefreshToken: false }
		]);
	});

	it('ignores a native token that finishes after an account switch', async () => {
		stubInstalledWindow();
		const signupToken = crypto.randomUUID();
		const pending = deferred<Response>();
		let tokenCalls = 0;
		stubFetch({
			desktopStart: () =>
				jsonResponse(200, {
					authorizationUrl: 'https://authkit.example/authorize',
					loginId: 'login-1'
				}),
			desktopResult: () =>
				jsonResponse(200, {
					status: 'authenticated',
					user: { id: 'user-b', email: 'b@example.com' }
				}),
			token: () => {
				tokenCalls += 1;

				if (tokenCalls === 1) {
					return pending.promise;
				}

				return jsonResponse(200, {
					accessToken: 'b-token',
					signupToken,
					user: {
						id: 'user-b',
						email: 'b@example.com',
						firstName: null,
						lastName: null,
						profilePictureUrl: null
					}
				});
			}
		});

		const previousToken = getAccessToken();
		await signIn();
		pending.resolve(
			jsonResponse(200, {
				accessToken: 'late-token',
				signupToken: crypto.randomUUID(),
				user: nativeUser
			})
		);

		expect(await previousToken).toBeNull();
		expect(get(authState).user).toMatchObject({
			id: 'user-b',
			email: 'b@example.com',
			signupToken
		});
	});

	it('settles a Convex retry that a native auth change supersedes', async () => {
		stubInstalledWindow();
		const retryToken = deferred<Response>();
		let tokenCalls = 0;
		stubFetch({
			token: () => {
				tokenCalls += 1;

				if (tokenCalls === 1) return jsonResponse(200, { accessToken: 'token', user: nativeUser });

				if (tokenCalls === 2) return retryToken.promise;

				return jsonResponse(401, { error: 'Session expired.' });
			}
		});
		await initializeAuth(convexClient);
		const onChange = watchAuthChanges.mock.calls[0]?.[1].onEvent;

		if (!onChange) throw new Error('missing auth subscription');
		const retry = retryConvexAuthentication();
		await vi.waitFor(() => expect(tokenCalls).toBe(2));
		expect(get(convexAuthRetryPending)).toBe(true);
		onChange(1);
		await vi.waitFor(() => expect(get(authState).nativeSession).toBe('unavailable'));
		retryToken.resolve(jsonResponse(200, { accessToken: 'late-token', user: nativeUser }));
		await retry;

		expect(get(authState).isLoading).toBe(false);
		expect(get(convexAuthRetryPending)).toBe(false);
	});

	it('ignores a native token that finishes after sign-out', async () => {
		stubInstalledWindow();
		const pending = deferred<Response>();
		stubFetch({
			token: () => pending.promise,
			nativeSessionDelete: () => jsonResponse(200, { ok: true })
		});

		const tokenPromise = getAccessToken();
		await signOut();
		pending.resolve(jsonResponse(200, { accessToken: 'late-token', user: nativeUser }));

		expect(await tokenPromise).toBeNull();
		expect(createAuthKitClient).not.toHaveBeenCalled();
		expect(get(authState)).toMatchObject({
			user: null,
			nativeSession: 'notRequired',
			isLoading: false
		});
	});

	it('keeps hosted AuthKit JS and inspects SDK state on refresh failure', async () => {
		stubHostedWindow();
		let sdkUser: User | null = user;
		const client = mockAuthKitClient(user);
		client.getUser.mockImplementation(() => sdkUser);
		let onRefreshFailure: (() => void) | undefined;
		createAuthKitClient.mockImplementation(async (_clientId, options) => {
			onRefreshFailure = () => options?.onRefreshFailure?.({ signIn: client.signIn });

			return client;
		});

		await initializeAuth(convexClient);
		expect(ensureLocalSession).not.toHaveBeenCalled();
		expect(get(authState).user).toMatchObject({ id: 'user-a' });

		onRefreshFailure?.();
		expect(get(authState).user).toMatchObject({ id: 'user-a' });
		expect(get(authState).error).toBeNull();

		sdkUser = null;
		onRefreshFailure?.();
		expect(get(authState).user).toBeNull();
		expect(get(authState).error).toBe('Session refresh failed. Sign in again.');
	});

	it('retries a session refresh in place without flipping loading or retryPending', async () => {
		stubInstalledWindow();
		let unavailable = false;
		stubFetch({
			token: () =>
				unavailable
					? jsonResponse(503, { error: "Couldn't reach the sign-in service right now." })
					: jsonResponse(200, { accessToken: 'native-token', user: nativeUser })
		});

		await initializeAuth(convexClient);
		unavailable = true;
		await retrySessionRefresh();
		expect(get(authState)).toMatchObject({
			user: nativeUser,
			isLoading: false,
			error: "Couldn't reach the sign-in service right now."
		});
		expect(get(convexAuthRetryPending)).toBe(false);

		const retryVersionBefore = get(convexAuthRetryVersion);
		unavailable = false;
		await retrySessionRefresh();
		expect(get(authState)).toMatchObject({
			user: nativeUser,
			isLoading: false,
			error: null
		});
		expect(get(convexAuthRetryPending)).toBe(false);
		expect(get(convexAuthRetryVersion)).toBe(retryVersionBefore + 1);
	});
});

function jsonResponse(status: number, payload: TestJsonPayload) {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function requestUrl(input: RequestInfo | URL): string {
	if (input instanceof URL) {
		return input.href;
	}

	if (input instanceof Request) {
		return input.url;
	}

	return input;
}

function fetchMethodCalls(fetch: ReturnType<typeof stubFetch>, path: string) {
	return fetch.mock.calls
		.filter(([input]) => requestUrl(input).endsWith(path))
		.map(([, init]) => (init?.method ?? 'GET').toUpperCase());
}

function requestBodies(fetch: ReturnType<typeof stubFetch>, path: string) {
	return fetch.mock.calls
		.filter(([input]) => requestUrl(input).endsWith(path))
		.map(([, init]) => JSON.parse(String(init?.body)));
}

function unhandled(input: RequestInfo | URL, init?: RequestInit) {
	return jsonResponse(500, {
		error: `unhandled ${init?.method ?? 'GET'} ${requestUrl(input)}`
	});
}

function stubFetch(handlers: {
	token?: (request: NativeSessionTokenRequest) => Response | Promise<Response>;
	nativeSessionDelete?: () => Response | Promise<Response>;
	browserSessionDelete?: () => Response | Promise<Response>;
	desktopStart?: (init?: RequestInit) => Response | Promise<Response>;
	desktopResult?: () => Response | Promise<Response>;
	desktopCancel?: () => Response | Promise<Response>;
}) {
	const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = requestUrl(input);
		const method = (init?.method ?? 'GET').toUpperCase();

		if (url.includes('/api/auth/native-session/token') && method === 'POST') {
			const parsed = nativeTokenRequestSchema.safeParse(JSON.parse(String(init?.body ?? '{}')));

			if (!parsed.success) {
				return jsonResponse(400, { error: 'invalid token request' });
			}

			return handlers.token?.(parsed.data) ?? unhandled(input, init);
		}

		if (url.endsWith('/api/auth/native-session') && method === 'DELETE') {
			return handlers.nativeSessionDelete?.() ?? unhandled(input, init);
		}

		if (url.endsWith('/api/auth/session') && method === 'DELETE') {
			return handlers.browserSessionDelete?.() ?? unhandled(input, init);
		}

		if (url.includes('/api/auth/desktop-login/start') && method === 'POST') {
			return handlers.desktopStart?.(init) ?? unhandled(input, init);
		}

		if (url.includes('/api/auth/desktop-login/result') && method === 'POST') {
			return handlers.desktopResult?.() ?? unhandled(input, init);
		}

		if (url.includes('/api/auth/desktop-login/cancel') && method === 'POST') {
			return handlers.desktopCancel?.() ?? jsonResponse(200, { ok: true });
		}

		return unhandled(input, init);
	});

	vi.stubGlobal('fetch', fetch);

	return fetch;
}

function stubInstalledWindow() {
	return stubWindow('localhost');
}

function stubHostedWindow() {
	return stubWindow('sprocket.dev');
}

function stubWindow(hostname: string, requestedProtocol?: 'http:' | 'https:') {
	const localStorage = {
		getItem: vi.fn(),
		setItem: vi.fn(),
		removeItem: vi.fn()
	};

	const protocol = requestedProtocol ?? (hostname === 'localhost' ? 'http:' : 'https:');

	const origin =
		hostname === 'localhost' ? `${protocol}//localhost:17731` : `${protocol}//${hostname}`;

	const location = {
		hostname,
		protocol,
		origin,
		href: `${origin}/`,
		replace: vi.fn()
	};

	const open = vi.fn<(url: string, target: string) => { opener: object }>(() => ({ opener: {} }));

	vi.stubGlobal('window', { location, localStorage, open, sprocketDesktopBridge: undefined });

	return { location, localStorage, open };
}

function mockAuthKitClient(currentUser: User | null) {
	return {
		getUser: vi.fn(() => currentUser),
		getAccessToken: vi.fn(async () => 'js-token'),
		signIn: vi.fn(async () => {}),
		signUp: vi.fn(async () => {}),
		signOut: vi.fn(async () => {}),
		getSignInUrl: vi.fn(async () => 'https://authkit.example/sign-in'),
		getSignUpUrl: vi.fn(async () => 'https://authkit.example/sign-up')
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;

	const promise = new Promise<T>((res) => {
		resolve = res;
	});

	return { promise, resolve };
}
