import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useAction } from 'convex/react';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { z } from 'zod';
import { api } from '@convex/_generated/api';
import Button from '$lib/components/ui/button/button';
import ProviderLogo from '$lib/components/provider-logo';
import { completionProviderLabels } from '$lib/chat/providers';
import { convexClientErrorMessage } from '$lib/convex-error';

/** Neon also needs its branch's gateway URL. */
export type ApiKeyProvider =
	FunctionArgs<typeof api.providerCredentials.saveApiKey>['provider'] | 'neon';

type ProviderConfiguration = FunctionReturnType<typeof api.providerCredentials.getMyConfiguration>;

export function providerConfigKey(
	provider: ApiKeyProvider | 'claude' | 'azure'
): keyof ProviderConfiguration {
	return provider === 'opencode-go' ? 'opencodeGo' : provider;
}

const keyPlaceholders: Record<ApiKeyProvider, string> = {
	openai: 'sk-…',
	anthropic: 'sk-ant-…',
	vercel: 'vck_…',
	openrouter: 'sk-or-…',
	opencode: 'oc_sk_…',
	'opencode-go': 'oc_sk_…',
	morph: 'sk-…',
	google: 'AIza…',
	xai: 'xai-…',
	vertex: '{"type": "service_account", …}',
	neon: 'nt_live_…'
};

function credentialNoun(provider: ApiKeyProvider) {
	if (provider === 'vertex') return 'service account key';

	return provider === 'neon' ? 'token' : 'API key';
}

const caughtError = z.instanceof(Error).catch(new Error());

export default function ApiKeyCard({
	provider,
	configured,
	loading,
	onConfiguredChange
}: {
	provider: ApiKeyProvider;
	configured: boolean;
	loading: boolean;
	onConfiguredChange: (configured: boolean) => void;
}) {
	const saveApiKey = useAction(api.providerCredentials.saveApiKey);
	const saveNeon = useAction(api.providerCredentials.saveNeon);
	const removeApiKey = useAction(api.providerCredentials.removeApiKey);
	const [baseUrl, setBaseUrl] = useState('');
	const [apiKey, setApiKey] = useState('');
	const [showKey, setShowKey] = useState(false);
	const [pending, setPending] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	const title = completionProviderLabels[provider];
	const noun = credentialNoun(provider);
	const incomplete = !apiKey.trim() || (provider === 'neon' && !baseUrl.trim());

	async function saveKey(event: FormEvent) {
		event.preventDefault();

		if (incomplete || pending) return;
		setPending(true);
		setError(null);
		setSaved(false);

		try {
			await (provider === 'neon'
				? saveNeon({ baseUrl, apiKey })
				: saveApiKey({ provider, apiKey }));
			setApiKey('');
			setShowKey(false);
			setSaved(true);
			onConfiguredChange(true);
		} catch (caught) {
			setError(
				convexClientErrorMessage(caughtError.parse(caught)) ?? `Couldn’t save the ${title} key.`
			);
		} finally {
			setPending(false);
		}
	}

	async function removeKey() {
		if (pending) return;
		setPending(true);
		setError(null);
		setSaved(false);

		try {
			await removeApiKey({ provider });
			setConfirmRemove(false);
			onConfiguredChange(false);
		} catch (caught) {
			setError(
				convexClientErrorMessage(caughtError.parse(caught)) ?? `Couldn’t remove the ${title} key.`
			);
		} finally {
			setPending(false);
		}
	}

	return (
		<section className="border-border rounded-xl border p-5" aria-label={title}>
			<div className="flex items-center gap-3">
				<ProviderLogo provider={provider} className="size-5" />
				<div className="min-w-0 flex-1">
					<p className="text-foreground text-[15px]">{title}</p>
					<p className="text-muted-foreground mt-0.5 text-[12px]">
						{loading ? 'Checking configuration…' : configured ? 'Connected' : 'Not configured'}
					</p>
				</div>
			</div>

			<form className="mt-5 space-y-3" onSubmit={(event) => void saveKey(event)}>
				{provider === 'neon' && (
					<label className="block space-y-1.5">
						<span className="text-muted-foreground text-[12px]">Base URL</span>
						<input
							value={baseUrl}
							onChange={(event) => setBaseUrl(event.currentTarget.value)}
							autoComplete="off"
							spellCheck={false}
							placeholder="https://br-…-api.ai.c-2.us-east-2.aws.neon.tech"
							disabled={pending || loading}
							className="border-border bg-hover-fill text-foreground placeholder:text-muted-foreground focus:border-ring h-10 w-full rounded-lg border px-3 font-mono text-[13px] outline-none disabled:opacity-50"
						/>
					</label>
				)}

				<label className="block space-y-1.5">
					<span className="text-muted-foreground text-[12px]">
						{noun.charAt(0).toUpperCase() + noun.slice(1)}
					</span>
					<div className="relative">
						<input
							type={showKey ? 'text' : 'password'}
							value={apiKey}
							onChange={(event) => setApiKey(event.currentTarget.value)}
							autoComplete="off"
							spellCheck={false}
							placeholder={configured ? 'Enter a replacement key' : keyPlaceholders[provider]}
							disabled={pending || loading}
							className="border-border bg-hover-fill text-foreground placeholder:text-muted-foreground focus:border-ring h-10 w-full rounded-lg border pr-10 pl-3 font-mono text-[13px] outline-none disabled:opacity-50"
						/>
						<button
							type="button"
							className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 flex w-10 items-center justify-center"
							aria-label={showKey ? `Hide ${noun}` : `Show ${noun}`}
							disabled={pending || loading}
							onClick={() => setShowKey((visible) => !visible)}
						>
							{showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
						</button>
					</div>
				</label>

				{provider === 'vertex' && (
					<p className="text-muted-foreground text-[12px] leading-5">
						Give the service account the Vertex AI User role. Sprocket sends requests to the global
						endpoint.
					</p>
				)}

				{provider === 'neon' && (
					<p className="text-muted-foreground text-[12px] leading-5">
						Paste NEON_AI_GATEWAY_BASE_URL and NEON_AI_GATEWAY_TOKEN from the AI Gateway tab of your
						project’s Connect dialog. Sprocket calls OpenAI, Claude, Gemini, and Grok models through
						it.
					</p>
				)}

				<div className="flex flex-wrap items-center gap-3">
					<Button type="submit" disabled={pending || loading || incomplete}>
						{pending ? 'Saving…' : configured ? 'Replace key' : `Connect ${noun}`}
					</Button>
					{configured && !confirmRemove ? (
						<Button
							type="button"
							variant="outline"
							disabled={pending}
							onclick={() => setConfirmRemove(true)}
						>
							Remove
						</Button>
					) : confirmRemove ? (
						<>
							<Button
								type="button"
								variant="outline"
								disabled={pending}
								onclick={() => void removeKey()}
							>
								{pending ? 'Removing…' : 'Confirm removal'}
							</Button>
							<button
								type="button"
								className="text-muted-foreground hover:text-foreground text-[13px]"
								disabled={pending}
								onClick={() => setConfirmRemove(false)}
							>
								Cancel
							</button>
						</>
					) : null}
					{saved && <span className="text-muted-foreground text-[12px]">Saved</span>}
				</div>
			</form>

			{error && (
				<p className="text-destructive mt-4 text-sm" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
