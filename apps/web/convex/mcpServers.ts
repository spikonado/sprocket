import {
	action,
	env,
	httpAction,
	internalAction,
	internalMutation,
	internalQuery,
	mutation,
	query,
	type ActionCtx,
	type MutationCtx,
	type QueryCtx
} from '@convex/_generated/server';
import { internal } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { posthog } from '@convex/lib/analytics';
import { ConvexError, v } from 'convex/values';
import { z } from 'zod';
import {
	MAX_INTEGRATION_ID_LENGTH,
	installsSoftware,
	mcpServerName as serverName,
	parseIntegrationId,
	remoteMcpIntegration
} from '../../../integrations/catalog';
import { getUserId } from '@convex/lib/auth';
import { requireMachineProcess } from '@convex/lib/machineRuns';
import {
	callbackUrl,
	cimdClientId,
	clientMetadataDocument,
	codeChallenge,
	discoverAuthorizationServer,
	discoverProtectedResource,
	googleWorkspace,
	MAX_CLIENT_ID_LENGTH,
	MAX_SECRET_LENGTH,
	customOAuthOrigin,
	publicHttpsUrl,
	randomToken,
	registerClient,
	requestTokens,
	secretAuthMethod,
	validateGoogleGrant,
	withOfflineAccess,
	type AuthorizationServer,
	type OAuthClient
} from '@convex/lib/mcpOAuth';
import { tokenEndpointAuthMethods, vMcpToolPolicy } from '@convex/lib/validators';
import {
	credentialName,
	deleteVaultObject,
	readVaultObject,
	storeVaultObject,
	writeVaultObjectIfUnchanged,
	type VaultObject
} from '@convex/lib/workosVault';
import schema from '@convex/schema';

const MAX_SERVERS = 50;

const MAX_TOOL_POLICIES_PER_SERVER = 200;

const MAX_NAME_LENGTH = 80;

const MAX_TOOL_NAME_LENGTH = 256;

const MAX_HEADERS = 20;

const MAX_HEADER_VALUE_LENGTH = 8192;

const OAUTH_STATE_TTL_MS = 10 * 60_000;

const REFRESH_MARGIN_MS = 60_000;

const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

const oauthCredentialSchema = z.object({
	type: z.literal('oauth'),
	accessToken: z.string(),
	refreshToken: z.string().optional(),
	expiresAt: z.number().optional(),
	scope: z.string().optional(),
	issuer: z.string(),
	tokenEndpoint: z.string(),
	resource: z.string(),
	clientId: z.string(),
	clientSecret: z.string().optional(),
	tokenEndpointAuthMethod: z.enum(tokenEndpointAuthMethods)
});

type OAuthCredential = z.infer<typeof oauthCredentialSchema>;

const headersCredentialSchema = z.object({
	type: z.literal('headers'),
	headers: z.record(z.string(), z.string())
});

const storedClientSchema = z.object({
	customOrigin: z.string().optional(),
	issuer: z.string(),
	clientId: z.string(),
	clientSecret: z.string().optional()
});

type StoredClient = z.infer<typeof storedClientSchema>;

function credentialVaultName(userId: string, integrationId: string): Promise<string> {
	return credentialName('sprocket-mcp-', `${userId}/${integrationId}`);
}

function pastedClientVaultName(userId: string, integrationId: string): Promise<string> {
	return credentialName('sprocket-mcp-client-', `${userId}/${integrationId}`);
}

function parseVaultJson<T>(object: VaultObject, schema: z.ZodType<T>): T {
	try {
		return schema.parse(JSON.parse(object.value));
	} catch {
		throw new ConvexError('WorkOS Vault returned an invalid integration credential.');
	}
}

function needsAuthError(server: Doc<'mcpServers'>): ConvexError<{ code: string; message: string }> {
	return new ConvexError({
		code: 'needs_auth',
		message: `${serverName(server)} needs you to connect it again in Settings → Integrations.`
	});
}

async function findServer(
	ctx: QueryCtx | MutationCtx,
	userId: string,
	integrationId: string
): Promise<Doc<'mcpServers'> | null> {
	return await ctx.db
		.query('mcpServers')
		.withIndex('by_userId_and_integrationId', (q) =>
			q.eq('userId', userId).eq('integrationId', integrationId)
		)
		.unique();
}

function serverPolicies(ctx: QueryCtx | MutationCtx, userId: string, integrationId: string) {
	return ctx.db
		.query('mcpToolPolicies')
		.withIndex('by_userId_and_integrationId_and_tool', (q) =>
			q.eq('userId', userId).eq('integrationId', integrationId)
		);
}

export const listMine = query({
	args: {},
	returns: v.array(
		schema.tables.mcpServers.validator.omit('userId', 'catalogId').extend({
			policies: v.array(schema.tables.mcpToolPolicies.validator.pick('tool', 'policy'))
		})
	),
	handler: async (ctx) => {
		const userId = await getUserId(ctx);

		const servers = await ctx.db
			.query('mcpServers')
			.withIndex('by_userId_and_integrationId', (q) => q.eq('userId', userId))
			.take(MAX_SERVERS);

		return await Promise.all(
			servers.map(async (server) => ({
				integrationId: server.integrationId,
				name: server.name,
				url: server.url,
				auth: server.auth,
				headerNames: server.headerNames,
				status: server.status,
				policies: (
					await serverPolicies(ctx, userId, server.integrationId).take(MAX_TOOL_POLICIES_PER_SERVER)
				).map(({ tool, policy }) => ({ tool, policy }))
			}))
		);
	}
});

export const insertServer = internalMutation({
	args: schema.tables.mcpServers.validator.omit('catalogId').fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		const existing = await ctx.db
			.query('mcpServers')
			.withIndex('by_userId_and_integrationId', (q) => q.eq('userId', args.userId))
			.take(MAX_SERVERS);

		if (existing.length >= MAX_SERVERS) {
			throw new ConvexError(`Add at most ${MAX_SERVERS} remote MCP servers.`);
		}

		if (existing.some((server) => server.integrationId === args.integrationId)) {
			throw new ConvexError(`${serverName(args)} is already added.`);
		}

		await ctx.db.insert('mcpServers', args);

		await posthog.capture(ctx, {
			distinctId: args.userId,
			event: 'integration_connected',
			properties: {
				integration_id: args.integrationId,
				kind: 'mcp_server'
			}
		});

		return null;
	}
});

function validHeaders(headers: Record<string, string>): Record<string, string> {
	const entries = Object.entries(headers);

	if (entries.length > MAX_HEADERS) throw new ConvexError(`Add at most ${MAX_HEADERS} headers.`);

	for (const [name, value] of entries) {
		if (!HEADER_NAME_PATTERN.test(name))
			throw new ConvexError(`${name} isn't a valid header name.`);

		if (!value || value.length > MAX_HEADER_VALUE_LENGTH || /[\r\n\0]/.test(value)) {
			throw new ConvexError(`Enter a valid value for the ${name} header.`);
		}
	}

	return headers;
}

function newServer(args: { integrationId: string; name?: string; url?: string }) {
	const builtIn = remoteMcpIntegration(args.integrationId);

	if (builtIn) {
		if (args.name !== undefined || args.url !== undefined) {
			throw new ConvexError('Built-in integrations take their name and URL from the catalog.');
		}

		return { url: builtIn.url };
	}

	const identity = parseIntegrationId(args.integrationId);

	if (identity?.scope !== 'custom' || identity.local) {
		throw new ConvexError(
			`Enter an ID of at most ${MAX_INTEGRATION_ID_LENGTH} lowercase letters, digits, and single dashes.`
		);
	}

	const name = args.name?.trim();

	if (!name || name.length > MAX_NAME_LENGTH) {
		throw new ConvexError(`Enter a name of at most ${MAX_NAME_LENGTH} characters.`);
	}

	if (!args.url) throw new ConvexError('Enter the URL of the MCP server.');

	return { name, url: args.url };
}

function googleWorkspaceForUser(userId: string, integrationId: string, url: string) {
	const google = googleWorkspace(integrationId, url);

	if (
		google &&
		remoteMcpIntegration(integrationId)?.preview &&
		!env.GOOGLE_WORKSPACE_PREVIEW_USERS?.split(',').some((id) => id.trim() === userId)
	) {
		throw new ConvexError('The Google Workspace preview is not available for your account.');
	}

	return google;
}

export const add = action({
	args: {
		integrationId: v.string(),
		name: v.optional(v.string()),
		url: v.optional(v.string()),
		headers: v.optional(v.record(v.string(), v.string()))
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const { integrationId } = args;
		const { name, url: rawUrl } = newServer(args);
		const url = publicHttpsUrl(rawUrl);
		url.hash = '';
		const headers = validHeaders(args.headers ?? {});
		const headerNames = Object.keys(headers);
		let auth: Doc<'mcpServers'>['auth'] = 'headers';

		if (googleWorkspaceForUser(userId, integrationId, rawUrl)) {
			if (headerNames.length) throw new ConvexError('Google Workspace requires sign-in.');
			auth = 'oauth';
		} else if (headerNames.length === 0) {
			const oauthRequired = remoteMcpIntegration(integrationId)?.oauth === true;

			auth = (await discoverProtectedResource(url, oauthRequired)) ? 'oauth' : 'none';
		}

		await ctx.runMutation(internal.mcpServers.insertServer, {
			userId,
			integrationId,
			name,
			url: url.href,
			headerNames,
			auth,
			status: auth === 'oauth' ? 'needs_auth' : 'connected'
		});

		if (auth !== 'headers') return null;

		try {
			await storeVaultObject(
				await credentialVaultName(userId, integrationId),
				JSON.stringify({ type: 'headers', headers }),
				null
			);
		} catch (error) {
			await ctx.runMutation(internal.mcpServers.deleteServer, { userId, integrationId });
			throw error;
		}

		return null;
	}
});

async function deleteServerRows(ctx: MutationCtx, userId: string, integrationId: string) {
	const server = await findServer(ctx, userId, integrationId);

	if (server) await ctx.db.delete('mcpServers', server._id);

	for await (const policy of serverPolicies(ctx, userId, integrationId)) {
		await ctx.db.delete('mcpToolPolicies', policy._id);
	}

	const builtIn = remoteMcpIntegration(integrationId);

	if (!builtIn || !installsSoftware(builtIn)) {
		const preference = await ctx.db
			.query('integrationPreferences')
			.withIndex('by_userId_and_id', (q) => q.eq('userId', userId).eq('id', integrationId))
			.unique();

		if (preference) await ctx.db.delete('integrationPreferences', preference._id);
	}
}

export const deleteServer = internalMutation({
	args: { userId: v.string(), integrationId: v.string() },
	returns: v.null(),
	handler: async (ctx, { userId, integrationId }) => {
		await deleteServerRows(ctx, userId, integrationId);

		return null;
	}
});

/** A failed sign-in uninstalls a server that still needs one, but never a connected server. */
export const deleteServerNeedingAuth = internalMutation({
	args: { userId: v.string(), integrationId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, { userId, integrationId }) => {
		const server = await findServer(ctx, userId, integrationId);

		if (server?.status !== 'needs_auth') return false;
		await deleteServerRows(ctx, userId, integrationId);

		return true;
	}
});

async function deleteServerVaults(userId: string, integrationId: string) {
	await deleteVaultObject(await credentialVaultName(userId, integrationId));
	await deleteVaultObject(await pastedClientVaultName(userId, integrationId));
}

export const remove = action({
	args: { integrationId: v.string() },
	returns: v.null(),
	handler: async (ctx, { integrationId }) => {
		const userId = await getUserId(ctx);
		await deleteServerVaults(userId, integrationId);
		await ctx.runMutation(internal.mcpServers.deleteServer, { userId, integrationId });

		return null;
	}
});

/** Moves the vault objects of a server whose ID `migrations:prefixMcpServerIds` rewrote. */
export const moveCredentials = internalAction({
	args: { userId: v.string(), from: v.string(), to: v.string() },
	returns: v.null(),
	handler: async (_ctx, { userId, from, to }) => {
		for (const vaultName of [credentialVaultName, pastedClientVaultName]) {
			const object = await readVaultObject(await vaultName(userId, from));

			if (!object) continue;
			// A conflict means a sign-in already wrote the new ID, so the newer credential wins.
			await writeVaultObjectIfUnchanged(await vaultName(userId, to), object.value, null);
			await deleteVaultObject(await vaultName(userId, from), object);
		}

		return null;
	}
});

export const setPolicy = mutation({
	args: { integrationId: v.string(), tool: v.string(), policy: vMcpToolPolicy },
	returns: v.null(),
	handler: async (ctx, { integrationId, tool, policy }) => {
		const userId = await getUserId(ctx);

		if (!(await findServer(ctx, userId, integrationId))) {
			throw new ConvexError('Integration not found.');
		}

		if (!tool || tool.length > MAX_TOOL_NAME_LENGTH) throw new ConvexError('Invalid tool name.');
		const saved = serverPolicies(ctx, userId, integrationId);
		const policies = await saved.take(MAX_TOOL_POLICIES_PER_SERVER);
		const existing = policies.find((entry) => entry.tool === tool);

		if (existing) {
			await ctx.db.patch('mcpToolPolicies', existing._id, { policy });
		} else if (policies.length >= MAX_TOOL_POLICIES_PER_SERVER) {
			throw new ConvexError(`Save policies for at most ${MAX_TOOL_POLICIES_PER_SERVER} tools.`);
		} else {
			await ctx.db.insert('mcpToolPolicies', { userId, integrationId, tool, policy });
		}

		return null;
	}
});

export const getServer = internalQuery({
	args: { userId: v.string(), integrationId: v.string() },
	handler: (ctx, { userId, integrationId }) => findServer(ctx, userId, integrationId)
});

function findSharedClient(
	ctx: QueryCtx,
	{ issuer, customOrigin }: Pick<Doc<'mcpOAuthClients'>, 'issuer' | 'customOrigin'>
) {
	return ctx.db
		.query('mcpOAuthClients')
		.withIndex('by_issuer_and_customOrigin', (q) =>
			q.eq('issuer', issuer).eq('customOrigin', customOrigin)
		)
		.unique();
}

export const getSharedClient = internalQuery({
	args: schema.tables.mcpOAuthClients.validator.pick('issuer', 'customOrigin').fields,
	returns: v.union(schema.doc('mcpOAuthClients'), v.null()),
	handler: findSharedClient
});

export const saveSharedClient = internalMutation({
	args: schema.tables.mcpOAuthClients.validator.fields,
	returns: schema.doc('mcpOAuthClients'),
	handler: async (ctx, args) => {
		const winner = await findSharedClient(ctx, args);

		if (winner) return winner;
		const id = await ctx.db.insert('mcpOAuthClients', args);

		return (await ctx.db.get('mcpOAuthClients', id))!;
	}
});

type SelectedClient = OAuthClient & { clientVaultName?: string; customOrigin?: string };

async function registerSharedClient(
	ctx: ActionCtx,
	issuer: string,
	registrationEndpoint: string,
	customOrigin: string | undefined
): Promise<SelectedClient | null> {
	const existing: Doc<'mcpOAuthClients'> | null = await ctx.runQuery(
		internal.mcpServers.getSharedClient,
		{ issuer, customOrigin }
	);

	if (existing) return existing;
	const registered = await registerClient(registrationEndpoint, customOrigin);

	if (!registered) return null;
	let clientVaultName: string | undefined;

	if (registered.clientSecret) {
		clientVaultName = await credentialName(
			'sprocket-mcp-dcr-',
			`${issuer}\n${registered.clientId}`
		);
		const stored: StoredClient = { issuer, ...registered };
		await storeVaultObject(clientVaultName, JSON.stringify(stored), null);
	}

	const winner: Doc<'mcpOAuthClients'> = await ctx.runMutation(
		internal.mcpServers.saveSharedClient,
		{
			issuer,
			customOrigin,
			clientId: registered.clientId,
			clientVaultName,
			tokenEndpointAuthMethod: registered.tokenEndpointAuthMethod
		}
	);

	if (winner.clientId !== registered.clientId && clientVaultName) {
		await deleteVaultObject(clientVaultName);
	}

	return winner;
}

async function selectClient(
	ctx: ActionCtx,
	server: Doc<'mcpServers'>,
	authorizationServer: AuthorizationServer,
	pasted: { clientId: string; clientSecret?: string } | undefined
): Promise<SelectedClient> {
	const { issuer } = authorizationServer;
	const customOrigin = customOAuthOrigin();
	const pastedName = await pastedClientVaultName(server.userId, server.integrationId);
	let stored: StoredClient | undefined;

	if (pasted) {
		const clientId = pasted.clientId.trim();
		const clientSecret = pasted.clientSecret?.trim() || undefined;

		if (!clientId || clientId.length > MAX_CLIENT_ID_LENGTH) {
			throw new ConvexError('Enter a valid client ID.');
		}

		if (clientSecret && clientSecret.length > MAX_SECRET_LENGTH) {
			throw new ConvexError('Enter a valid client secret.');
		}

		stored = { issuer, clientId, clientSecret, customOrigin };
		await storeVaultObject(pastedName, JSON.stringify(stored));
	} else {
		const object = await readVaultObject(pastedName);
		const saved = object && parseVaultJson(object, storedClientSchema);

		// Client IDs belong to the authorization server that issued them.
		if (saved?.issuer === issuer) stored = saved;
	}

	if (stored) {
		return {
			clientId: stored.clientId,
			customOrigin: stored.customOrigin,
			clientVaultName: stored.clientSecret ? pastedName : undefined,
			tokenEndpointAuthMethod: stored.clientSecret ? secretAuthMethod(authorizationServer) : 'none'
		};
	}

	if (authorizationServer.client_id_metadata_document_supported) {
		return { clientId: cimdClientId(customOrigin), customOrigin, tokenEndpointAuthMethod: 'none' };
	}

	if (authorizationServer.registration_endpoint) {
		const registered = await registerSharedClient(
			ctx,
			issuer,
			authorizationServer.registration_endpoint,
			customOrigin
		);

		if (registered) return registered;
	}

	throw new ConvexError({
		code: 'client_required',
		message: `${serverName(server)} needs an OAuth client ID that you register with it.`,
		callbackUrl: callbackUrl(customOrigin)
	});
}

export const insertOAuthState = internalMutation({
	args: schema.tables.mcpOAuthStates.validator.fields,
	returns: v.null(),
	handler: async (ctx, args) => {
		const stateId = await ctx.db.insert('mcpOAuthStates', args);
		await ctx.scheduler.runAt(args.expiresAt, internal.mcpServers.expireOAuthState, { stateId });

		return null;
	}
});

export const expireOAuthState = internalMutation({
	args: { stateId: v.id('mcpOAuthStates') },
	returns: v.null(),
	handler: async (ctx, { stateId }) => {
		if (await ctx.db.get('mcpOAuthStates', stateId)) await ctx.db.delete('mcpOAuthStates', stateId);

		return null;
	}
});

async function discoverOAuth(
	ctx: ActionCtx,
	server: Doc<'mcpServers'>,
	pasted: { clientId: string; clientSecret?: string } | undefined
) {
	const resource = await discoverProtectedResource(
		new URL(server.url),
		remoteMcpIntegration(server.integrationId)?.oauth === true
	);

	if (!resource) throw new ConvexError(`${serverName(server)} doesn't ask for sign-in.`);
	const authorizationServer = await discoverAuthorizationServer(resource.authorizationServer);

	return {
		url: resource.resource,
		authorizationServer,
		client: await selectClient(ctx, server, authorizationServer, pasted),
		scopes: withOfflineAccess(
			resource.scope?.split(' ').filter(Boolean) ?? [],
			authorizationServer.scopes_supported
		)
	};
}

export const startOAuth = action({
	args: {
		integrationId: v.string(),
		client: v.optional(v.object({ clientId: v.string(), clientSecret: v.optional(v.string()) }))
	},
	returns: v.object({ authorizationUrl: v.string() }),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);

		const server: Doc<'mcpServers'> | null = await ctx.runQuery(internal.mcpServers.getServer, {
			userId,
			integrationId: args.integrationId
		});

		if (!server) throw new ConvexError('Integration not found.');

		if (server.auth === 'headers')
			throw new ConvexError(`${serverName(server)} uses headers, not sign-in.`);

		const google = googleWorkspaceForUser(userId, server.integrationId, server.url);

		if (google && args.client) {
			throw new ConvexError('Google Workspace uses the built-in OAuth client.');
		}

		const oauth = google ?? (await discoverOAuth(ctx, server, args.client));
		const { url: resource, authorizationServer, scopes } = oauth;

		const client: SelectedClient = google
			? { ...google.client, customOrigin: customOAuthOrigin() }
			: oauth.client;

		const state = randomToken();
		const codeVerifier = randomToken();

		await ctx.runMutation(internal.mcpServers.insertOAuthState, {
			state,
			userId,
			integrationId: server.integrationId,
			codeVerifier,
			clientId: client.clientId,
			customOrigin: client.customOrigin,
			clientVaultName: client.clientVaultName,
			tokenEndpointAuthMethod: client.tokenEndpointAuthMethod,
			issuer: authorizationServer.issuer,
			issuerParameterRequired:
				authorizationServer.authorization_response_iss_parameter_supported === true,
			tokenEndpoint: authorizationServer.token_endpoint,
			resource,
			expiresAt: Date.now() + OAUTH_STATE_TTL_MS
		});

		const url = new URL(authorizationServer.authorization_endpoint);
		url.searchParams.set('response_type', 'code');
		url.searchParams.set('client_id', client.clientId);
		url.searchParams.set('redirect_uri', callbackUrl(client.customOrigin));
		url.searchParams.set('state', state);
		url.searchParams.set('code_challenge', await codeChallenge(codeVerifier));
		url.searchParams.set('code_challenge_method', 'S256');

		if (google) {
			url.searchParams.set('access_type', 'offline');
			url.searchParams.set('prompt', 'consent');
		} else {
			url.searchParams.set('resource', resource);
		}

		if (scopes.length > 0) url.searchParams.set('scope', scopes.join(' '));

		return { authorizationUrl: url.href };
	}
});

export const consumeOAuthState = internalMutation({
	args: { state: v.string() },
	handler: async (ctx, args) => {
		const pending = await ctx.db
			.query('mcpOAuthStates')
			.withIndex('by_state', (q) => q.eq('state', args.state))
			.unique();

		if (!pending) return null;
		await ctx.db.delete('mcpOAuthStates', pending._id);
		const server = await findServer(ctx, pending.userId, pending.integrationId);

		// A server added after this sign-in started is a reinstall, which a stale callback must
		// neither connect nor remove.
		return pending.expiresAt > Date.now() && server && server._creationTime < pending._creationTime
			? { pending, serverName: serverName(server), serverUrl: server.url }
			: null;
	}
});

export const markAuthorized = internalMutation({
	args: { userId: v.string(), integrationId: v.string() },
	returns: v.boolean(),
	handler: async (ctx, { userId, integrationId }) => {
		const server = await findServer(ctx, userId, integrationId);

		if (!server) return false;
		await ctx.db.patch('mcpServers', server._id, { auth: 'oauth', status: 'connected' });

		return true;
	}
});

export const markNeedsAuth = internalMutation({
	args: { userId: v.string(), integrationId: v.string() },
	returns: v.null(),
	handler: async (ctx, { userId, integrationId }) => {
		const server = await findServer(ctx, userId, integrationId);

		if (server) await ctx.db.patch('mcpServers', server._id, { status: 'needs_auth' });

		return null;
	}
});

function expiresAt(expiresIn: number | undefined): number | undefined {
	return expiresIn === undefined ? undefined : Date.now() + expiresIn * 1000;
}

async function completeAuthorization(
	ctx: ActionCtx,
	pending: Doc<'mcpOAuthStates'>,
	serverUrl: string,
	code: string
): Promise<void> {
	const google = googleWorkspaceForUser(pending.userId, pending.integrationId, serverUrl);
	let clientSecret: string | undefined;

	if (pending.clientVaultName) {
		const object = await readVaultObject(pending.clientVaultName);
		const stored = object && parseVaultJson(object, storedClientSchema);

		if (stored?.clientId !== pending.clientId || stored.issuer !== pending.issuer) {
			throw new ConvexError('The OAuth client changed during sign-in.');
		}

		clientSecret = stored.clientSecret;
	}

	const result = await requestTokens(
		google,
		{ ...pending, clientSecret },
		{
			grant_type: 'authorization_code',
			code,
			redirect_uri: callbackUrl(pending.customOrigin),
			code_verifier: pending.codeVerifier
		}
	);

	if (result.kind === 'error') {
		throw new ConvexError(`The authorization server rejected the sign-in (${result.error}).`);
	}

	const { tokens } = result;

	const credential: OAuthCredential = {
		type: 'oauth',
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token,
		expiresAt: expiresAt(tokens.expires_in),
		scope: tokens.scope,
		issuer: pending.issuer,
		tokenEndpoint: pending.tokenEndpoint,
		resource: pending.resource,
		clientId: pending.clientId,
		clientSecret,
		tokenEndpointAuthMethod: pending.tokenEndpointAuthMethod
	};

	const name = await credentialVaultName(pending.userId, pending.integrationId);
	await storeVaultObject(name, JSON.stringify(credential));

	const authorized: boolean = await ctx.runMutation(internal.mcpServers.markAuthorized, {
		userId: pending.userId,
		integrationId: pending.integrationId
	});

	if (!authorized) {
		await deleteVaultObject(name);
		throw new ConvexError('The integration was removed during sign-in.');
	}
}

function escapeHtml(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function callbackPage(status: number, message: string): Response {
	const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sprocket</title></head><body style="font-family:system-ui,sans-serif;margin:4rem auto;max-width:32rem;padding:0 1rem"><p>${escapeHtml(message)}</p></body></html>`;

	return new Response(body, {
		status,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			'referrer-policy': 'no-referrer'
		}
	});
}

export const oauthCallback = httpAction(async (ctx, request) => {
	const params = new URL(request.url).searchParams;
	const state = params.get('state');
	const expired = 'This sign-in link expired or was already used. Connect again from Sprocket.';

	if (!state || state.length > 128) return callbackPage(400, expired);

	const consumed: { pending: Doc<'mcpOAuthStates'>; serverName: string; serverUrl: string } | null =
		await ctx.runMutation(internal.mcpServers.consumeOAuthState, { state });

	if (!consumed) return callbackPage(400, expired);
	const { pending, serverName } = consumed;
	const { userId, integrationId } = pending;

	const fail = async (status: number, message: string) => {
		const deleted: boolean = await ctx.runMutation(internal.mcpServers.deleteServerNeedingAuth, {
			userId,
			integrationId
		});

		if (deleted) await deleteServerVaults(userId, integrationId);

		return callbackPage(status, `${message} Install it again from Sprocket to retry.`);
	};

	const iss = params.get('iss');

	// RFC 9207: a missing or different issuer means the response may come from another server.
	if (iss === null ? pending.issuerParameterRequired : iss !== pending.issuer) {
		return fail(400, 'The sign-in response came from an unexpected server.');
	}

	const code = params.get('code');

	if (!code) return fail(400, `Signing in to ${serverName} was canceled or failed.`);

	try {
		await completeAuthorization(ctx, pending, consumed.serverUrl, code);
	} catch (error) {
		const reason = error instanceof ConvexError ? ` ${String(error.data)}` : '';

		return fail(502, `Couldn't connect ${serverName}.${reason}`);
	}

	return callbackPage(200, `${serverName} is connected. You can close this window.`);
});

export const clientMetadata = httpAction(
	async (_, request) =>
		new Response(JSON.stringify(clientMetadataDocument(request.url)), {
			headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' }
		})
);

export const authorizeMachine = internalQuery({
	args: {
		userId: v.string(),
		integrationId: v.string(),
		machineId: v.string(),
		processId: v.string()
	},
	handler: async (ctx, args) => {
		await requireMachineProcess(ctx, args.userId, args.machineId, args.processId);
		const server = await findServer(ctx, args.userId, args.integrationId);

		if (!server) throw new ConvexError('Integration not found.');

		return server;
	}
});

function isFresh(credential: OAuthCredential): boolean {
	return (
		credential.expiresAt === undefined || credential.expiresAt - REFRESH_MARGIN_MS > Date.now()
	);
}

/**
 * Refreshes under WorkOS Vault's version check. A refresh that loses the race, or whose rotated
 * refresh token was already spent, uses the token that the winning refresh stored.
 */
async function freshOAuthCredential(
	ctx: ActionCtx,
	server: Doc<'mcpServers'>,
	forceRefresh: boolean
): Promise<OAuthCredential> {
	const google = googleWorkspaceForUser(server.userId, server.integrationId, server.url);
	const name = await credentialVaultName(server.userId, server.integrationId);
	let object = await readVaultObject(name);
	let refresh = forceRefresh;
	const owner = { userId: server.userId, integrationId: server.integrationId };

	for (let attempt = 0; attempt < 3 && object; attempt++) {
		const credential = parseVaultJson(object, oauthCredentialSchema);

		if (!refresh && isFresh(credential)) {
			validateGoogleGrant(google, credential);

			return credential;
		}

		if (!credential.refreshToken) {
			await ctx.runMutation(internal.mcpServers.markNeedsAuth, owner);
			throw needsAuthError(server);
		}

		const result = await requestTokens(google, credential, {
			grant_type: 'refresh_token',
			refresh_token: credential.refreshToken
		});

		if (result.kind === 'tokens') {
			const { tokens } = result;

			const refreshed: OAuthCredential = {
				...credential,
				accessToken: tokens.access_token,
				refreshToken: tokens.refresh_token ?? credential.refreshToken,
				expiresAt: expiresAt(tokens.expires_in),
				scope: tokens.scope ?? credential.scope
			};

			const write = await writeVaultObjectIfUnchanged(name, JSON.stringify(refreshed), object);

			if (write === 'written') return refreshed;
		}

		const latest = await readVaultObject(name);

		if (result.kind === 'error' && latest?.metadata.version_id === object.metadata.version_id) {
			if (result.error === 'invalid_grant') {
				await ctx.runMutation(internal.mcpServers.markNeedsAuth, owner);
				throw needsAuthError(server);
			}

			throw new ConvexError(
				`${serverName(server)} refused to refresh its token (${result.error}).`
			);
		}

		object = latest;
		refresh = false;
	}

	if (!object) {
		await ctx.runMutation(internal.mcpServers.markNeedsAuth, owner);
		throw needsAuthError(server);
	}

	throw new ConvexError(
		`Couldn't refresh the token of ${serverName(server)}. Try again in a moment.`
	);
}

export const issueCredential = action({
	args: {
		integrationId: v.string(),
		machineId: v.string(),
		processId: v.string(),
		forceRefresh: v.optional(v.boolean())
	},
	returns: v.object({
		headers: v.record(v.string(), v.string()),
		expiresAt: v.optional(v.number())
	}),
	handler: async (ctx, args) => {
		const server: Doc<'mcpServers'> = await ctx.runQuery(internal.mcpServers.authorizeMachine, {
			userId: await getUserId(ctx),
			integrationId: args.integrationId,
			machineId: args.machineId,
			processId: args.processId
		});

		if (server.auth === 'none') return { headers: {} };

		if (server.auth === 'oauth') {
			if (server.status === 'needs_auth') throw needsAuthError(server);
			const credential = await freshOAuthCredential(ctx, server, args.forceRefresh ?? false);

			return {
				headers: { Authorization: `Bearer ${credential.accessToken}` },
				expiresAt: credential.expiresAt
			};
		}

		const name = await credentialVaultName(server.userId, server.integrationId);
		const object = await readVaultObject(name);

		if (!object) {
			throw new ConvexError(`${serverName(server)} has no saved headers. Add it again.`);
		}

		return { headers: parseVaultJson(object, headersCredentialSchema).headers };
	}
});
