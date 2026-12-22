import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '$lib/components/ui/button/button';
import ProviderLogo from '$lib/components/provider-logo';
import { z } from 'zod';
import type { GrokLoginStart, GrokStatus, LocalApi } from '$lib/types/sprocket';
import { DeviceSignInPanel } from './device-sign-in';

const loginPollMs = 2_000;

const caughtError = z.instanceof(Error).catch(new Error());

type Props = {
	userId: string;
	localApi: LocalApi | null;
	status: GrokStatus | null;
	loading: boolean;
	statusError: string | null;
	onStatusChange: (status: GrokStatus) => void;
	onConnected: () => void;
	onSignOutWarning: (warning: string | null) => void;
	onDisconnected: () => void;
};

export default function GrokSubscriptionCard(props: Props) {
	return <UserGrokSubscriptionCard key={props.userId} {...props} />;
}

function UserGrokSubscriptionCard({
	userId,
	localApi,
	status,
	loading,
	statusError,
	onStatusChange,
	onConnected,
	onSignOutWarning,
	onDisconnected
}: Props) {
	const [action, setAction] = useState<'signIn' | 'cancel' | 'signOut' | 'refresh' | null>(null);
	const pending = action !== null;
	const [error, setError] = useState<string | null>(null);
	const [signOutWarning, setSignOutWarning] = useState<string | null>(null);
	const loginIdRef = useRef<string | null>(null);
	const pendingStartRef = useRef<Promise<GrokLoginStart> | null>(null);
	const attemptRef = useRef(0);
	const refreshRef = useRef(0);
	const connectingRef = useRef(false);
	const login = status?.login ?? null;
	const connected = status?.connected === true;

	useEffect(() => {
		if (!connected || !connectingRef.current) return;
		connectingRef.current = false;
		onConnected();
	}, [connected, onConnected]);

	function cancelOnServer(loginId: string) {
		localApi?.cancelGrokLogin(userId, loginId).catch(() => {});
	}

	useEffect(
		() => () => {
			attemptRef.current += 1;
			loginIdRef.current = null;
		},
		[localApi, userId]
	);

	const waitForLogin = useCallback(
		async (api: LocalApi, loginId: string, attempt: number) => {
			const stale = () => attempt !== attemptRef.current;

			try {
				for (;;) {
					await new Promise((resolve) => setTimeout(resolve, loginPollMs));

					if (stale()) return;

					const next = await api.fetchGrokStatus(userId);

					if (stale()) return;

					onStatusChange(next);

					if (next.connected || next.error) break;
				}
			} catch (caught) {
				if (stale()) return;

				api.cancelGrokLogin(userId, loginId).catch(() => {});
				loginIdRef.current = null;

				try {
					const next = await api.fetchGrokStatus(userId);

					if (!stale()) {
						onStatusChange({
							connected: next.connected,
							account: next.account,
							loginAvailable: next.loginAvailable,
							error: next.error
						});
					}
				} catch {
					if (!stale()) {
						onStatusChange({ connected: false, account: null, loginAvailable: true });
					}
				}

				if (!stale()) {
					setError(caughtError.parse(caught).message || 'Couldn’t check Grok sign-in.');
				}
			}

			if (!stale()) {
				loginIdRef.current = null;
			}
		},
		[onStatusChange, userId]
	);

	useEffect(() => {
		if (!localApi || connected || !login) return;

		if (loginIdRef.current === login.loginId) return;

		const attempt = ++attemptRef.current;
		loginIdRef.current = login.loginId;
		connectingRef.current = true;
		void waitForLogin(localApi, login.loginId, attempt);
	}, [localApi, connected, login, waitForLogin]);

	async function startLogin() {
		if (!localApi || pending) return;
		const attempt = ++attemptRef.current;
		connectingRef.current = true;
		setAction('signIn');
		setError(null);
		setSignOutWarning(null);
		const bridge = window.sprocketDesktopBridge;
		const loginWindow = bridge ? null : window.open('about:blank', '_blank');

		try {
			if (!bridge && !loginWindow)
				throw new Error('Your browser blocked the sign-in window. Allow popups and try again.');

			if (loginWindow) loginWindow.opener = null;

			const request = localApi.startGrokLogin(userId);
			pendingStartRef.current = request;
			const started = await request;

			if (attempt !== attemptRef.current) {
				loginWindow?.close();

				if (pendingStartRef.current === request) cancelOnServer(started.loginId);

				return;
			}

			loginIdRef.current = started.loginId;
			onStatusChange({
				connected: false,
				account: status?.account ?? null,
				loginAvailable: status?.loginAvailable ?? true,
				login: started
			});
			void waitForLogin(localApi, started.loginId, attempt);

			if (bridge) {
				await bridge.openExternal(started.verificationUrl);
			} else {
				loginWindow?.location.replace(started.verificationUrl);
			}
		} catch (caught) {
			loginWindow?.close();

			if (attempt !== attemptRef.current) return;
			void cancelLogin();
			setError(caughtError.parse(caught).message || 'Couldn’t start Grok sign-in.');
		} finally {
			if (attempt === attemptRef.current) {
				pendingStartRef.current = null;
				setAction(null);
			}
		}
	}

	async function cancelLogin() {
		if (action === 'cancel') return;
		const attempt = ++attemptRef.current;
		connectingRef.current = false;
		setAction('cancel');
		const starting = pendingStartRef.current;
		pendingStartRef.current = null;
		const loginId = loginIdRef.current;
		loginIdRef.current = null;

		onStatusChange({
			connected: status?.connected ?? false,
			account: status?.account ?? null,
			loginAvailable: status?.loginAvailable ?? true,
			error: status?.error
		});

		try {
			const started = await starting?.catch(() => null);
			const id = started?.loginId ?? loginId;

			if (id && localApi) {
				await localApi.cancelGrokLogin(userId, id);

				if (attempt !== attemptRef.current) return;
				const next = await localApi.fetchGrokStatus(userId);

				if (attempt !== attemptRef.current) return;
				connectingRef.current = next.connected;
				onStatusChange(next);
			}
		} catch (caught) {
			if (attempt === attemptRef.current)
				setError(caughtError.parse(caught).message || 'Couldn’t cancel Grok sign-in.');
		} finally {
			if (attempt === attemptRef.current) setAction(null);
		}
	}

	async function refreshStatus() {
		if (!localApi || pending) return;
		const attempt = attemptRef.current;
		const refresh = ++refreshRef.current;
		setAction('refresh');
		setError(null);

		try {
			const next = await localApi.fetchGrokStatus(userId);

			if (attempt === attemptRef.current) onStatusChange(next);
		} catch (caught) {
			if (attempt === attemptRef.current)
				setError(caughtError.parse(caught).message || 'Couldn’t refresh Grok status.');
		} finally {
			if (refresh === refreshRef.current)
				setAction((current) => (current === 'refresh' ? null : current));
		}
	}

	async function signOut() {
		if (!localApi || pending) return;
		setAction('signOut');
		setError(null);
		setSignOutWarning(null);

		try {
			const warning = await localApi.disconnectGrok(userId);
			onSignOutWarning(warning);
			setSignOutWarning(warning);
			onStatusChange({
				connected: false,
				account: null,
				loginAvailable: status?.loginAvailable ?? true
			});
			onDisconnected();

			try {
				onStatusChange(await localApi.fetchGrokStatus(userId));
			} catch (refreshCaught) {
				setError(caughtError.parse(refreshCaught).message || 'Couldn’t refresh Grok status.');
			}
		} catch (caught) {
			setError(caughtError.parse(caught).message || 'Couldn’t sign out of Grok.');
		} finally {
			setAction(null);
		}
	}

	const shownError = error ?? status?.error ?? statusError;

	const statusLine = loading
		? 'Checking connection…'
		: statusError
			? 'Connection status unavailable'
			: connected
				? status?.account
					? `Connected as ${status.account}`
					: 'Connected'
				: 'Not connected';

	return (
		<div className="border-border rounded-xl border p-5">
			<div className="flex items-center gap-3">
				<ProviderLogo provider="grok" className="size-5" />
				<div className="min-w-0 flex-1">
					<p className="text-foreground text-[15px]">Grok Subscription</p>
					<p className="text-muted-foreground mt-0.5 text-[12px]">{statusLine}</p>
				</div>
				<button
					type="button"
					className="text-primary text-[13px] disabled:opacity-50"
					disabled={!localApi || pending || loading || (!connected && !!login)}
					onClick={() => void refreshStatus()}
				>
					{action === 'refresh' ? 'Refreshing…' : 'Refresh'}
				</button>
			</div>

			{!localApi ? (
				<p className="text-muted-foreground mt-4 text-[12px] leading-5">
					Grok is connected on the computer running Sprocket. Open Sprocket there to sign in.
				</p>
			) : action === 'cancel' ? (
				<p className="text-muted-foreground mt-4 text-[12px]" role="status">
					Cancelling sign-in…
				</p>
			) : connected ? (
				<div className="mt-5">
					<Button variant="outline" disabled={pending} onclick={() => void signOut()}>
						{action === 'signOut' ? 'Signing out…' : 'Sign out'}
					</Button>
				</div>
			) : login || action === 'signIn' ? (
				<DeviceSignInPanel
					status={
						login
							? { state: 'waiting', url: login.verificationUrl, code: login.userCode }
							: { state: 'starting' }
					}
					onCancel={() => void cancelLogin()}
				/>
			) : status?.loginAvailable === false ? (
				<p className="text-muted-foreground mt-4 text-[12px] leading-5">
					Grok sign-in is unavailable because Sprocket can’t read its saved Grok sign-in on this
					computer.
				</p>
			) : (
				<div className="mt-5">
					<Button disabled={pending || loading || !localApi} onclick={() => void startLogin()}>
						Sign in with Grok
					</Button>
				</div>
			)}

			<p className="text-muted-foreground mt-4 text-[12px] leading-5">
				Usage counts against SuperGrok or X Premium+.
			</p>
			{signOutWarning && (
				<p className="text-muted-foreground mt-4 text-[12px]" role="status">
					{signOutWarning}
				</p>
			)}
			{shownError && (
				<p className="text-destructive mt-4 text-sm" role="alert">
					{shownError}
				</p>
			)}
		</div>
	);
}
