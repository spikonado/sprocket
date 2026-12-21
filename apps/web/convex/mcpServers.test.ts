import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { credentialName } from '@convex/lib/workosVault';
import { api, internal } from './_generated/api';
import { remoteMcpIntegration } from '../../../integrations/catalog';
import {
	initConvexTest,
	stubVault,
	type ConvexTestInstance,
	type FetchHandler
} from './test.setup';

const SERVER_URL = 'https://mcp.example.com/mcp';

const ISSUER = 'https://auth.example.com';

// Match the origin convex-test uses for HTTP requests.
const SITE_URL = 'https://some.convex.site';

const USER = 'user_alice';

const machine = {
	machineId: 'machine-a',
	friendlyName: 'Workshop',
	platform: 'linux',
	platformVersion: '6.12.1',
	architecture: 'x86_64',
	hostname: 'workbench',
	appVersion: '0.6.0'
};

type TokenHandler = (params: URLSearchParams) => Response;

function oauthServer(
	metadata: Record<string, string | boolean | string[]>,
	onToken: TokenHandler = () => new Response(null, { status: 500 }),
	resourceScope = 'issues:read'
) {
	const registrations: unknown[] = [];

	const challenge = resourceScope
		? `Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="${resourceScope}"`
		: 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"';

	const handler: FetchHandler = (url, init) => {
		switch (`${init?.method ?? 'GET'} ${url.href}`) {
			case `POST ${SERVER_URL}`:
				return new Response(null, {
					status: 401,
					headers: {
						'www-authenticate': challenge
					}
				});
			case 'GET https://mcp.example.com/.well-known/oauth-protected-resource/mcp':
				return Response.json({ resource: SERVER_URL, authorization_servers: [ISSUER] });
			case `GET ${ISSUER}/.well-known/oauth-authorization-server`:
				return Response.json({
					issuer: ISSUER,
					authorization_endpoint: `${ISSUER}/authorize`,
					token_endpoint: `${ISSUER}/token`,
					code_challenge_methods_supported: ['S256'],
					...metadata
				});
			case `POST ${ISSUER}/register`:
				registrations.push(JSON.parse(String(init?.body)));

				return Response.json({ client_id: `dcr-client-${registrations.length}` }, { status: 201 });
			case `POST ${ISSUER}/token`:
				return onToken(new URLSearchParams(String(init?.body)));
			default:
				return new Response(null, { status: 404 });
		}
	};

	return { handler, registrations };
}

async function seedServer(
	t: ConvexTestInstance,
	integrationId: string,
	status: 'needs_auth' | 'connected' = 'needs_auth',
	url = SERVER_URL
) {
	await t.run((ctx) =>
		ctx.db.insert('mcpServers', {
			userId: USER,
			integrationId,
			name: 'Linear',
			url,
			auth: 'oauth',
			headerNames: [],
			status
		})
	);
}

async function startOAuth(
	t: ConvexTestInstance,
	integrationId: string,
	client?: { clientId: string; clientSecret?: string }
) {
	const { authorizationUrl } = await t
		.withIdentity({ subject: USER })
		.action(api.mcpServers.startOAuth, { integrationId, client });

	return new URL(authorizationUrl).searchParams;
}

function tokenResponse(accessToken: string, refreshToken: string) {
	return Response.json({
		access_token: accessToken,
		token_type: 'Bearer',
		expires_in: 3600,
		refresh_token: refreshToken
	});
}

describe('remote MCP servers', () => {
	beforeEach(() => {
		vi.stubEnv('WORKOS_API_KEY', 'sk_workos_test');
		vi.stubEnv('WORKOS_CLIENT_ID', 'client_test');
		vi.stubEnv('CONVEX_SITE_URL', SITE_URL);
		vi.stubEnv('MCP_OAUTH_ORIGIN', undefined);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it('adds only public IPv6 servers once and forgets their owner preference on removal', async () => {
		stubVault(() => new Response(null));
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: USER });
		const integrationId = 'custom:ipv6';

		const add = (host: string) =>
			asUser.action(api.mcpServers.add, {
				integrationId,
				name: 'IPv6 server',
				url: `https://[${host}]/mcp`
			});

		for (const host of ['::1', 'fc00::1', '2::1', '30::1', '200::1']) {
			await expect(add(host)).rejects.toThrow('public HTTPS server');
		}

		await add('2606:4700:4700::1111');
		await expect(add('2606:4700:4700::1111')).rejects.toThrow('IPv6 server is already added.');
		await asUser.mutation(api.integrations.setEnabled, { id: integrationId, enabled: false });
		await asUser.action(api.mcpServers.remove, { integrationId });
		const otherUser = t.withIdentity({ subject: 'user_bob' });
		await otherUser.mutation(api.integrations.setEnabled, { id: integrationId, enabled: false });

		await add('2606:4700:4700::1111');
		expect(await asUser.query(api.integrations.listMine, {})).toEqual([]);
		expect(await otherUser.query(api.integrations.listMine, {})).toEqual([
			{ id: integrationId, enabled: false }
		]);
	});

	it('refuses to add a server while it is down instead of saving it without sign-in', async () => {
		stubVault(() => new Response(null, { status: 503 }));
		const asUser = initConvexTest().withIdentity({ subject: USER });

		await expect(
			asUser.action(api.mcpServers.add, {
				integrationId: 'custom:down',
				name: 'Down',
				url: SERVER_URL
			})
		).rejects.toThrow('unavailable right now');
		expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([]);
	});

	it.each(['built-in:context-dev', 'built-in:product-hunt'])(
		'requires sign-in for %s even when it answers anonymous requests',
		async (integrationId) => {
			stubVault((url) =>
				url.pathname === '/.well-known/oauth-protected-resource'
					? Response.json({ resource: url.origin, authorization_servers: [ISSUER] })
					: new Response('{}', { status: 200 })
			);
			const asUser = initConvexTest().withIdentity({ subject: USER });

			await asUser.action(api.mcpServers.add, { integrationId });

			expect(await asUser.query(api.mcpServers.listMine, {})).toMatchObject([
				{ integrationId, status: 'needs_auth' }
			]);
		}
	);

	it('preserves shared enablement when removing remote MCP for a hybrid integration', async () => {
		stubVault();
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: USER });
		const integrationId = 'built-in:supabase';

		await t.mutation(internal.mcpServers.insertServer, {
			userId: USER,
			integrationId,
			url: 'https://mcp.supabase.com/mcp',
			headerNames: [],
			auth: 'oauth',
			status: 'connected'
		});

		await asUser.mutation(api.integrations.setEnabled, { id: integrationId, enabled: false });
		await asUser.action(api.mcpServers.remove, { integrationId });

		expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([]);
		expect(await asUser.query(api.integrations.listMine, {})).toEqual([
			{ id: integrationId, enabled: false }
		]);
	});

	describe('Google Workspace', () => {
		beforeEach(() => {
			vi.stubEnv('GOOGLE_WORKSPACE_CLIENT_ID', 'workspace-client');
			vi.stubEnv('GOOGLE_WORKSPACE_CLIENT_SECRET', 'workspace-secret');
			vi.stubEnv('GOOGLE_WORKSPACE_PREVIEW_USERS', `user_bob, ${USER} `);
		});

		it('requires preview access at install, sign-in and callback even with a configured client', async () => {
			const t = initConvexTest();
			const asUser = t.withIdentity({ subject: USER });
			const integrationId = 'built-in:gmail';
			const exchange = vi.fn(() => new Response(null, { status: 500 }));
			stubVault(exchange);

			vi.stubEnv('GOOGLE_WORKSPACE_PREVIEW_USERS', undefined);
			await expect(asUser.action(api.mcpServers.add, { integrationId })).rejects.toThrow(
				'Google Workspace preview'
			);

			vi.stubEnv('GOOGLE_WORKSPACE_PREVIEW_USERS', USER);
			await asUser.action(api.mcpServers.add, { integrationId });
			const state = (await startOAuth(t, integrationId)).get('state');

			vi.stubEnv('GOOGLE_WORKSPACE_PREVIEW_USERS', `user_bob,${USER}2`);
			await expect(startOAuth(t, integrationId)).rejects.toThrow('Google Workspace preview');
			const response = await t.fetch(`/oauth/mcp/callback?state=${state}&code=code-1`);
			expect(await response.text()).toContain('Google Workspace preview');
			expect(exchange).not.toHaveBeenCalled();
		});

		it.each([
			['built-in:gmail', ['gmail.send', 'gmail.drafts.create'], undefined],
			[
				'built-in:google-calendar',
				['calendar.calendarlist.readonly', 'calendar.events'],
				'https://api.example.com'
			],
			[
				'built-in:google-chat',
				[
					'chat.spaces',
					'chat.memberships',
					'chat.messages.create',
					'chat.messages.reactions.create',
					'chat.users.readstate',
					'chat.users.spacesettings'
				],
				undefined
			],
			[
				'built-in:google-contacts',
				['contacts.readonly', 'directory.readonly', 'userinfo.profile'],
				undefined
			],
			['built-in:google-docs', ['documents'], undefined],
			['built-in:google-drive', ['drive.file'], undefined],
			['built-in:google-sheets', ['spreadsheets'], undefined],
			['built-in:google-slides', ['presentations'], undefined],
			['built-in:google-tasks', ['tasks'], undefined]
		] as const)(
			'reinstalls and refreshes %s without discovery or sharing grants',
			async (integrationId, scopes, origin) => {
				vi.stubEnv('MCP_OAUTH_ORIGIN', origin);
				const redirectUri = `${origin ?? SITE_URL}/oauth/mcp/callback`;
				const scope = scopes.map((name) => `https://www.googleapis.com/auth/${name}`).join(' ');
				const requests: URLSearchParams[] = [];

				const vault = stubVault((url, init) => {
					expect(url.href).toBe('https://oauth2.googleapis.com/token');
					requests.push(new URLSearchParams(String(init?.body)));

					return requests.length === 1
						? Response.json({ access_token: 'first', refresh_token: 'refresh', scope })
						: Response.json({ access_token: 'second', expires_in: 3600 });
				});

				const t = initConvexTest();
				const asUser = t.withIdentity({ subject: USER });
				const service = integrationId.replace(/^built-in:(google-)?/, '');
				const host = service === 'contacts' ? 'people' : `${service}mcp`;
				const endpoint = `https://${host}.googleapis.com/mcp/v1`;
				await seedServer(t, integrationId, 'connected', `${endpoint}self`);
				await expect(startOAuth(t, integrationId)).rejects.toThrow('Uninstall and reinstall');
				await asUser.action(api.mcpServers.remove, { integrationId });
				await asUser.action(api.mcpServers.add, { integrationId });

				const { authorizationUrl } = await asUser.action(api.mcpServers.startOAuth, {
					integrationId
				});

				const url = new URL(authorizationUrl);
				expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
				const params = url.searchParams;
				expect(Object.fromEntries(params)).toMatchObject({
					client_id: 'workspace-client',
					redirect_uri: redirectUri,
					access_type: 'offline',
					prompt: 'consent',
					code_challenge_method: 'S256',
					scope
				});
				expect(params.has('resource')).toBe(false);
				expect(authorizationUrl).not.toContain('workspace-secret');

				vi.stubEnv('MCP_OAUTH_ORIGIN', undefined);

				const callback = await t.fetch(
					`/oauth/mcp/callback?state=${params.get('state')}&code=code-1`
				);

				expect(callback.status).toBe(200);
				vi.stubEnv('GOOGLE_WORKSPACE_CLIENT_SECRET', 'rotated-secret');
				const processId = 'process-a';
				await asUser.mutation(api.machines.registerProcess, { ...machine, processId });

				const ownerProcess = { integrationId, machineId: machine.machineId, processId };

				const issued = await asUser.action(api.mcpServers.issueCredential, {
					...ownerProcess,
					forceRefresh: true
				});

				expect(issued.headers).toEqual({ Authorization: 'Bearer second' });
				vi.stubEnv('GOOGLE_WORKSPACE_PREVIEW_USERS', 'user_bob');
				const reissued = asUser.action(api.mcpServers.issueCredential, ownerProcess);

				if (remoteMcpIntegration(integrationId)?.preview) {
					await expect(reissued).rejects.toThrow('Google Workspace preview');
				} else {
					await expect(reissued).resolves.toEqual(issued);
				}

				expect(requests.map((body) => Object.fromEntries(body))).toEqual([
					{
						grant_type: 'authorization_code',
						code: 'code-1',
						code_verifier: expect.any(String),
						redirect_uri: redirectUri,
						client_id: 'workspace-client',
						client_secret: 'workspace-secret'
					},
					{
						grant_type: 'refresh_token',
						refresh_token: 'refresh',
						client_id: 'workspace-client',
						client_secret: 'rotated-secret'
					}
				]);
				const stored = vault.get(await credentialName('sprocket-mcp-', `${USER}/${integrationId}`));
				expect(JSON.parse(stored!.value)).toMatchObject({
					refreshToken: 'refresh',
					resource: endpoint,
					scope
				});
				expect(JSON.parse(stored!.value)).not.toHaveProperty('clientSecret');
			}
		);

		it('does not save a partial Calendar grant as connected', async () => {
			const vault = stubVault(() =>
				Response.json({
					access_token: 'partial',
					scope: 'https://www.googleapis.com/auth/calendar.events'
				})
			);

			const t = initConvexTest();
			const asUser = t.withIdentity({ subject: USER });
			const integrationId = 'built-in:google-calendar';
			await asUser.action(api.mcpServers.add, { integrationId });
			const state = (await startOAuth(t, integrationId)).get('state');
			const response = await t.fetch(`/oauth/mcp/callback?state=${state}&code=partial`);
			expect(await response.text()).toContain('requested permissions');
			expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([]);
			expect(vault.size).toBe(0);
		});

		it('rejects a mismatched built-in URL and keeps custom servers on discovery', async () => {
			const t = initConvexTest();
			await seedServer(t, 'built-in:gmail');
			await expect(startOAuth(t, 'built-in:gmail')).rejects.toThrow('Unexpected Google Workspace');
			const asUser = t.withIdentity({ subject: USER });
			stubVault(() => new Response(null, { status: 503 }));
			await expect(
				asUser.action(api.mcpServers.add, {
					integrationId: 'custom:gmail',
					name: 'Gmail',
					url: 'https://gmailmcp.googleapis.com/mcp/v1'
				})
			).rejects.toThrow('unavailable');
		});
	});

	it('picks the pasted client, then CIMD, then DCR, then asks for a client', async () => {
		const cimdAndDcr = oauthServer({
			client_id_metadata_document_supported: true,
			registration_endpoint: `${ISSUER}/register`
		});

		stubVault(cimdAndDcr.handler);
		const t = initConvexTest();

		for (const integrationId of ['pasted', 'cimd', 'dcr', 'dcr-2', 'none']) {
			await seedServer(t, integrationId);
		}

		const pasted = await startOAuth(t, 'pasted', { clientId: 'my-client' });
		expect(pasted.get('client_id')).toBe('my-client');

		const cimd = await startOAuth(t, 'cimd');
		expect(cimd.get('client_id')).toBe(`${SITE_URL}/oauth/mcp/client-metadata.json`);
		expect(cimd.get('redirect_uri')).toBe(`${SITE_URL}/oauth/mcp/callback`);
		expect(cimd.get('resource')).toBe(SERVER_URL);
		expect(cimd.get('code_challenge_method')).toBe('S256');
		expect(cimd.get('scope')).toBe('issues:read');

		const origin = 'https://usesprocket.dev';
		vi.stubEnv('MCP_OAUTH_ORIGIN', origin);
		const reused = await startOAuth(t, 'pasted');
		expect(reused.get('client_id')).toBe('my-client');
		expect(reused.get('redirect_uri')).toBe(pasted.get('redirect_uri'));
		const branded = await startOAuth(t, 'cimd');
		expect(branded.get('client_id')).toBe(`${origin}/oauth/mcp/client-metadata.json`);
		expect(branded.get('redirect_uri')).toBe(`${origin}/oauth/mcp/callback`);

		for (const [path, client] of [
			['/oauth/mcp/client-metadata.json', cimd],
			['/oauth/mcp/site-metadata.json', branded]
		] as const) {
			const response = await t.fetch(path);
			expect(await response.json()).toMatchObject({
				client_id: client.get('client_id'),
				redirect_uris: [client.get('redirect_uri')]
			});
		}

		vi.stubEnv('MCP_OAUTH_ORIGIN', undefined);

		const dcrOnly = oauthServer({ registration_endpoint: `${ISSUER}/register` });
		stubVault(dcrOnly.handler);
		expect((await startOAuth(t, 'dcr')).get('client_id')).toBe('dcr-client-1');
		expect((await startOAuth(t, 'dcr-2')).get('client_id')).toBe('dcr-client-1');
		expect(dcrOnly.registrations).toHaveLength(1);

		vi.stubEnv('MCP_OAUTH_ORIGIN', origin);
		const registered = await startOAuth(t, 'dcr');
		expect(registered.get('client_id')).toBe('dcr-client-2');
		expect(registered.get('redirect_uri')).toBe(`${origin}/oauth/mcp/callback`);
		expect(dcrOnly.registrations[1]).toMatchObject({
			redirect_uris: [registered.get('redirect_uri')]
		});
		vi.stubEnv('MCP_OAUTH_ORIGIN', undefined);

		stubVault(oauthServer({}).handler);

		const clientRequired = {
			data: {
				code: 'client_required',
				callbackUrl: `${SITE_URL}/oauth/mcp/callback`
			}
		};

		await expect(startOAuth(t, 'none')).rejects.toMatchObject(clientRequired);

		const refusing = oauthServer({ registration_endpoint: `${ISSUER}/register-refused` });
		stubVault((url, init) =>
			url.pathname === '/register-refused'
				? Response.json({ error: 'invalid_client_metadata' }, { status: 400 })
				: refusing.handler(url, init)
		);

		const fresh = initConvexTest();
		await seedServer(fresh, 'dcr-refused');
		await expect(startOAuth(fresh, 'dcr-refused')).rejects.toMatchObject(clientRequired);
	});

	it.each(['offline_access', 'offline.access'] as const)(
		'requests %s when that is the refresh scope the server lists',
		async (refresh) => {
			stubVault(
				oauthServer({
					client_id_metadata_document_supported: true,
					scopes_supported: ['issues:read', refresh]
				}).handler
			);
			const t = initConvexTest();
			await seedServer(t, `refresh-${refresh}`);

			expect((await startOAuth(t, `refresh-${refresh}`)).get('scope')).toBe(
				`issues:read ${refresh}`
			);
		}
	);

	it('omits scope when the resource lists none, even if the AS lists a refresh scope', async () => {
		stubVault(
			oauthServer(
				{
					client_id_metadata_document_supported: true,
					scopes_supported: ['offline.access']
				},
				undefined,
				''
			).handler
		);
		const t = initConvexTest();
		await seedServer(t, 'no-resource-scope');

		expect((await startOAuth(t, 'no-resource-scope')).get('scope')).toBeNull();
	});

	it('accepts each authorization response once and only before it expires', async () => {
		const vault = stubVault(
			oauthServer({ client_id_metadata_document_supported: true }, (params) =>
				params.get('code') === 'code-1' &&
				params.get('code_verifier') &&
				params.get('redirect_uri') === `${SITE_URL}/oauth/mcp/callback`
					? tokenResponse('access-1', 'refresh-1')
					: new Response(null, { status: 500 })
			).handler
		);

		const t = initConvexTest();
		await seedServer(t, 'linear');
		const state = (await startOAuth(t, 'linear')).get('state')!;
		vi.stubEnv('MCP_OAUTH_ORIGIN', 'https://api.example.com');

		const callback = (value: string) =>
			t.fetch(`/oauth/mcp/callback?state=${value}&code=code-1&iss=${ISSUER}`);

		expect((await callback('unknown')).status).toBe(400);
		expect((await callback(state)).status).toBe(200);
		expect((await callback(state)).status).toBe(400);

		const [server] = await t.withIdentity({ subject: USER }).query(api.mcpServers.listMine, {});
		expect(server).toMatchObject({ integrationId: 'linear', status: 'connected' });
		const stored = vault.get(await credentialName('sprocket-mcp-', `${USER}/linear`));
		expect(JSON.parse(stored!.value)).toMatchObject({ accessToken: 'access-1' });

		const expired = (await startOAuth(t, 'linear')).get('state')!;
		await t.run(async (ctx) => {
			const row = await ctx.db
				.query('mcpOAuthStates')
				.withIndex('by_state', (q) => q.eq('state', expired))
				.unique();

			await ctx.db.patch('mcpOAuthStates', row!._id, { expiresAt: Date.now() - 1 });
		});
		expect((await callback(expired)).status).toBe(400);
		expect(await t.run((ctx) => ctx.db.query('mcpOAuthStates').collect())).toEqual([]);
	});

	it('uninstalls a server whose first sign-in fails, but keeps a connected or reinstalled one', async () => {
		stubVault(oauthServer({ client_id_metadata_document_supported: true }).handler);
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: USER });
		await seedServer(t, 'linear');
		await seedServer(t, 'notion', 'connected');
		const denied = (await startOAuth(t, 'linear')).get('state')!;
		const rejected = (await startOAuth(t, 'notion')).get('state')!;

		expect((await t.fetch(`/oauth/mcp/callback?state=${denied}&iss=${ISSUER}`)).status).toBe(400);
		expect(
			(await t.fetch(`/oauth/mcp/callback?state=${rejected}&code=bad&iss=${ISSUER}`)).status
		).toBe(502);

		expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([
			expect.objectContaining({ integrationId: 'notion', status: 'connected' })
		]);

		await seedServer(t, 'linear');
		const stale = (await startOAuth(t, 'linear')).get('state')!;
		await asUser.action(api.mcpServers.remove, { integrationId: 'linear' });
		await seedServer(t, 'linear');
		expect((await t.fetch(`/oauth/mcp/callback?state=${stale}&iss=${ISSUER}`)).status).toBe(400);
		expect(await asUser.query(api.mcpServers.listMine, {})).toContainEqual(
			expect.objectContaining({ integrationId: 'linear', status: 'needs_auth' })
		);
	});

	describe('issueCredential', () => {
		async function seedExpiredToken(onToken: TokenHandler) {
			const vault = stubVault(oauthServer({}, onToken).handler);
			const t = initConvexTest();
			const asUser = t.withIdentity({ subject: USER });
			await seedServer(t, 'linear', 'connected');
			await asUser.mutation(api.machines.registerProcess, { ...machine, processId: 'process-a' });
			const name = await credentialName('sprocket-mcp-', `${USER}/linear`);

			vault.set(name, {
				id: 'secret_linear',
				name,
				metadata: { version_id: 'version_expired' },
				value: JSON.stringify({
					type: 'oauth',
					accessToken: 'access-old',
					refreshToken: 'refresh-old',
					expiresAt: Date.now() - 1,
					issuer: ISSUER,
					tokenEndpoint: `${ISSUER}/token`,
					resource: SERVER_URL,
					clientId: 'client',
					tokenEndpointAuthMethod: 'none'
				})
			});

			const issue = (processId = 'process-a') =>
				asUser.action(api.mcpServers.issueCredential, {
					integrationId: 'linear',
					machineId: machine.machineId,
					processId
				});

			return { asUser, vault, name, issue };
		}

		it('uses the token of a concurrent refresh that wrote first', async () => {
			const seeded = await seedExpiredToken(() => {
				const entry = seeded.vault.get(seeded.name)!;
				const value = { ...JSON.parse(entry.value), accessToken: 'access-winner' };
				value.expiresAt = Date.now() + 3_600_000;
				seeded.vault.set(seeded.name, {
					...entry,
					value: JSON.stringify(value),
					metadata: { version_id: 'version_winner' }
				});

				return tokenResponse('access-loser', 'refresh-loser');
			});

			await expect(seeded.issue()).resolves.toMatchObject({
				headers: { Authorization: 'Bearer access-winner' }
			});
			expect(JSON.parse(seeded.vault.get(seeded.name)!.value)).toMatchObject({
				accessToken: 'access-winner'
			});
		});

		it('asks the user to connect again when the refresh token is rejected', async () => {
			const { asUser, issue } = await seedExpiredToken(() =>
				Response.json({ error: 'invalid_grant' }, { status: 400 })
			);

			await expect(issue('process-b')).rejects.toMatchObject({
				data: { code: 'MACHINE_NOT_ACTIVE' }
			});
			await expect(issue()).rejects.toMatchObject({ data: { code: 'needs_auth' } });
			expect(await asUser.query(api.mcpServers.listMine, {})).toMatchObject([
				{ integrationId: 'linear', status: 'needs_auth' }
			]);
		});
	});
});
