import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '$lib/components/ui/button/button';
import ProviderLogo from '$lib/components/provider-logo';
import { z } from 'zod';
import type { GrokStatus, LocalApi } from '$lib/types/sprocket';
import { DeviceCodePrompt } from './device-sign-in';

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
	onDisconnected
}: Props) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [signOutWarning, setSignOutWarning] = useState<string | null>(null);
	const loginIdRef = useRef<string | null>(null);
	const attemptRef = useRef(0);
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
		setPending(true);
		setError(null);
		setSignOutWarning(null);

		try {
			const started = await localApi.startGrokLogin(userId);

			if (attempt !== attemptRef.current) {
				cancelOnServer(started.loginId);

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
		} catch (caught) {
			if (attempt !== attemptRef.current) return;
			setError(caughtError.parse(caught).message || 'Couldn’t start Grok sign-in.');
		} finally {
			if (attempt === attemptRef.current) setPending(false);
		}
	}

	function cancelLogin() {
		attemptRef.current += 1;
		const loginId = loginIdRef.current;
		loginIdRef.current = null;

		if (loginId) cancelOnServer(loginId);

		if (status) {
			onStatusChange({
				connected: status.connected,
				account: status.account,
				loginAvailable: status.loginAvailable,
				error: status.error
			});
		}
	}

	async function signOut() {
		if (!localApi || pending) return;
		setPending(true);
		setError(null);
		setSignOutWarning(null);

		try {
			const warning = await localApi.disconnectGrok(userId);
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

			setSignOutWarning(warning);
		} catch (caught) {
			setError(caughtError.parse(caught).message || 'Couldn’t sign out of Grok.');
		} finally {
			setPending(false);
		}
	}

	const shownError = error ?? status?.error ?? statusError;

	const statusLine = connected
		? status?.account
			? `Connected as ${status.account}`
			: 'Connected'
		: localApi && !status && !statusError
			? 'Checking configuration…'
			: 'Not configured';

	return (
		<div className="border-border rounded-xl border p-5">
			<div className="flex items-center gap-3">
				<ProviderLogo provider="grok" className="size-5" />
				<div className="min-w-0 flex-1">
					<p className="text-foreground text-[15px]">Grok Subscription</p>
					<p className="text-muted-foreground mt-0.5 text-[12px]">{statusLine}</p>
				</div>
			</div>

			{!localApi ? (
				<p className="text-muted-foreground mt-4 text-[12px] leading-5">
					Grok is connected on the computer running Sprocket. Open Sprocket there to sign in.
				</p>
			) : loading && !status ? (
				<p className="text-muted-foreground mt-4 text-[12px]">Checking Grok…</p>
			) : status?.loginAvailable === false ? (
				<p className="text-muted-foreground mt-4 text-[12px] leading-5">
					Grok sign-in is unavailable because Sprocket can’t read its saved Grok sign-in on this
					computer.
				</p>
			) : connected ? (
				<div className="mt-5">
					<Button variant="outline" disabled={pending} onclick={() => void signOut()}>
						{pending ? 'Signing out…' : 'Sign out'}
					</Button>
				</div>
			) : login ? (
				<div className="mt-5">
					<DeviceCodePrompt
						url={login.verificationUrl}
						code={login.userCode}
						onCancel={cancelLogin}
					/>
				</div>
			) : (
				<div className="mt-5">
					<Button disabled={pending || loading || !localApi} onclick={() => void startLogin()}>
						{pending ? 'Starting…' : 'Sign in with Grok'}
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
