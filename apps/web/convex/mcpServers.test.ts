import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import agentErrorMessages from '@convex/lib/agentErrorCodes.json';
import { credentialName } from '@convex/lib/workosVault';
import { api, internal } from './_generated/api';
import {
	initConvexTest,
	stubVault,
	type ConvexTestInstance,
	type FetchHandler
} from './test.setup';

const SERVER_URL = 'https://mcp.example.com/mcp';

const ISSUER = 'https://auth.example.com';

const SITE_URL = 'https://sprocket-test.convex.site';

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

type TokenHandler = (params: URLSearchParams) => Response | Promise<Response>;

function deferred<T>() {
	let resolve!: (value: T) => void;

	const promise = new Promise<T>((done) => {
		resolve = done;
	});

	return { promise, resolve };
}

function oauthServer(
	metadata: Record<string, string | boolean | string[]>,
	onToken: TokenHandler = () => new Response(null, { status: 500 }),
	resourceScope = 'issues:read'
) {
	let registrations = 0;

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
				registrations += 1;

				return Response.json({ client_id: `dcr-client-${registrations}` }, { status: 201 });
			case `POST ${ISSUER}/token`:
				return onToken(new URLSearchParams(String(init?.body)));
			default:
				return new Response(null, { status: 404 });
		}
	};

	return { handler, registrations: () => registrations };
}

async function seedServer(
	t: ConvexTestInstance,
	integrationId: string,
	status: 'needs_auth' | 'connected' = 'needs_auth'
) {
	await t.run((ctx) =>
		ctx.db.insert('mcpServers', {
			userId: USER,
			integrationId,
			name: 'Linear',
			url: SERVER_URL,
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
	});

	afterEach(() => {
		vi.useRealTimers();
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
		expect((await startOAuth(t, 'pasted')).get('client_id')).toBe('my-client');

		const cimd = await startOAuth(t, 'cimd');
		expect(cimd.get('client_id')).toBe(`${SITE_URL}/oauth/mcp/client-metadata.json`);
		expect(cimd.get('redirect_uri')).toBe(`${SITE_URL}/oauth/mcp/callback`);
		expect(cimd.get('resource')).toBe(SERVER_URL);
		expect(cimd.get('code_challenge_method')).toBe('S256');
		expect(cimd.get('scope')).toBe('issues:read');

		const dcrOnly = oauthServer({ registration_endpoint: `${ISSUER}/register` });
		stubVault(dcrOnly.handler);
		expect((await startOAuth(t, 'dcr')).get('client_id')).toBe('dcr-client-1');
		expect((await startOAuth(t, 'dcr-2')).get('client_id')).toBe('dcr-client-1');
		expect(dcrOnly.registrations()).toBe(1);

		stubVault(oauthServer({}).handler);
		await expect(startOAuth(t, 'none')).rejects.toMatchObject({
			data: {
				code: 'client_required',
				callbackUrl: `${SITE_URL}/oauth/mcp/callback`
			}
		});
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
				params.get('code') === 'code-1' && params.get('code_verifier')
					? tokenResponse('access-1', 'refresh-1')
					: new Response(null, { status: 500 })
			).handler
		);

		const t = initConvexTest();
		await seedServer(t, 'linear');
		const state = (await startOAuth(t, 'linear')).get('state')!;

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
		expect(await t.withIdentity({ subject: USER }).query(api.mcpServers.listMine, {})).toEqual([
			expect.objectContaining({ integrationId: 'linear', status: 'connected' })
		]);
	});

	it.each([
		['denied', { error: 'access_denied', iss: ISSUER }, 400],
		['issuer mismatch', { code: 'code-1', iss: 'https://other.example.com' }, 400],
		['missing issuer', { code: 'code-1' }, 400],
		['token rejection', { code: 'code-1', iss: ISSUER }, 502]
	] as const)('removes an incomplete integration after %s', async (_reason, params, status) => {
		stubVault(
			oauthServer(
				{
					client_id_metadata_document_supported: true,
					authorization_response_iss_parameter_supported: true
				},
				() => Response.json({ error: 'invalid_grant' }, { status: 400 })
			).handler
		);
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: USER });
		await seedServer(t, 'custom:linear');
		await asUser.mutation(api.integrations.setEnabled, { id: 'custom:linear', enabled: false });
		const state = (await startOAuth(t, 'custom:linear')).get('state')!;
		const query = new URLSearchParams({ ...params, state });

		expect((await t.fetch(`/oauth/mcp/callback?${query}`)).status).toBe(status);
		expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([]);
		expect(await asUser.query(api.integrations.listMine, {})).toEqual([]);
	});

	it.each(['callback', 'scheduled'] as const)(
		'removes an incomplete integration when OAuth expires via %s',
		async (expiry) => {
			vi.useFakeTimers();
			stubVault(oauthServer({ client_id_metadata_document_supported: true }).handler);
			const t = initConvexTest();
			await seedServer(t, 'linear');
			const state = (await startOAuth(t, 'linear')).get('state')!;

			if (expiry === 'callback') {
				vi.setSystemTime(Date.now() + 60 * 60_000);
				expect((await t.fetch(`/oauth/mcp/callback?state=${state}&code=code-1`)).status).toBe(400);
			}

			await t.finishAllScheduledFunctions(vi.runAllTimers);
			expect(await t.withIdentity({ subject: USER }).query(api.mcpServers.listMine, {})).toEqual(
				[]
			);
		}
	);

	it('keeps a newer successful authorization when older attempts fail or expire', async () => {
		vi.useFakeTimers();

		const vault = stubVault(
			oauthServer({ client_id_metadata_document_supported: true }, (params) =>
				params.get('code') === 'new-code'
					? tokenResponse('new-access', 'new-refresh')
					: Response.json({ error: 'invalid_grant' }, { status: 400 })
			).handler
		);

		const t = initConvexTest();
		await seedServer(t, 'linear');
		const denied = (await startOAuth(t, 'linear')).get('state')!;
		const rejected = (await startOAuth(t, 'linear')).get('state')!;
		await startOAuth(t, 'linear');
		const latest = (await startOAuth(t, 'linear')).get('state')!;

		expect(
			(await t.fetch(`/oauth/mcp/callback?state=${latest}&code=new-code&iss=${ISSUER}`)).status
		).toBe(200);
		expect(
			(await t.fetch(`/oauth/mcp/callback?state=${denied}&error=access_denied&iss=${ISSUER}`))
				.status
		).toBe(400);
		expect(
			(await t.fetch(`/oauth/mcp/callback?state=${rejected}&code=old-code&iss=${ISSUER}`)).status
		).toBe(502);
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(await t.withIdentity({ subject: USER }).query(api.mcpServers.listMine, {})).toEqual([
			expect.objectContaining({ integrationId: 'linear', status: 'connected' })
		]);
		const stored = vault.get(await credentialName('sprocket-mcp-', `${USER}/linear`));
		expect(JSON.parse(stored!.value)).toMatchObject({ accessToken: 'new-access' });
	});

	it('keeps a replacement installation when an old OAuth attempt expires', async () => {
		vi.useFakeTimers();
		stubVault(oauthServer({ client_id_metadata_document_supported: true }).handler);
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: USER });
		await seedServer(t, 'linear');
		await startOAuth(t, 'linear');
		await asUser.action(api.mcpServers.remove, { integrationId: 'linear' });
		await seedServer(t, 'linear');
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([
			expect.objectContaining({ integrationId: 'linear', status: 'needs_auth' })
		]);
	});

	it.each(['denied', 'expired'] as const)(
		'keeps a newer token exchange in flight when an older attempt is %s',
		async (failure) => {
			const exchanging = deferred<void>();
			const token = deferred<Response>();
			stubVault(
				oauthServer({ client_id_metadata_document_supported: true }, () => {
					exchanging.resolve();

					return token.promise;
				}).handler
			);
			const t = initConvexTest();
			await seedServer(t, 'linear');
			const oldState = (await startOAuth(t, 'linear')).get('state')!;
			const newState = (await startOAuth(t, 'linear')).get('state')!;
			const callback = t.fetch(`/oauth/mcp/callback?state=${newState}&code=new-code&iss=${ISSUER}`);
			await exchanging.promise;

			if (failure === 'denied') {
				await t.fetch(`/oauth/mcp/callback?state=${oldState}&error=access_denied&iss=${ISSUER}`);
			} else {
				const pending = await t.run((ctx) =>
					ctx.db
						.query('mcpOAuthStates')
						.withIndex('by_state', (q) => q.eq('state', oldState))
						.unique()
				);

				await t.mutation(internal.mcpServers.expireOAuthState, { stateId: pending!._id });
			}

			token.resolve(tokenResponse('new-access', 'new-refresh'));
			expect((await callback).status).toBe(200);
			expect(await t.withIdentity({ subject: USER }).query(api.mcpServers.listMine, {})).toEqual([
				expect.objectContaining({ integrationId: 'linear', status: 'connected' })
			]);
		}
	);

	it('rejects OAuth startup if the installation was replaced during discovery', async () => {
		const discovering = deferred<void>();
		const resume = deferred<void>();
		const remote = oauthServer({ client_id_metadata_document_supported: true });
		stubVault(async (url, init) => {
			if (url.href === SERVER_URL) {
				discovering.resolve();
				await resume.promise;
			}

			return remote.handler(url, init);
		});
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: USER });
		await seedServer(t, 'linear');
		const authorization = startOAuth(t, 'linear');
		await discovering.promise;
		await asUser.action(api.mcpServers.remove, { integrationId: 'linear' });
		await seedServer(t, 'linear');
		resume.resolve();

		await expect(authorization).rejects.toThrow('The integration was removed during sign-in.');
		expect(await asUser.query(api.mcpServers.listMine, {})).toEqual([
			expect.objectContaining({ integrationId: 'linear', status: 'needs_auth' })
		]);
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
				data: agentErrorMessages.MACHINE_NOT_ACTIVE
			});
			await expect(issue()).rejects.toMatchObject({ data: { code: 'needs_auth' } });
			expect(await asUser.query(api.mcpServers.listMine, {})).toMatchObject([
				{ integrationId: 'linear', status: 'needs_auth' }
			]);
		});
	});
});
