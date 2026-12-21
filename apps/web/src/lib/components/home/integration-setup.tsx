import {
	useEffect,
	useEffectEvent,
	useRef,
	useState,
	useSyncExternalStore,
	type FormEvent,
	type ReactNode
} from 'react';
import { LoaderCircle } from 'lucide-react';
import { useAction, useConvex, useMutation, useQuery } from 'convex/react';
import { ConvexError } from 'convex/values';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import {
	builtInId,
	hasRemoteMcp,
	remoteMcpIntegration,
	type IntegrationPackage
} from '../../../../../../integrations/catalog';
import type { IntegrationBundleStatus, LocalApi } from '$lib/types/sprocket';
import QrCode from '$lib/components/qr-code';
import { inputClass, primaryButtonClass, secondaryButtonClass } from './connector-parts';
import { CallbackUrl } from './callback-url';
import { CopyButton, DeviceCodePrompt, ExternalTextLink } from './device-sign-in';
import { waitForServer, type RemoteMcpServer } from './mcp-connectors-client';
import { caughtMessage } from './use-connectors';

export type IntegrationSetupApi = Pick<
	LocalApi,
	| 'fetchIntegrationBundle'
	| 'installIntegration'
	| 'uninstallIntegration'
	| 'submitIntegrationCode'
	| 'cancelIntegrationSignIn'
>;

/** What Install sets up: local software and its CLI sign-in, a remote MCP server, or both. */
export type SetupTarget = {
	/** The account preference ID, which is also the remote MCP server's ID. */
	integrationId: string;
	name: string;
	/** The bare catalog ID of the software this computer installs. */
	softwareId: string | null;
	remote: boolean;
};

export function setupTarget(entry: IntegrationPackage): SetupTarget {
	return {
		integrationId: builtInId(entry),
		name: entry.name,
		softwareId: entry.installer ? entry.id : null,
		remote: hasRemoteMcp(entry)
	};
}

const POLL_MS = 1_000;

/** Matches how long Convex keeps an OAuth state. */
const AUTHORIZATION_TIMEOUT_MS = 10 * 60_000;

const clientRequiredError = z.object({
	code: z.literal('client_required'),
	callbackUrl: z.string().optional()
});

type Step =
	| { step: 'idle' }
	| { step: 'googlePrivacy'; readOnly: boolean }
	| { step: 'installing' }
	| { step: 'uninstalling' }
	| { step: 'authorizing'; url: string }
	| { step: 'clientRequired'; callbackUrl: string | null };

type Progress = { step: Step; error: string | null };

type OAuthClient = { clientId: string; clientSecret?: string };

class Canceled extends Error {}

const IDLE: Progress = { step: { step: 'idle' }, error: null };

/**
 * In-flight setups, keyed by account and integration ID. They outlive the component that started them,
 * so the list row, the detail panel, and an agent's question all show the same setup.
 */
const setups = {
	progress: new Map<string, Progress>(),
	running: new Map<string, AbortController>(),
	listeners: new Set<() => void>(),
	update(id: string, change: Partial<Progress>) {
		this.progress.set(id, { ...(this.progress.get(id) ?? IDLE), ...change });

		for (const listener of this.listeners) listener();
	},
	subscribe(listener: () => void) {
		setups.listeners.add(listener);

		return () => setups.listeners.delete(listener);
	}
};

function pause(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);

		signal.addEventListener(
			'abort',
			() => {
				clearTimeout(timer);
				reject(new Canceled());
			},
			{ once: true }
		);
	});
}

/**
 * Opens each provider sign-in page once. Browsers block new windows once the Install click is
 * stale, so the status panel also links the page.
 */
function signInOpener() {
	let shown: string | null = null;

	return (url: string) => {
		if (shown === url) return;
		shown = url;
		const bridge = window.sprocketDesktopBridge;

		if (bridge) void bridge.openExternal(url);
		else if (navigator.userActivation?.isActive !== false) window.open(url, '_blank', 'noopener');
	};
}

export function useIntegrationSetup({
	target,
	userId,
	localApi,
	bundle,
	onBundle
}: {
	target: SetupTarget;
	userId: string;
	localApi: IntegrationSetupApi | null;
	bundle: IntegrationBundleStatus | undefined;
	onBundle: (bundle: IntegrationBundleStatus) => void;
}) {
	const convex = useConvex();
	const servers = useQuery(api.mcpServers.listMine, target.remote ? {} : 'skip');
	const addServer = useAction(api.mcpServers.add);
	const startOAuth = useAction(api.mcpServers.startOAuth);
	const removeServer = useAction(api.mcpServers.remove);
	const setEnabled = useMutation(api.integrations.setEnabled);
	const { integrationId } = target;
	// Without Sprocket on this computer, only the account-level remote server can be managed.
	const softwareId = localApi ? target.softwareId : null;
	const key = `${userId}:${integrationId}`;

	const { step, error } = useSyncExternalStore(
		setups.subscribe,
		() => setups.progress.get(key) ?? IDLE
	);

	const update = (change: Partial<Progress>) => setups.update(key, change);
	const server = servers?.find((candidate) => candidate.integrationId === integrationId);
	const softwareInstalled = softwareId ? bundle?.state === 'installed' : target.remote;
	const installed = softwareInstalled && (!target.remote || server?.status === 'connected');
	const loading = (softwareId !== null && !bundle) || (target.remote && servers === undefined);

	const busy =
		step.step === 'installing' ||
		step.step === 'uninstalling' ||
		step.step === 'authorizing' ||
		bundle?.state === 'installing' ||
		bundle?.state === 'signingIn';

	function requireLocalApi() {
		if (!localApi) throw new Error(`Open Sprocket on your computer to install ${target.name}.`);

		return localApi;
	}

	async function installSoftware(
		id: string,
		openSignIn: (url: string) => void,
		signal: AbortSignal
	) {
		const api = requireLocalApi();
		let status = await api.installIntegration(userId, id);

		for (;;) {
			onBundle(status);

			if (status.state === 'signingIn' && status.prompt?.kind === 'link') {
				openSignIn(status.prompt.url);
			}

			if (status.state !== 'installing' && status.state !== 'signingIn') break;
			await pause(POLL_MS, signal);
			status = await api.fetchIntegrationBundle(userId, id);
		}

		return status.state === 'installed';
	}

	async function connectServer(
		openSignIn: (url: string) => void,
		signal: AbortSignal,
		client?: OAuthClient
	) {
		if (!server) {
			try {
				await addServer({ integrationId });
			} catch (caught) {
				// The add may have failed because another tab added the server, which must stay.
				await uninstallSoftware();

				throw caught;
			}
		}

		const added = await waitForServer(convex, integrationId, (found) => found !== undefined);

		if (added !== 'timeout' && added?.status === 'connected') return;
		let authorizationUrl: string;

		try {
			({ authorizationUrl } = await startOAuth({ integrationId, client }));
		} catch (caught) {
			if (signal.aborted) {
				await uninstallAll();

				throw new Canceled();
			}

			const required =
				caught instanceof ConvexError ? clientRequiredError.safeParse(caught.data) : null;

			if (!required?.success) {
				// A rejected client stays correctable in its form; Cancel there uninstalls.
				if (!client) await uninstallAll();

				throw caught;
			}

			update({ step: { step: 'clientRequired', callbackUrl: required.data.callbackUrl ?? null } });

			return;
		}

		if (signal.aborted) {
			await uninstallAll();

			throw new Canceled();
		}

		openSignIn(authorizationUrl);
		update({ step: { step: 'authorizing', url: authorizationUrl } });

		let finished: RemoteMcpServer | undefined | 'timeout';

		try {
			finished = await waitForServer(
				convex,
				integrationId,
				(found) => found === undefined || found.status === 'connected',
				{ signal, timeoutMs: AUTHORIZATION_TIMEOUT_MS }
			);
		} catch (caught) {
			await uninstallAll();

			throw signal.aborted ? new Canceled() : caught;
		}

		if (finished !== 'timeout' && finished?.status === 'connected') return;
		// Convex already removed a server whose sign-in failed; a timeout leaves it behind.
		await uninstallAll();

		throw new Error(`Signing in to ${target.name} didn’t finish, so it was uninstalled.`);
	}

	async function uninstallSoftware() {
		if (softwareId) onBundle(await requireLocalApi().uninstallIntegration(userId, softwareId));
	}

	async function uninstallAll() {
		await uninstallSoftware();

		if (target.remote) await removeServer({ integrationId });
	}

	async function install(options: { client?: OAuthClient; googleConfirmed?: boolean } = {}) {
		if (setups.running.has(key)) return;
		const endpoint = remoteMcpIntegration(integrationId)?.url;
		const people = endpoint === 'https://people.googleapis.com/mcp/v1';

		if ((people || endpoint?.endsWith('mcp.googleapis.com/mcp/v1')) && !options.googleConfirmed) {
			update({ step: { step: 'googlePrivacy', readOnly: people }, error: null });

			return;
		}

		const controller = new AbortController();
		setups.running.set(key, controller);
		const openSignIn = signInOpener();

		// A retry with an OAuth client keeps its form, so a rejected client can be corrected.
		if (options.client) update({ error: null });
		else update({ step: { step: 'installing' }, error: null });

		try {
			await setEnabled({ id: integrationId, enabled: true });

			if (softwareId && !(await installSoftware(softwareId, openSignIn, controller.signal))) {
				return;
			}

			if (target.remote) await connectServer(openSignIn, controller.signal, options.client);
		} catch (caught) {
			if (caught instanceof Canceled) return;

			if (!controller.signal.aborted) {
				update({ error: caughtMessage.parse(caught) || `Couldn’t install ${target.name}.` });

				return;
			}

			// A cancel that a failure overtook still uninstalls, as the canceled steps would have.
			try {
				await uninstallAll();
			} catch (cleanup) {
				update({ error: caughtMessage.parse(cleanup) || `Couldn’t uninstall ${target.name}.` });
			}
		} finally {
			setups.running.delete(key);
			const current = setups.progress.get(key)?.step;

			if (current?.step !== 'clientRequired') update({ step: { step: 'idle' } });
		}
	}

	async function uninstall() {
		update({ step: { step: 'uninstalling' }, error: null });

		try {
			await uninstallAll();
		} catch (caught) {
			update({ error: caughtMessage.parse(caught) || `Couldn’t uninstall ${target.name}.` });
		} finally {
			update({ step: { step: 'idle' } });
		}
	}

	async function cancel() {
		if (step.step === 'googlePrivacy') {
			update(IDLE);

			return;
		}

		const running = setups.running.get(key);
		running?.abort();

		// Canceling a sign-in uninstalls what Install set up, as a failed one does. A pending retry
		// uninstalls once it stops and stays busy until then.
		if (step.step === 'clientRequired') {
			if (running) update({ step: { step: 'uninstalling' } });
			else await uninstall();
		}

		if (softwareId && bundle?.state === 'signingIn') {
			try {
				onBundle(await requireLocalApi().cancelIntegrationSignIn(userId, softwareId));
			} catch (caught) {
				update({ error: caughtMessage.parse(caught) || 'Couldn’t cancel signing in.' });
			}
		}
	}

	async function submitCode(code: string) {
		if (!softwareId) return;
		onBundle(await requireLocalApi().submitIntegrationCode(userId, softwareId, code));
	}

	return {
		target,
		bundle,
		server,
		installed,
		loading,
		busy,
		step,
		error,
		// Local software can only be installed or removed from this computer's Sprocket.
		manageable: !target.softwareId || localApi !== null,
		install,
		uninstall,
		cancel,
		submitCode
	};
}

export type IntegrationSetup = ReturnType<typeof useIntegrationSetup>;

/** Starts Install once, for a server the user just added. */
export function useInstallOnMount(setup: IntegrationSetup, installOnMount: boolean) {
	const start = useEffectEvent(() => void setup.install());
	const started = useRef(false);

	useEffect(() => {
		if (!installOnMount || started.current) return;
		started.current = true;
		start();
	}, [installOnMount]);
}

/** Install or Uninstall, after the account switch once the integration is installed. */
export function IntegrationSetupAction({
	setup,
	enablement
}: {
	setup: IntegrationSetup;
	enablement?: ReactNode;
}) {
	const { bundle, installed, loading, busy, step } = setup;

	if (step.step === 'googlePrivacy' && !installed) {
		return (
			<div className="bg-hover-fill/60 max-w-80 space-y-2 rounded-lg p-3 text-left text-[13px]">
				<p>
					With your permission, Sprocket can{' '}
					{step.readOnly
						? 'read your Google contacts, profile, and Workspace directory'
						: `read and change ${setup.target.name} data`}{' '}
					and send relevant data to the AI providers you enabled to carry out your requests.
					Providers you connect with your own accounts handle it under those accounts&apos; terms.
				</p>
				<p>
					Google data may appear in synced and local thread history. Disconnecting does not delete
					that history.
				</p>
				<p>
					Sprocket never uses Google data to train AI models. Its use of data from Google APIs
					adheres to the{' '}
					<ExternalTextLink href="https://developers.google.com/terms/api-services-user-data-policy">
						Google API Services User Data Policy
					</ExternalTextLink>
					, including the Limited Use requirements.
				</p>
				<ExternalTextLink href="https://usesprocket.dev/privacy">Privacy policy</ExternalTextLink>
				<div className="flex flex-wrap items-center gap-3">
					<button
						type="button"
						className={primaryButtonClass}
						disabled={loading || busy}
						onClick={() => void setup.install({ googleConfirmed: true })}
					>
						Continue to Google
					</button>
					<CancelLink onCancel={() => void setup.cancel()} />
				</div>
			</div>
		);
	}

	const label =
		step.step === 'uninstalling'
			? 'Uninstalling…'
			: bundle?.state === 'signingIn' || step.step === 'authorizing'
				? 'Signing in…'
				: busy
					? 'Installing…'
					: installed
						? 'Uninstall'
						: 'Install';

	return (
		<>
			{installed && enablement}
			<div className="flex min-w-0 flex-col items-end gap-1.5">
				<button
					type="button"
					className={installed ? secondaryButtonClass : primaryButtonClass}
					disabled={loading || busy || !setup.manageable || step.step === 'clientRequired'}
					onClick={() => void (installed ? setup.uninstall() : setup.install())}
				>
					{busy && (
						<LoaderCircle
							className="size-3.5 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					)}
					{label}
				</button>
				<IntegrationSetupStatus setup={setup} />
			</div>
		</>
	);
}

function IntegrationSetupStatus({ setup }: { setup: IntegrationSetup }) {
	const { bundle, step, error } = setup;
	const cancel = () => void setup.cancel();

	if (bundle?.state === 'signingIn') {
		const { prompt } = bundle;

		return (
			<div className="bg-hover-fill/60 w-full max-w-80 rounded-lg p-3 text-left">
				{prompt?.kind === 'qr' ? (
					<QrPrompt name={setup.target.name} qr={prompt.qr} onCancel={cancel} />
				) : prompt?.kind === 'slashCommand' ? (
					<SlashCommandPrompt setup={setup} command={prompt.command} onCancel={cancel} />
				) : prompt?.kind === 'link' ? (
					<div className="space-y-3">
						<DeviceCodePrompt url={prompt.url} code={prompt.code} onCancel={cancel} />
						{prompt.acceptsCode && <CodeForm setup={setup} source={hostOf(prompt.url)} />}
					</div>
				) : prompt?.kind === 'finishing' ? (
					<div className="flex items-center gap-3">
						<span className="text-muted-foreground text-[12px]">Signed in. Finishing setup…</span>
						<CancelLink onCancel={cancel} />
					</div>
				) : (
					<p className="text-muted-foreground text-[12px]">Starting sign-in…</p>
				)}
			</div>
		);
	}

	if (step.step === 'authorizing') {
		return (
			<div className="bg-hover-fill/60 w-full max-w-80 space-y-2 rounded-lg p-3 text-left">
				<p className="text-muted-foreground text-[12px]">
					Finish signing in to {setup.target.name} in your browser.
				</p>
				<div className="flex items-center gap-3">
					<ExternalTextLink href={step.url}>{`Open ${hostOf(step.url)}`}</ExternalTextLink>
					<CancelLink onCancel={cancel} />
				</div>
			</div>
		);
	}

	if (step.step === 'clientRequired') {
		return <ClientForm setup={setup} callbackUrl={step.callbackUrl} />;
	}

	const message = error ?? (bundle?.state === 'failed' ? bundle.error : null);

	return message ? (
		<p role="alert" className="text-destructive max-w-80 text-right text-[12px]">
			{message}
		</p>
	) : null;
}

function hostOf(url: string) {
	return URL.canParse(url) ? new URL(url).host : 'the sign-in page';
}

function QrPrompt({ name, qr, onCancel }: { name: string; qr: string; onCancel: () => void }) {
	return (
		<div className="space-y-3">
			<p className="text-muted-foreground text-[12px] leading-5">
				Scan with {name} on your phone under Linked devices, then keep this open until it finishes.
			</p>
			<QrCode value={qr} label={`QR code to sign in to ${name}`} className="size-44" />
			<div className="flex items-center gap-3">
				<span className="text-muted-foreground text-[12px]">Waiting for scan…</span>
				<CancelLink onCancel={onCancel} />
			</div>
		</div>
	);
}

function CancelLink({ onCancel }: { onCancel: () => void }) {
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

function SlashCommandPrompt({
	setup,
	command,
	onCancel
}: {
	setup: IntegrationSetup;
	command: string;
	onCancel: () => void;
}) {
	const { name } = setup.target;

	return (
		<div className="space-y-3">
			<p className="text-muted-foreground text-[12px] leading-5">
				Send this command in any {name} channel or DM, then approve the request.
			</p>
			<div className="flex items-start gap-2">
				<code className="text-foreground min-w-0 flex-1 font-mono text-[12px] leading-5 break-all">
					{command}
				</code>
				<CopyButton text={command} label="Copy command" />
			</div>
			<CodeForm setup={setup} source={name} />
			<CancelLink onCancel={onCancel} />
		</div>
	);
}

function CodeForm({ setup, source }: { setup: IntegrationSetup; source: string }) {
	const [code, setCode] = useState('');
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setSending(true);
		setError(null);

		try {
			await setup.submitCode(code);
			setCode('');
		} catch (caught) {
			setError(caughtMessage.parse(caught) || 'Couldn’t send the code.');
		} finally {
			setSending(false);
		}
	}

	return (
		<form className="space-y-1.5" onSubmit={(event) => void submit(event)}>
			<label className="block space-y-1.5 text-[12px]">
				<span className="text-muted-foreground">Paste the code from {source}</span>
				<div className="flex gap-2">
					<input
						className={inputClass}
						type="password"
						value={code}
						onChange={(event) => setCode(event.currentTarget.value)}
						autoComplete="off"
						required
						disabled={sending}
					/>
					<button type="submit" className={primaryButtonClass} disabled={sending || !code.trim()}>
						Continue
					</button>
				</div>
			</label>
			{error && (
				<p role="alert" className="text-destructive text-[12px]">
					{error}
				</p>
			)}
		</form>
	);
}

type ClientGuide = {
	intro: string;
	create: string;
	console: { name: string; url: string };
	steps: string[];
	secret?: 'required';
};

/**
 * Services that require the user's own OAuth app. The form asks for a client secret only when the
 * guide requires one, since public clients have none.
 */
const CLIENT_GUIDES = new Map<string, ClientGuide>([
	[
		'built-in:meta-ads',
		{
			intro: 'Meta requires your own developer app for its ads server.',
			create: 'Create an app with the “Create & manage ads with ads MCP server” use case in',
			console: { name: 'Meta for Developers', url: 'https://developers.facebook.com/apps' },
			steps: [
				'Under Facebook Login for Business, add the callback URL below as a valid OAuth redirect URI.',
				'Paste its App ID below, then continue.'
			]
		}
	],
	[
		'built-in:slack',
		{
			intro: 'Slack signs in through a Slack app that you create in your workspace.',
			create: 'Create an app in',
			console: { name: 'Slack app settings', url: 'https://api.slack.com/apps?new_app=1' },
			steps: [
				'Under Agents, turn on Slack Model Context Protocol (MCP) Server.',
				'Under OAuth & Permissions, add the callback URL below as a redirect URL.',
				'Copy the Client ID and Client Secret from Basic Information, paste them below, then continue.'
			],
			secret: 'required'
		}
	],
	[
		'built-in:x',
		{
			intro: 'X requires your own developer app. X bills that app for API usage.',
			create: 'Create a Native App in the',
			console: { name: 'X Developer Console', url: 'https://developer.x.com' },
			steps: [
				'Enroll it in Pay-per-use + Production and register the callback URL below.',
				'Paste its OAuth 2.0 Client ID below, not the numeric app ID, then continue.'
			]
		}
	]
]);

function ClientForm({
	setup,
	callbackUrl
}: {
	setup: IntegrationSetup;
	callbackUrl: string | null;
}) {
	const [clientId, setClientId] = useState('');
	const [clientSecret, setClientSecret] = useState('');
	const guide = CLIENT_GUIDES.get(setup.target.integrationId);
	const secret = guide ? (guide.secret ?? 'none') : 'optional';

	return (
		<form
			className="w-full max-w-96 space-y-3 text-left"
			onSubmit={(event) => {
				event.preventDefault();
				void setup.install({
					client: { clientId: clientId.trim(), clientSecret: clientSecret.trim() || undefined }
				});
				setClientSecret('');
			}}
		>
			{guide ? (
				<div className="text-muted-foreground space-y-2 text-[12px] leading-5">
					<p>{guide.intro}</p>
					<ol className="list-decimal space-y-1 pl-4">
						<li>
							{guide.create}{' '}
							<a
								className="text-foreground underline"
								href={guide.console.url}
								rel="noreferrer"
								target="_blank"
							>
								{guide.console.name}
							</a>
							.
						</li>
						{guide.steps.map((step) => (
							<li key={step}>{step}</li>
						))}
					</ol>
				</div>
			) : (
				<p className="text-muted-foreground text-[12px] leading-5">
					Register an OAuth client with this server, then enter its details below.
				</p>
			)}
			{callbackUrl && <CallbackUrl key={callbackUrl} url={callbackUrl} />}
			{setup.error && (
				<p role="alert" className="text-destructive text-[12px]">
					{setup.error}
				</p>
			)}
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
			{secret !== 'none' && (
				<label className="block space-y-1.5 text-[12px]">
					<span>{secret === 'required' ? 'Client secret' : 'Client secret (optional)'}</span>
					<input
						className={inputClass}
						type="password"
						value={clientSecret}
						onChange={(event) => setClientSecret(event.currentTarget.value)}
						required={secret === 'required'}
						autoComplete="off"
					/>
				</label>
			)}
			<div className="flex justify-end gap-3">
				<CancelLink onCancel={() => void setup.cancel()} />
				<button type="submit" className={primaryButtonClass} disabled={!clientId.trim()}>
					Continue
				</button>
			</div>
		</form>
	);
}
