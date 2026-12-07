import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useAction, useConvex, useMutation } from 'convex/react';
import { ConvexError } from 'convex/values';
import { Check, Copy } from 'lucide-react';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import type { RemoteMcpIntegration } from '../../../../../../integrations/catalog';
import { useCopyFeedback } from '$lib/components/use-copy-feedback';
import { inputClass, primaryButtonClass, secondaryButtonClass } from './connector-parts';
import { caughtMessage } from './use-connectors';
import { waitForMcpConnector } from './mcp-connectors-client';

const clientRequiredError = z.object({
	code: z.literal('client_required'),
	callbackUrl: z.string().optional()
});

const X_INTEGRATION_ID = 'built-in:x';

type OAuthStatus = 'ready' | 'starting' | 'client_required' | 'authorizing';

export type McpOAuthTarget = { integrationId: string } | { catalog: RemoteMcpIntegration };

type McpOAuthParts = { button: ReactNode; details: ReactNode };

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
export function useMcpOAuth(target: McpOAuthTarget | null): McpOAuthParts {
	const convex = useConvex();
	const addRemote = useAction(api.mcpServers.add);
	const setEnabled = useMutation(api.integrations.setEnabled);
	const startOAuth = useAction(api.mcpServers.startOAuth);
	const formId = useId();

	const [status, setStatus] = useState<OAuthStatus>('ready');

	const [clientId, setClientId] = useState('');
	const [clientSecret, setClientSecret] = useState('');
	const [callbackUrl, setCallbackUrl] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	async function connect(event: FormEvent) {
		event.preventDefault();

		if (!target) return;
		const needsClient = status === 'client_required';
		const bridge = window.sprocketDesktopBridge;
		const loginWindow = bridge ? null : window.open('about:blank', '_blank');
		setStatus('starting');
		setError(null);

		try {
			if (!bridge && !loginWindow) throw new Error('Allow popups to connect this server.');

			if (loginWindow) loginWindow.opener = null;

			const integrationId =
				'integrationId' in target ? target.integrationId : target.catalog.integrationId;

			if ('catalog' in target) {
				await addRemote({ integrationId });
				const server = await waitForMcpConnector(convex, integrationId);

				if (server.status === 'connected') {
					loginWindow?.close();
					setStatus('ready');

					return;
				}
			} else {
				await setEnabled({ id: integrationId, enabled: true });
			}

			const { authorizationUrl } = await startOAuth({
				integrationId,
				...(needsClient && {
					client: { clientId: clientId.trim(), clientSecret: clientSecret.trim() || undefined }
				})
			});

			if (bridge) await bridge.openExternal(authorizationUrl);
			else loginWindow?.location.replace(authorizationUrl);
			setClientSecret('');
			setStatus('authorizing');
		} catch (caught) {
			loginWindow?.close();

			const required =
				caught instanceof ConvexError ? clientRequiredError.safeParse(caught.data) : null;

			const requiresClient = required?.success === true;
			const stayOnClient = requiresClient || needsClient;

			setCallbackUrl((current) => {
				if (required?.success) return required.data.callbackUrl ?? current;

				return stayOnClient ? current : null;
			});
			setStatus(stayOnClient ? 'client_required' : 'ready');
			setError(requiresClient ? null : caughtMessage.parse(caught) || 'Couldn’t start sign-in.');
		}
	}

	if (!target) return { button: null, details: null };

	const integrationId =
		'integrationId' in target ? target.integrationId : target.catalog.integrationId;

	const isX = integrationId === X_INTEGRATION_ID;

	const button = (
		<button
			type="submit"
			form={formId}
			className={primaryButtonClass}
			disabled={status === 'starting'}
		>
			{status === 'starting'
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
				</p>
			)}
			{error && (
				<p role="alert" className="text-destructive text-[12px]">
					{error}
				</p>
			)}
		</form>
	);

	return { button, details };
}
