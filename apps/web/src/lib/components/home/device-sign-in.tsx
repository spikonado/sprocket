import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, LoaderCircle } from 'lucide-react';
import type { LocalApi, SignInStatus, SignInTarget } from '$lib/types/sprocket';
import { caughtMessage } from './use-connectors';

const SIGN_IN_POLL_MS = 2_000;
const WINDOW_POLL_MS = 500;

export type SignInApi = Pick<
	LocalApi,
	'fetchConnectorSignIn' | 'startConnectorSignIn' | 'cancelConnectorSignIn'
>;

type SignInOperation = {
	state: 'starting' | 'running' | 'cancelling';
	completion: PromiseWithResolvers<void>;
	request: Promise<SignInStatus>;
};

type SignInBrowser =
	| { type: 'popup'; window: Window; url: string | null }
	| { type: 'desktop'; openExternal: (url: string) => Promise<void>; url: string | null };

export function useDeviceSignIn(
	signInApi: SignInApi | null,
	userId: string,
	target: SignInTarget | null,
	onSignedIn?: () => void
) {
	const [status, setStatus] = useState<SignInStatus>({ state: 'idle' });

	const fetchStatus = useEffectEvent(() =>
		signInApi && target ? signInApi.fetchConnectorSignIn(userId, target) : null
	);

	const operation = useRef<SignInOperation | null>(null);
	const browser = useRef<SignInBrowser | null>(null);
	const mounted = useRef(true);

	function prepare() {
		if (!target || browser.current) return;
		const bridge = window.sprocketDesktopBridge;

		if (bridge) {
			browser.current = { type: 'desktop', openExternal: bridge.openExternal, url: null };

			return;
		}

		const popup = window.open('about:blank', '_blank');

		if (!popup) {
			throw new Error('Your browser blocked the sign-in window. Allow popups and try again.');
		}

		popup.opener = null;
		browser.current = { type: 'popup', window: popup, url: null };
	}

	function release() {
		if (browser.current?.type === 'popup') browser.current.window.close();
		browser.current = null;
	}

	async function stop(error: string) {
		const current = operation.current;

		if (current?.state === 'cancelling') return;

		if (current) current.state = 'cancelling';
		release();

		try {
			// Cancelling before the machine has started would leave its sign-in running.
			await current?.request.catch(() => {});

			if (signInApi && target) await signInApi.cancelConnectorSignIn(userId, target);
		} catch (caught) {
			error = caughtMessage.parse(caught) || 'Couldn’t cancel the sign-in.';
		} finally {
			operation.current = null;
			setStatus({ state: 'failed', error });
			current?.completion.reject(new Error(error));
		}
	}

	function receive(next: SignInStatus) {
		setStatus(next);

		if (next.state === 'failed') {
			release();
			operation.current?.completion.reject(new Error(next.error));
			operation.current = null;
		} else if (next.state === 'idle') {
			release();
			operation.current?.completion.resolve();
			operation.current = null;
			onSignedIn?.();
		} else if (next.state === 'waiting') {
			const reserved = browser.current;

			if (!reserved || reserved.url === next.url) return;
			reserved.url = next.url;

			try {
				if (reserved.type === 'desktop') {
					void reserved
						.openExternal(next.url)
						.catch((caught) =>
							stop(caughtMessage.parse(caught) || 'Couldn’t open the sign-in page.')
						);
				} else {
					if (reserved.window.closed) throw new Error('The sign-in window was closed.');
					reserved.window.location.replace(next.url);
				}
			} catch (caught) {
				void stop(caughtMessage.parse(caught) || 'Couldn’t open the sign-in page.');
			}
		}
	}

	const receivePolled = useEffectEvent(receive);
	const stopPolled = useEffectEvent(stop);

	useEffect(() => {
		mounted.current = true;

		return () => {
			mounted.current = false;
			release();

			if (operation.current) void stopPolled('Sign-in was cancelled.');
		};
	}, []);

	useEffect(() => {
		if (status.state !== 'starting' && status.state !== 'waiting') return;

		const timer = setInterval(() => {
			if (browser.current?.type === 'popup' && browser.current.window.closed) {
				const current = operation.current;
				fetchStatus()?.then(
					(next) => {
						if (operation.current !== current || current?.state === 'cancelling') return;

						if (next.state === 'idle') receivePolled(next);
						else void stopPolled('The sign-in window was closed.');
					},
					() => void stopPolled('The sign-in window was closed.')
				);
			}
		}, WINDOW_POLL_MS);

		return () => clearInterval(timer);
	}, [status.state]);

	useEffect(() => {
		let stopped = false;
		fetchStatus()?.then(
			(current) => {
				if (
					!stopped &&
					!operation.current &&
					(current.state === 'starting' || current.state === 'waiting')
				) {
					setStatus(current);
				}
			},
			() => {}
		);

		return () => {
			stopped = true;
		};
	}, []);

	useEffect(() => {
		if (status.state !== 'starting' && status.state !== 'waiting') return;
		const current = operation.current;
		let stopped = false;

		const timer = setTimeout(() => {
			if (operation.current !== current || (current && current.state !== 'running')) return;

			fetchStatus()?.then(
				(next) => {
					if (stopped || operation.current !== current || current?.state === 'cancelling') return;
					receivePolled(next);
				},
				(caught) => {
					if (stopped || operation.current !== current || current?.state === 'cancelling') return;
					void stopPolled(caughtMessage.parse(caught) || 'Couldn’t check the sign-in.');
				}
			);
		}, SIGN_IN_POLL_MS);

		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	}, [status]);

	function start(): Promise<void> {
		if (operation.current) return operation.current.completion.promise;

		if (!mounted.current) return Promise.reject(new Error('Sign-in was cancelled.'));

		if (!signInApi || !target) return Promise.reject(new Error('Sign-in is unavailable.'));

		try {
			prepare();

			if (browser.current?.type === 'popup' && browser.current.window.closed) {
				throw new Error('The sign-in window was closed.');
			}
		} catch (caught) {
			release();
			const error = caughtMessage.parse(caught) || 'Couldn’t open the sign-in page.';
			setStatus({ state: 'failed', error });

			return Promise.reject(new Error(error));
		}

		setStatus({ state: 'starting' });

		const current: SignInOperation = {
			state: 'starting',
			completion: Promise.withResolvers<void>(),
			request: signInApi.startConnectorSignIn(userId, target)
		};

		operation.current = current;

		void current.request.then(
			(started) => {
				if (operation.current === current && current.state !== 'cancelling') {
					current.state = 'running';
					receive(started);
				}
			},
			(caught) => {
				if (operation.current === current && current.state !== 'cancelling') {
					receive({
						state: 'failed',
						error: caughtMessage.parse(caught) || 'Couldn’t start the sign-in.'
					});
				}
			}
		);

		return current.completion.promise;
	}

	function cancel() {
		return stop('Sign-in was cancelled.');
	}

	const running =
		operation.current !== null || status.state === 'starting' || status.state === 'waiting';

	return { status, running, prepare, release, start, cancel };
}

export function DeviceSignInPanel({
	status,
	onCancel,
	showLink = true
}: {
	status: SignInStatus;
	onCancel: () => void;
	showLink?: boolean;
}) {
	if (status.state === 'idle') return null;

	if (status.state === 'failed') {
		return (
			<p role="alert" className="text-destructive mt-3 text-[12px] leading-5">
				{status.error}
			</p>
		);
	}

	return (
		<div className="bg-hover-fill/60 mt-3 rounded-lg p-3">
			{status.state === 'starting' ? (
				<div className="flex items-center gap-3">
					<span className="text-muted-foreground inline-flex items-center gap-1.5 text-[12px]">
						<LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
						Starting sign-in…
					</span>
					<CancelButton onCancel={onCancel} />
				</div>
			) : (
				<DeviceCodePrompt
					url={status.url}
					code={status.code}
					onCancel={onCancel}
					showLink={showLink}
				/>
			)}
		</div>
	);
}

export function DeviceCodePrompt({
	url,
	code,
	onCancel,
	showLink = true
}: {
	url: string;
	code: string | null;
	onCancel?: () => void;
	showLink?: boolean;
}) {
	const host = URL.canParse(url) ? new URL(url).host : 'the sign-in page';

	return (
		<div className="space-y-3">
			<p className="text-muted-foreground text-[12px]">
				{code ? `Enter this code on ${host}` : `Finish signing in on ${host}`}
			</p>
			{code && (
				<div className="flex items-center gap-2">
					<p className="text-foreground font-mono text-[20px] tracking-[0.2em]">{code}</p>
					<CopyCodeButton code={code} />
				</div>
			)}
			<div className="flex flex-wrap items-center gap-3">
				{showLink && <ExternalTextLink href={url}>{`Open ${host}`}</ExternalTextLink>}
				<span className="text-muted-foreground text-[12px]">Waiting for sign-in…</span>
				{onCancel && <CancelButton onCancel={onCancel} />}
			</div>
		</div>
	);
}

export function ExternalTextLink({ href, children }: { href: string; children: string }) {
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer"
			className="text-primary inline-flex items-center gap-1 text-[13px] hover:underline"
		>
			{children}
			<ExternalLink className="size-3" aria-hidden="true" />
		</a>
	);
}

function CancelButton({ onCancel }: { onCancel: () => void }) {
	return (
		<button
			type="button"
			className="text-muted-foreground hover:text-foreground text-[13px]"
			onClick={onCancel}
		>
			Cancel
		</button>
	);
}

function CopyCodeButton({ code }: { code: string }) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 2_000);

		return () => clearTimeout(timer);
	}, [copied]);

	// Browsers hide the clipboard from plain-HTTP pages such as tailnet UIs.
	if (!('clipboard' in navigator)) return null;

	return (
		<button
			type="button"
			className="text-muted-foreground hover:text-foreground hover:bg-hover-fill flex size-7 items-center justify-center rounded-md transition"
			aria-label={copied ? 'Copied' : 'Copy code'}
			title={copied ? 'Copied' : 'Copy code'}
			onClick={() =>
				void navigator.clipboard.writeText(code).then(
					() => setCopied(true),
					() => {}
				)
			}
		>
			{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
		</button>
	);
}
