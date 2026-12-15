import { action, internalQuery, type ActionCtx } from '@convex/_generated/server';
import { api, internal } from '@convex/_generated/api';
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { getExecutionRun } from '@convex/lib/auth';
import type { CompletionProvider } from '@convex/lib/validators';
import { runAcceptsNewWork } from '@convex/lib/runLease';
import { agentError } from '@convex/lib/agentErrors';
import { getProviderHandoff } from '@convex/lib/contextHandoff';
import { mintAccessToken, parseServiceAccount } from '@convex/lib/googleServiceAccount';
import {
	credentialName,
	deleteVaultObject,
	providerFetch,
	readVaultObject,
	storeVaultObject
} from '@convex/lib/workosVault';

const apiKeyProviderIds = [
	'openai',
	'anthropic',
	'vercel',
	'openrouter',
	'opencode',
	'opencode-go',
	'morph',
	'google',
	'xai'
] as const;

type ApiKeyProvider = (typeof apiKeyProviderIds)[number];

type KeyProvider = ApiKeyProvider | 'vertex';

type CredentialProvider = KeyProvider | 'claude';

const vApiKeyProvider = v.union(...apiKeyProviderIds.map((provider) => v.literal(provider)));

const vKeyProvider = v.union(vApiKeyProvider, v.literal('vertex'));

const vCredentialProvider = v.union(vKeyProvider, v.literal('claude'));

function bearer(apiKey: string): HeadersInit {
	return { authorization: `Bearer ${apiKey}` };
}

const apiKeyProviders: Record<
	ApiKeyProvider,
	{ label: string; validationUrl: string; headers: (apiKey: string) => HeadersInit }
> = {
	openai: {
		label: 'OpenAI',
		validationUrl: 'https://api.openai.com/v1/models',
		headers: bearer
	},
	anthropic: {
		label: 'Anthropic',
		validationUrl: 'https://api.anthropic.com/v1/models',
		headers: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' })
	},
	vercel: {
		label: 'Vercel AI Gateway',
		validationUrl: 'https://ai-gateway.vercel.sh/v1/credits',
		headers: bearer
	},
	openrouter: {
		label: 'OpenRouter',
		validationUrl: 'https://openrouter.ai/api/v1/key',
		headers: bearer
	},
	opencode: {
		label: 'OpenCode',
		validationUrl: 'https://opencode.ai/inference/v1/models',
		headers: bearer
	},
	'opencode-go': {
		label: 'OpenCode Go',
		validationUrl: 'https://opencode.ai/inference/go/v1/models',
		headers: bearer
	},
	morph: {
		label: 'Morph',
		// `/v1/models` accepts any `sk-` key.
		validationUrl: 'https://api.morphllm.com/api/v1/dedicated/endpoints',
		headers: bearer
	},
	google: {
		label: 'Google',
		validationUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
		headers: (apiKey) => ({ 'x-goog-api-key': apiKey })
	},
	xai: {
		label: 'xAI',
		validationUrl: 'https://api.x.ai/v1/models',
		headers: bearer
	}
};

const CLAUDE_TOKEN_PATTERN = /^sk-ant-oat01-[\w-]+$/;

const MAX_SERVICE_ACCOUNT_KEY_LENGTH = 16_384;

function vaultName(provider: CredentialProvider, userId: string) {
	return credentialName(`sprocket-${provider}-`, userId);
}

async function userCredentialName(ctx: ActionCtx, provider: CredentialProvider) {
	const identity = await ctx.auth.getUserIdentity();

	if (!identity) throw new Error('Authentication required.');

	return await vaultName(provider, identity.subject);
}

async function isConfigured(ctx: ActionCtx, provider: CredentialProvider) {
	return (await readVaultObject(await userCredentialName(ctx, provider))) !== null;
}

export const getMyConfiguration = action({
	args: {},
	returns: v.object({
		openai: v.boolean(),
		claude: v.boolean(),
		anthropic: v.boolean(),
		vercel: v.boolean(),
		openrouter: v.boolean(),
		opencode: v.boolean(),
		opencodeGo: v.boolean(),
		morph: v.boolean(),
		google: v.boolean(),
		xai: v.boolean(),
		vertex: v.boolean()
	}),
	handler: async (ctx) => {
		const [
			openai,
			claude,
			anthropic,
			vercel,
			openrouter,
			opencode,
			opencodeGo,
			morph,
			google,
			xai,
			vertex
		] = await Promise.all(
			(
				[
					'openai',
					'claude',
					'anthropic',
					'vercel',
					'openrouter',
					'opencode',
					'opencode-go',
					'morph',
					'google',
					'xai',
					'vertex'
				] as const
			).map((provider) => isConfigured(ctx, provider))
		);

		return {
			openai,
			claude,
			anthropic,
			vercel,
			openrouter,
			opencode,
			opencodeGo,
			morph,
			google,
			xai,
			vertex
		};
	}
});

async function saveApiKeyHandler(ctx: ActionCtx, provider: KeyProvider, rawApiKey: string) {
	if (provider === 'vertex') return await saveVertexKey(ctx, rawApiKey);
	const { label, validationUrl, headers } = apiKeyProviders[provider];
	const name = await userCredentialName(ctx, provider);
	const apiKey = rawApiKey.trim();

	if (!apiKey || apiKey.length > 512) throw new ConvexError(`Enter a valid ${label} API key.`);
	const response = await providerFetch(validationUrl, { headers: headers(apiKey) });

	// Google answers an invalid key with 400.
	if (response.status === 400 || response.status === 401 || response.status === 403) {
		throw new ConvexError(`${label} rejected this API key.`);
	}

	if (!response.ok) {
		throw new ConvexError(`${label} could not validate this API key. Try again in a moment.`);
	}

	await storeVaultObject(name, apiKey);
	await ctx.runMutation(api.uiPreferences.enableProvider, { provider });

	return null;
}

async function saveVertexKey(ctx: ActionCtx, rawKey: string) {
	const name = await userCredentialName(ctx, 'vertex');

	const account =
		rawKey.length <= MAX_SERVICE_ACCOUNT_KEY_LENGTH ? parseServiceAccount(rawKey) : null;

	if (!account) throw new ConvexError('Paste the JSON key of a Google Cloud service account.');
	const token = await mintAccessToken(account);

	if (!token) throw new ConvexError('Google rejected this service account key.');
	await storeVaultObject(name, JSON.stringify(account));
	await ctx.runMutation(api.uiPreferences.enableProvider, { provider: 'vertex' });

	return null;
}

async function removeCredential(ctx: ActionCtx, provider: CredentialProvider) {
	await deleteVaultObject(await userCredentialName(ctx, provider));
	await ctx.runMutation(api.uiPreferences.removeProvider, { provider });

	return null;
}

export const saveApiKey = action({
	args: { provider: vKeyProvider, apiKey: v.string() },
	returns: v.null(),
	handler: (ctx, args) => saveApiKeyHandler(ctx, args.provider, args.apiKey)
});

export const removeApiKey = action({
	args: { provider: vKeyProvider },
	returns: v.null(),
	handler: (ctx, args) => removeCredential(ctx, args.provider)
});

export const saveClaudeToken = action({
	args: { token: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const name = await userCredentialName(ctx, 'claude');
		const token = args.token.trim();

		if (token.length > 512 || !CLAUDE_TOKEN_PATTERN.test(token)) {
			throw new ConvexError("That isn't a valid Claude token. Sign in with Claude again.");
		}

		await storeVaultObject(name, token);
		await ctx.runMutation(api.uiPreferences.enableProvider, { provider: 'claude' });

		return null;
	}
});

export const removeClaudeToken = action({
	args: {},
	returns: v.null(),
	handler: (ctx) => removeCredential(ctx, 'claude')
});

const runCredentialArgs = {
	runId: v.id('runs'),
	claimId: v.string(),
	executionSecret: v.string()
};

export const authorizeRunCredential = internalQuery({
	args: { ...runCredentialArgs, provider: vCredentialProvider },
	returns: v.string(),
	handler: async (ctx, args) => {
		const run = await getExecutionRun(ctx, args.runId, args.executionSecret);

		if (!runAcceptsNewWork(run, args.claimId, Date.now())) {
			throw agentError('RUN_NO_LONGER_ACTIVE');
		}

		if (
			run.completionProvider !== args.provider &&
			(await getProviderHandoff(ctx, run))?.completionProvider !== args.provider
		) {
			throw new ConvexError(`Run is not configured to use ${args.provider} credentials.`);
		}

		return run.userId;
	}
});

async function readRunCredential(
	ctx: ActionCtx,
	args: ObjectType<typeof runCredentialArgs>,
	provider: CredentialProvider
): Promise<string | null> {
	const authorizeArgs = { ...args, provider };

	const userId: string = await ctx.runQuery(
		internal.providerCredentials.authorizeRunCredential,
		authorizeArgs
	);

	const object = await readVaultObject(await vaultName(provider, userId));

	if (!object) return null;
	await ctx.runQuery(internal.providerCredentials.authorizeRunCredential, authorizeArgs);

	return object.value;
}

function apiKeyNotConfiguredMessage(provider: ApiKeyProvider) {
	return `${apiKeyProviders[provider].label} is no longer configured. Add an API key in Settings.`;
}

function apiKeyCredential(provider: ApiKeyProvider, apiKey: string | null) {
	if (apiKey === null) {
		throw new ConvexError({
			code: 'PROVIDER_NOT_CONFIGURED',
			message: apiKeyNotConfiguredMessage(provider)
		});
	}

	return { apiKey };
}

function claudeCredential(token: string | null) {
	if (token === null) {
		throw new ConvexError({
			code: 'PROVIDER_NOT_CONFIGURED',
			message: 'Claude is no longer connected. Add a token in Settings.'
		});
	}

	return { token };
}

async function vertexCredential(saved: string | null) {
	const account = saved === null ? null : parseServiceAccount(saved);

	if (!account) {
		throw new ConvexError({
			code: 'PROVIDER_NOT_CONFIGURED',
			message: 'Google Vertex AI is no longer configured. Add a service account key in Settings.'
		});
	}

	const token = await mintAccessToken(account);

	if (!token) {
		throw new ConvexError({
			code: 'PROVIDER_NOT_CONFIGURED',
			message: 'Google rejected the saved Vertex AI service account key. Add a new one in Settings.'
		});
	}

	return { ...token, projectId: account.project_id };
}

const vApiKeyCredential = v.object({ apiKey: v.string() });

const vClaudeCredential = v.object({ token: v.string() });

const vVertexCredential = v.object({
	token: v.string(),
	expiresAt: v.number(),
	projectId: v.string()
});

export const vUserCredential = v.union(vApiKeyCredential, vClaudeCredential, vVertexCredential);

function isApiKeyProvider(provider: string): provider is ApiKeyProvider {
	return apiKeyProviderIds.some((id) => id === provider);
}

/** For callers that already authorized `userId`, such as thread title requests. */
export async function issueUserCredential(
	provider: CompletionProvider,
	userId: string
): Promise<Infer<typeof vUserCredential>> {
	const read = async (credential: CredentialProvider) =>
		(await readVaultObject(await vaultName(credential, userId)))?.value ?? null;

	if (provider === 'claude') return claudeCredential(await read(provider));

	if (provider === 'vertex') return await vertexCredential(await read(provider));

	if (isApiKeyProvider(provider)) return apiKeyCredential(provider, await read(provider));
	throw new ConvexError(`${provider} credentials stay on the machine.`);
}

export const issueApiKey = action({
	args: { ...runCredentialArgs, provider: vApiKeyProvider },
	returns: vApiKeyCredential,
	handler: async (ctx, { provider, ...args }) =>
		apiKeyCredential(provider, await readRunCredential(ctx, args, provider))
});

export const issueClaudeCredential = action({
	args: runCredentialArgs,
	returns: vClaudeCredential,
	handler: async (ctx, args) => claudeCredential(await readRunCredential(ctx, args, 'claude'))
});

export const issueVertexCredential = action({
	args: runCredentialArgs,
	returns: vVertexCredential,
	handler: async (ctx, args) => await vertexCredential(await readRunCredential(ctx, args, 'vertex'))
});
