import { action, internalQuery, type ActionCtx } from '@convex/_generated/server';
import { api, internal } from '@convex/_generated/api';
import { ConvexError, v, type Infer, type ObjectType } from 'convex/values';
import { parse } from 'convex-helpers/validators';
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

type CredentialProvider = KeyProvider | 'claude' | 'azure' | 'neon';

const vApiKeyProvider = v.union(...apiKeyProviderIds.map((provider) => v.literal(provider)));

const vKeyProvider = v.union(vApiKeyProvider, v.literal('vertex'));

const vCredentialProvider = v.union(
	vKeyProvider,
	v.literal('claude'),
	v.literal('azure'),
	v.literal('neon')
);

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

const MAX_AZURE_DEPLOYMENTS = 100;

/** Azure resource names are 2–64 letters, digits, and hyphens. */
const AZURE_RESOURCE_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/i;

const AZURE_DEPLOYMENT_PATTERN = /^[\w.-]{1,64}$/;

/** The token is sent to this host, so it must be one of Neon's branch gateways. */
const NEON_HOST_SUFFIX = '.neon.tech';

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
		vertex: v.boolean(),
		azure: v.boolean(),
		neon: v.boolean()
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
			vertex,
			azure,
			neon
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
					'vertex',
					'azure',
					'neon'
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
			vertex,
			azure,
			neon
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
	args: { provider: v.union(vKeyProvider, v.literal('azure'), v.literal('neon')) },
	returns: v.null(),
	handler: (ctx, args) => removeCredential(ctx, args.provider)
});

const vAzureDeployment = v.object({ model: v.string(), deployment: v.string() });

const vAzureSettings = v.object({ resource: v.string(), deployments: v.array(vAzureDeployment) });

const vAzureCredential = v.object({ apiKey: v.string(), ...vAzureSettings.fields });

type AzureCredential = Infer<typeof vAzureCredential>;

function parseAzureCredential(saved: string | null): AzureCredential | null {
	if (saved === null) return null;

	try {
		return parse(vAzureCredential, JSON.parse(saved));
	} catch {
		return null;
	}
}

/** Accepts a resource name or any of its endpoint URLs, such as `https://<name>.openai.azure.com/`. */
function azureResourceName(input: string): string | null {
	const trimmed = input.trim();
	let name = trimmed;

	if (trimmed.includes('.')) {
		try {
			const host = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`).hostname;
			name = host.endsWith('.azure.com') ? host.split('.')[0] : '';
		} catch {
			return null;
		}
	}

	return AZURE_RESOURCE_PATTERN.test(name) ? name.toLowerCase() : null;
}

function azureDeployments(deployments: Infer<typeof vAzureDeployment>[]) {
	const byModel = new Map<string, string>();

	for (const row of deployments) {
		const model = row.model.trim();
		const deployment = row.deployment.trim();

		if (!model && !deployment) continue;

		if (!model || model.length > 128) throw new ConvexError('Choose a model for each deployment.');

		if (!AZURE_DEPLOYMENT_PATTERN.test(deployment)) {
			throw new ConvexError(`Enter a valid Azure deployment name for ${model}.`);
		}

		byModel.set(model, deployment);
	}

	if (byModel.size > MAX_AZURE_DEPLOYMENTS) {
		throw new ConvexError(`Map at most ${MAX_AZURE_DEPLOYMENTS} deployments.`);
	}

	return [...byModel].map(([model, deployment]) => ({ model, deployment }));
}

async function validateAzureKey(resource: string, apiKey: string) {
	const response = await providerFetch(`https://${resource}.openai.azure.com/openai/v1/models`, {
		headers: { 'api-key': apiKey }
	}).catch(() => {
		throw new ConvexError(`Couldn’t reach the Azure resource ${resource}. Check its name.`);
	});

	if (response.status === 401 || response.status === 403) {
		throw new ConvexError(`Azure rejected this API key for ${resource}.`);
	}

	if (response.status === 404) {
		throw new ConvexError(`Azure has no resource named ${resource}.`);
	}

	if (!response.ok) {
		throw new ConvexError('Azure could not validate this API key. Try again in a moment.');
	}
}

export const getAzureSettings = action({
	args: {},
	returns: v.union(vAzureSettings, v.null()),
	handler: async (ctx) => {
		const name = await userCredentialName(ctx, 'azure');
		const saved = parseAzureCredential((await readVaultObject(name))?.value ?? null);

		return saved && { resource: saved.resource, deployments: saved.deployments };
	}
});

/** Omit `apiKey` to keep the saved key and the provider's on/off state. */
export const saveAzure = action({
	args: {
		resource: v.string(),
		apiKey: v.optional(v.string()),
		deployments: v.array(vAzureDeployment)
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const name = await userCredentialName(ctx, 'azure');
		const resource = azureResourceName(args.resource);

		if (!resource) throw new ConvexError('Enter your Azure resource name or endpoint.');
		const deployments = azureDeployments(args.deployments);
		const existing = await readVaultObject(name);
		const saved = parseAzureCredential(existing?.value ?? null);
		const newKey = args.apiKey?.trim();

		if (!newKey && saved && saved.resource !== resource) {
			throw new ConvexError('Enter the API key for the new Azure resource.');
		}

		const apiKey = newKey || saved?.apiKey;

		if (!apiKey || apiKey.length > 512) throw new ConvexError('Enter a valid Azure API key.');
		await validateAzureKey(resource, apiKey);
		await storeVaultObject(name, JSON.stringify({ apiKey, resource, deployments }), existing);

		if (newKey) {
			await ctx.runMutation(api.uiPreferences.enableProvider, { provider: 'azure' });
		}

		return null;
	}
});

const vNeonCredential = v.object({ apiKey: v.string(), baseUrl: v.string() });

type NeonCredential = Infer<typeof vNeonCredential>;

function parseNeonCredential(saved: string | null): NeonCredential | null {
	if (saved === null) return null;

	try {
		return parse(vNeonCredential, JSON.parse(saved));
	} catch {
		return null;
	}
}

/** Accepts the branch host with or without a dialect path, such as `https://<branch-host>/v1`. */
function neonGatewayOrigin(input: string): string | null {
	const trimmed = input.trim();

	try {
		const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);

		return url.protocol === 'https:' && url.hostname.endsWith(NEON_HOST_SUFFIX) ? url.origin : null;
	} catch {
		return null;
	}
}

async function validateNeonToken(baseUrl: string, apiKey: string) {
	const response = await providerFetch(`${baseUrl}/v1/models`, { headers: bearer(apiKey) }).catch(
		() => {
			throw new ConvexError('Couldn’t reach this Neon AI Gateway. Check the base URL.');
		}
	);

	if (response.status === 401) throw new ConvexError('Neon rejected this token.');

	if (response.status === 403) {
		throw new ConvexError(
			'Neon refused this token. Use a credential with the ai_gateway:invoke scope from this branch or one of its parents.'
		);
	}

	if (response.status === 404) {
		throw new ConvexError('This Neon branch has no AI Gateway. Check the base URL.');
	}

	if (!response.ok) {
		throw new ConvexError('Neon could not validate this token. Try again in a moment.');
	}
}

export const saveNeon = action({
	args: { baseUrl: v.string(), apiKey: v.string() },
	returns: v.null(),
	handler: async (ctx, args) => {
		const name = await userCredentialName(ctx, 'neon');
		const baseUrl = neonGatewayOrigin(args.baseUrl);

		if (!baseUrl) throw new ConvexError('Enter your branch’s AI Gateway URL, ending in neon.tech.');

		const apiKey = args.apiKey.trim();

		if (!apiKey || apiKey.length > 512) throw new ConvexError('Enter a valid Neon token.');
		await validateNeonToken(baseUrl, apiKey);
		await storeVaultObject(name, JSON.stringify({ apiKey, baseUrl }));
		await ctx.runMutation(api.uiPreferences.enableProvider, { provider: 'neon' });

		return null;
	}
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

function azureCredential(saved: string | null): AzureCredential {
	const credential = parseAzureCredential(saved);

	if (!credential) {
		throw new ConvexError({
			code: 'PROVIDER_NOT_CONFIGURED',
			message: 'Microsoft Azure is no longer configured. Add it again in Settings.'
		});
	}

	return credential;
}

function neonCredential(saved: string | null): NeonCredential {
	const credential = parseNeonCredential(saved);

	if (!credential) {
		throw new ConvexError({
			code: 'PROVIDER_NOT_CONFIGURED',
			message: 'Neon AI Gateway is no longer configured. Add it again in Settings.'
		});
	}

	return credential;
}

const vApiKeyCredential = v.object({ apiKey: v.string() });

const vClaudeCredential = v.object({ token: v.string() });

const vVertexCredential = v.object({
	token: v.string(),
	expiresAt: v.number(),
	projectId: v.string()
});

export const vUserCredential = v.union(
	vApiKeyCredential,
	vClaudeCredential,
	vVertexCredential,
	vAzureCredential,
	vNeonCredential
);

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

	if (provider === 'azure') return azureCredential(await read(provider));

	if (provider === 'neon') return neonCredential(await read(provider));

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

export const issueAzureCredential = action({
	args: runCredentialArgs,
	returns: vAzureCredential,
	handler: async (ctx, args) => azureCredential(await readRunCredential(ctx, args, 'azure'))
});

export const issueNeonCredential = action({
	args: runCredentialArgs,
	returns: vNeonCredential,
	handler: async (ctx, args) => neonCredential(await readRunCredential(ctx, args, 'neon'))
});
