import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useAction, useConvex, useMutation } from 'convex/react';
import { ConvexError } from 'convex/values';
import { Check, Copy } from 'lucide-react';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import type { RemoteMcpIntegration } from '../../../../../../integrations/catalog';
import { useCopyFeedback } from '$lib/components/use-copy-feedback';
import { inputClass, primaryButtonClass, secondaryButtonClass } from './connector-parts';
import { caughtMessage } from './use-connectors';
import { waitForMcpAuthorization, waitForMcpConnector } from './mcp-connectors-client';
import { reserveSignInBrowser, type OpenSignIn } from './sign-in-browser';

const clientRequiredError = z.object({
	code: z.literal('client_required'),
	callbackUrl: z.string().optional()
});

const X_INTEGRATION_ID = 'built-in:x';

type OAuthStatus =
	'ready' | 'starting' | 'client_required' | 'authorizing' | 'completing' | 'cancelling';

type OAuthOperation = {
	controller: AbortController;
	browser: ReturnType<typeof reserveSignInBrowser> | null;
	request?: Promise<unknown>;
};

export type McpOAuthTarget = { integrationId: string } | { catalog: RemoteMcpIntegration };

type McpOAuthParts = {
	button: ReactNode;
	details: ReactNode;
	installing: boolean;
	connect: (event: FormEvent) => Promise<void>;
	resume: () => Promise<void>;
};

type InstallOptions = {
	install?: (openSignIn: OpenSignIn, signal: AbortSignal) => Promise<void>;
	cancelSetup?: () => Promise<void>;
	disabled?: boolean;
	onInstalled?: () => void | Promise<void>;
	complete?: () => Promise<void>;
	skipSignIn?: boolean;
};

function CallbackUrl({ url }: { url: string }) {
	const { copied, markCopied, resetCopied } = useCopyFeedback();
	const [error, setError] = useState<string | null>(null);

	async function copy() {
		resetCopied();
		setError(null);

		try {
			await navigator.clipboard.writeText(url);
			markCopied(true);
		} catch {
			setError('Couldn’t copy. Select the URL with the pointer or Tab, then copy it manually.');
		}
	}

	return (
		<div className="space-y-1.5 text-[12px]">
			<div className="flex items-center justify-between gap-3">
				<p>Callback URL</p>
				<button type="button" className={secondaryButtonClass} onClick={() => void copy()}>
					{copied ? (
						<Check className="size-3.5" aria-hidden="true" />
					) : (
						<Copy className="size-3.5" aria-hidden="true" />
					)}
					{copied ? 'Copied callback URL' : 'Copy callback URL'}
				</button>
			</div>
			<code
				className="bg-hover-fill focus-visible:ring-ring block rounded-lg p-3 break-all select-text focus-visible:ring-2"
				tabIndex={0}
				onFocus={(event) => {
					const selection = window.getSelection();
					const range = document.createRange();
					range.selectNodeContents(event.currentTarget);
					selection?.removeAllRanges();
					selection?.addRange(range);
				}}
			>
				{url}
			</code>
			{error && (
				<p className="text-muted-foreground" role="status">
					{error}
				</p>
			)}
		</div>
	);
}

/** The action goes in the card header; `details` holds the fields and status below it. */
export function useMcpOAuth(
	target: McpOAuthTarget | null,
	options: InstallOptions = {}
): McpOAuthParts {
	const convex = useConvex();
	const addRemote = useAction(api.mcpServers.add);
	const removeRemote = useAction(api.mcpServers.remove);
	const setEnabled = useMutation(api.integrations.setEnabled);
	const startOAuth = useAction(api.mcpServers.startOAuth);
	const formId = useId();

	const [status, setStatus] = useState<OAuthStatus>('ready');

	const [clientId, setClientId] = useState('');
	const [clientSecret, setClientSecret] = useState('');
	const [callbackUrl, setCallbackUrl] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
	const operation = useRef<OAuthOperation | null>(null);

	useEffect(() => () => operation.current?.controller.abort(), []);

	async function rollback(integrationId: string) {
		const cleanup = await Promise.allSettled([
			Promise.resolve().then(() => removeRemote({ integrationId })),
			Promise.resolve().then(() => options.cancelSetup?.())
		]);

		const failure = cleanup.find((result) => result.status === 'rejected');

		if (failure) throw failure.reason;
	}

	async function connect(event: FormEvent) {
		event.preventDefault();
		await run();
	}

	async function run(resuming = false) {
		if (!target || operation.current) return;
		const needsClient = status === 'client_required';
		const active: OAuthOperation = { controller: new AbortController(), browser: null };
		operation.current = active;
		const signal = active.controller.signal;
		setStatus('starting');
		setError(null);

		const integrationId =
			'integrationId' in target ? target.integrationId : target.catalog.integrationId;

		let committed = false;

		try {
			if (!options.skipSignIn) active.browser = reserveSignInBrowser(resuming);

			const openSignIn: OpenSignIn = async (url) => {
				signal.throwIfAborted();
				setAuthorizationUrl(url);
				await active.browser?.openSignIn(url);
			};

			if (!needsClient) {
				active.request = options.install?.(openSignIn, signal);
				await active.request;
			}

			signal.throwIfAborted();

			const existing =
				resuming || needsClient
					? (await convex.query(api.mcpServers.listMine, {})).find(
							(server) => server.integrationId === integrationId
						)
					: undefined;

			signal.throwIfAborted();

			if ('catalog' in target && !existing) {
				active.request = addRemote({ integrationId });
			} else {
				active.request = setEnabled({ id: integrationId, enabled: true });
			}

			await active.request;
			signal.throwIfAborted();

			const server = await waitForMcpConnector(convex, integrationId, signal);
			signal.throwIfAborted();

			if (server.status === 'connected') {
				setStatus('completing');
				await options.complete?.();
				committed = true;
				signal.throwIfAborted();
				active.browser?.close();
				setStatus('ready');
				await options.onInstalled?.();

				return;
			}

			const oauthRequest = startOAuth({
				integrationId,
				...(needsClient && {
					client: { clientId: clientId.trim(), clientSecret: clientSecret.trim() || undefined }
				})
			});

			active.request = oauthRequest;
			const { authorizationUrl } = await oauthRequest;
			signal.throwIfAborted();

			await openSignIn(authorizationUrl);
			setClientSecret('');
			setStatus('authorizing');
			await waitForMcpAuthorization(convex, integrationId, active.browser?.window ?? null, signal);
			signal.throwIfAborted();
			setStatus('completing');
			await options.complete?.();
			committed = true;
			signal.throwIfAborted();
			active.browser?.close();
			setStatus('ready');
			await options.onInstalled?.();
		} catch (caught) {
			if (signal.aborted) return;
			active.browser?.close();

			const required =
				caught instanceof ConvexError ? clientRequiredError.safeParse(caught.data) : null;

			const requiresClient = required?.success === true;
			let cleanupError: unknown;

			if (!requiresClient && !committed) {
				try {
					await rollback(integrationId);
				} catch (caughtCleanup) {
					cleanupError = caughtCleanup;
				}
			}

			setCallbackUrl((current) => {
				if (required?.success) return required.data.callbackUrl ?? current;

				return null;
			});
			setStatus(requiresClient ? 'client_required' : 'ready');
			setError(
				requiresClient
					? null
					: caughtMessage.parse(cleanupError ?? caught) || 'Couldn’t install integration.'
			);
		} finally {
			if (operation.current === active) operation.current = null;
		}
	}

	async function cancel() {
		if (!target) return;
		const active = operation.current;
		active?.controller.abort();
		active?.browser?.close();
		setStatus('cancelling');

		try {
			await active?.request?.catch(() => {});
			await rollback(
				'integrationId' in target ? target.integrationId : target.catalog.integrationId
			);
			setStatus('ready');
		} catch (caught) {
			setError(caughtMessage.parse(caught) || 'Couldn’t cancel installation.');
			setStatus('ready');
		}
	}

	const resume = () => run(true);

	const installing = status !== 'ready';

	if (!target) return { button: null, details: null, installing, connect, resume };

	const integrationId =
		'integrationId' in target ? target.integrationId : target.catalog.integrationId;

	const isX = integrationId === X_INTEGRATION_ID;

	const button = (
		<button
			type="submit"
			form={formId}
			className={primaryButtonClass}
			disabled={options.disabled || (status !== 'ready' && status !== 'client_required')}
		>
			{status !== 'ready' && status !== 'client_required'
				? 'Installing…'
				: isX && status === 'client_required'
					? 'Continue'
					: 'Install'}
		</button>
	);

	const details = (
		<form
			id={formId}
			className="space-y-3 px-5 pb-5 empty:hidden"
			onSubmit={(event) => void connect(event)}
		>
			{status === 'client_required' && (
				<>
					{isX ? (
						<div className="text-muted-foreground space-y-2 text-[12px] leading-5">
							<p>X requires your own developer app. X bills that app for API usage.</p>
							<ol className="list-decimal space-y-1 pl-4">
								<li>
									Create a Native App in the{' '}
									<a
										className="text-foreground underline"
										href="https://developer.x.com"
										rel="noreferrer"
										target="_blank"
									>
										X Developer Console
									</a>
									.
								</li>
								<li>Enroll it in Pay-per-use + Production and register the callback URL below.</li>
								<li>Paste its OAuth 2.0 Client ID below, not the numeric app ID, then continue.</li>
							</ol>
						</div>
					) : (
						<p className="text-muted-foreground text-[12px] leading-5">
							Register an OAuth client with this server, then enter its details below.
						</p>
					)}
					{callbackUrl && <CallbackUrl key={callbackUrl} url={callbackUrl} />}
					<label className="block space-y-1.5 text-[12px]">
						<span>Client ID</span>
						<input
							className={inputClass}
							value={clientId}
							onChange={(event) => setClientId(event.currentTarget.value)}
							required
							autoComplete="off"
						/>
					</label>
					{!isX && (
						<label className="block space-y-1.5 text-[12px]">
							<span>Client secret (optional)</span>
							<input
								className={inputClass}
								type="password"
								value={clientSecret}
								onChange={(event) => setClientSecret(event.currentTarget.value)}
								autoComplete="off"
							/>
						</label>
					)}
				</>
			)}
			{status === 'authorizing' && (
				<p role="status" className="text-muted-foreground text-[12px]">
					Finish connecting in your browser. This card updates when sign-in completes.
					{authorizationUrl && (
						<a href={authorizationUrl} target="_blank" rel="noreferrer" className="ml-1 underline">
							Open sign-in page
						</a>
					)}
				</p>
			)}
			{status !== 'ready' && status !== 'completing' && status !== 'cancelling' && (
				<button type="button" className={secondaryButtonClass} onClick={() => void cancel()}>
					Cancel
				</button>
			)}
			{error && (
				<p role="alert" className="text-destructive text-[12px]">
					{error}
				</p>
			)}
		</form>
	);

	return { button, details, installing, connect, resume };
}
