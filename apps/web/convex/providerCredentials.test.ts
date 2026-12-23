import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { patchRunExecution } from '@convex/lib/runExecution';
import { api, internal } from './_generated/api';
import { initConvexTest, insertQueuedRun, seedOwnedThread } from './test.setup';

type VaultEntry = { id: string; name: string; value: string; metadata: { version_id: string } };

function stubVaultFetch(entries: Map<string, VaultEntry>) {
	vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));

		if (url.origin !== 'https://api.workos.com') return new Response('{}');

		const nameMarker = '/vault/v1/kv/name/';

		if (url.pathname.startsWith(nameMarker)) {
			const entry = entries.get(decodeURIComponent(url.pathname.slice(nameMarker.length)));

			return entry ? Response.json(entry) : new Response(null, { status: 404 });
		}

		if (init?.method === 'POST' && url.pathname === '/vault/v1/kv') {
			const body = z
				.object({ name: z.string(), value: z.string() })
				.parse(JSON.parse(String(init.body)));

			const id = `secret_${entries.size + 1}`;
			const entry = { id, ...body, metadata: { version_id: `version_${id}` } };
			entries.set(entry.name, entry);

			return Response.json(entry);
		}

		if (init?.method === 'PUT') {
			const id = decodeURIComponent(url.pathname.slice('/vault/v1/kv/'.length));
			const entry = [...entries.values()].find((candidate) => candidate.id === id);
			const body = z.object({ value: z.string() }).parse(JSON.parse(String(init.body)));

			if (!entry) return new Response(null, { status: 404 });
			entries.set(entry.name, { ...entry, value: body.value });

			return Response.json(entry);
		}

		if (init?.method === 'DELETE') {
			const id = decodeURIComponent(url.pathname.slice('/vault/v1/kv/'.length));
			const entry = [...entries.values()].find((candidate) => candidate.id === id);

			if (entry) entries.delete(entry.name);

			return new Response(null, { status: entry ? 200 : 404 });
		}

		return new Response(null, { status: 405 });
	});
}

describe('provider credentials', () => {
	beforeEach(() => {
		vi.stubEnv('WORKOS_API_KEY', 'sk_workos_test');
		vi.stubEnv('WORKOS_CLIENT_ID', 'client_test');
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it.each([
		{
			provider: 'openai',
			url: 'https://api.openai.com/v1/models',
			headers: { authorization: 'Bearer sk-user' }
		},
		{
			provider: 'anthropic',
			url: 'https://api.anthropic.com/v1/models',
			headers: { 'x-api-key': 'sk-user', 'anthropic-version': '2023-06-01' }
		},
		{
			provider: 'vercel',
			url: 'https://ai-gateway.vercel.sh/v1/credits',
			headers: { authorization: 'Bearer sk-user' }
		},
		{
			provider: 'openrouter',
			url: 'https://openrouter.ai/api/v1/key',
			headers: { authorization: 'Bearer sk-user' }
		},
		{
			provider: 'opencode',
			url: 'https://opencode.ai/inference/v1/models',
			headers: { authorization: 'Bearer sk-user' }
		},
		{
			provider: 'opencode-go',
			url: 'https://opencode.ai/inference/go/v1/models',
			headers: { authorization: 'Bearer sk-user' }
		},
		{
			provider: 'morph',
			url: 'https://api.morphllm.com/api/v1/dedicated/endpoints',
			headers: { authorization: 'Bearer sk-user' }
		},
		{
			provider: 'google',
			url: 'https://generativelanguage.googleapis.com/v1beta/models',
			headers: { 'x-goog-api-key': 'sk-user' }
		},
		{
			provider: 'xai',
			url: 'https://api.x.ai/v1/models',
			headers: { authorization: 'Bearer sk-user' }
		}
	] as const)('validates and stores a $provider key without returning it', async (expected) => {
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: 'user_alice' });
		const requests: Array<{ url: string; init?: RequestInit }> = [];
		vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			requests.push({ url, init });

			if (url === expected.url) return new Response('{}');

			if (url.includes('/vault/v1/kv/name/')) return new Response('', { status: 404 });

			return Response.json({ id: 'secret_1' });
		});

		expect(
			await asUser.action(api.providerCredentials.saveApiKey, {
				provider: expected.provider,
				apiKey: ' sk-user '
			})
		).toBe(null);
		expect(requests.map(({ url }) => url)).toEqual([
			expected.url,
			expect.stringContaining(`/vault/v1/kv/name/sprocket-${expected.provider}-`),
			'https://api.workos.com/vault/v1/kv'
		]);
		expect(requests[0].init?.headers).toEqual(expected.headers);
		expect(JSON.parse(String(requests[2].init?.body))).toMatchObject({
			key_context: { application_id: 'client_test' },
			value: 'sk-user'
		});
	});

	it('reports a key the provider rejects', async () => {
		const asUser = initConvexTest().withIdentity({ subject: 'user_alice' });
		vi.stubGlobal('fetch', async () => new Response('', { status: 401 }));

		await expect(
			asUser.action(api.providerCredentials.saveApiKey, { provider: 'vercel', apiKey: 'bad' })
		).rejects.toThrow('Vercel AI Gateway rejected this API key.');
	});

	it('only issues a configured key to an active direct OpenAI run', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'executor-secret';
		const claimId = 'claim-openai';

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'provider-run',
			executionSecret,
			prompt: 'Use my key',
			completionProvider: 'openai'
		});

		await asUser.mutation(api.agentRuntime.start, {
			runId: created.runId,
			claimId,
			executionSecret
		});
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('user_alice'));

		const name = `sprocket-openai-${Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0')
		).join('')}`;

		vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
		await expect(
			t.action(api.providerCredentials.issueApiKey, {
				provider: 'openai',
				runId: created.runId,
				claimId,
				executionSecret
			})
		).rejects.toMatchObject({
			data: {
				code: 'PROVIDER_NOT_CONFIGURED',
				message: 'OpenAI is no longer configured. Add an API key in Settings.'
			}
		});

		vi.stubGlobal('fetch', async () =>
			Response.json({
				id: 'secret_1',
				name,
				value: 'sk-user',
				metadata: { version_id: 'version_secret_1' }
			})
		);

		await expect(
			t.action(api.providerCredentials.issueApiKey, {
				provider: 'openai',
				runId: created.runId,
				claimId,
				executionSecret
			})
		).resolves.toEqual({ apiKey: 'sk-user' });

		await t.run(async (ctx) => {
			await ctx.db.patch('runs', created.runId, { cancellationRequestedAt: Date.now() });
		});
		await expect(
			t.query(internal.providerCredentials.authorizeRunCredential, {
				runId: created.runId,
				claimId,
				executionSecret,
				provider: 'openai'
			})
		).rejects.toMatchObject({ data: { code: 'RUN_NO_LONGER_ACTIVE' } });
		await t.run(async (ctx) => {
			await ctx.db.patch('runs', created.runId, { cancellationRequestedAt: undefined });
		});

		await expect(
			t.query(internal.providerCredentials.authorizeRunCredential, {
				runId: created.runId,
				claimId,
				executionSecret: 'wrong-secret',
				provider: 'openai'
			})
		).rejects.toThrow('Run not found.');

		await t.run(async (ctx) => {
			await ctx.db.patch('runs', created.runId, { completionProvider: 'spikonado' });
		});
		await expect(
			t.query(internal.providerCredentials.authorizeRunCredential, {
				runId: created.runId,
				claimId,
				executionSecret,
				provider: 'openai'
			})
		).rejects.toThrow('Run is not configured to use openai credentials.');

		await t.run(async (ctx) => {
			await ctx.db.patch('runs', created.runId, { completionProvider: 'openai' });
			await patchRunExecution(ctx, created.runId, { claimExpiresAt: Date.now() - 1 });
		});
		await expect(
			t.query(internal.providerCredentials.authorizeRunCredential, {
				runId: created.runId,
				claimId,
				executionSecret,
				provider: 'openai'
			})
		).rejects.toMatchObject({ data: { code: 'RUN_NO_LONGER_ACTIVE' } });
	}, 30_000);

	it('stores a Claude token without calling Anthropic and issues it to Claude runs', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'executor-secret';
		const claimId = 'claim-claude';
		stubVaultFetch(new Map());

		await expect(
			asUser.action(api.providerCredentials.saveClaudeToken, { token: 'sk-ant-api03-key' })
		).rejects.toThrow("That isn't a valid Claude token");
		await asUser.action(api.providerCredentials.saveClaudeToken, {
			token: ' sk-ant-oat01-token_A-1 '
		});
		await expect(asUser.action(api.providerCredentials.getMyConfiguration, {})).resolves.toEqual({
			openai: false,
			claude: true,
			anthropic: false,
			vercel: false,
			openrouter: false,
			opencode: false,
			opencodeGo: false,
			morph: false,
			google: false,
			xai: false,
			vertex: false,
			azure: false,
			neon: false
		});

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'claude-run',
			executionSecret,
			prompt: 'Use my subscription',
			completionProvider: 'claude'
		});

		await asUser.mutation(api.agentRuntime.start, {
			runId: created.runId,
			claimId,
			executionSecret
		});

		const run = { runId: created.runId, claimId, executionSecret };

		await expect(t.action(api.providerCredentials.issueClaudeCredential, run)).resolves.toEqual({
			token: 'sk-ant-oat01-token_A-1'
		});
		await expect(
			t.action(api.providerCredentials.issueApiKey, { ...run, provider: 'anthropic' })
		).rejects.toThrow('Run is not configured to use anthropic credentials.');

		vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
		await expect(
			t.action(api.providerCredentials.issueClaudeCredential, run)
		).rejects.toMatchObject({ data: { code: 'PROVIDER_NOT_CONFIGURED' } });
	}, 30_000);

	it('reports saved API keys and keeps the provider order in sync', async () => {
		const t = initConvexTest();
		const asUser = t.withIdentity({ subject: 'user_alice' });
		vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
		await expect(asUser.action(api.providerCredentials.getMyConfiguration, {})).resolves.toEqual({
			openai: false,
			claude: false,
			anthropic: false,
			vercel: false,
			openrouter: false,
			opencode: false,
			opencodeGo: false,
			morph: false,
			google: false,
			xai: false,
			vertex: false,
			azure: false,
			neon: false
		});

		stubVaultFetch(new Map());
		await asUser.action(api.providerCredentials.saveApiKey, {
			provider: 'openai',
			apiKey: 'sk-user'
		});
		await asUser.action(api.providerCredentials.saveApiKey, {
			provider: 'openrouter',
			apiKey: 'sk-or-user'
		});
		await expect(asUser.action(api.providerCredentials.getMyConfiguration, {})).resolves.toEqual({
			openai: true,
			claude: false,
			anthropic: false,
			vercel: false,
			openrouter: true,
			opencode: false,
			opencodeGo: false,
			morph: false,
			google: false,
			xai: false,
			vertex: false,
			azure: false,
			neon: false
		});
		expect(await asUser.query(api.uiPreferences.getMyProviderOrder, {})).toEqual([
			{ provider: 'spikonado', enabled: true },
			{ provider: 'openai', enabled: true },
			{ provider: 'openrouter', enabled: true }
		]);

		await asUser.action(api.providerCredentials.removeApiKey, { provider: 'openai' });
		expect(await asUser.query(api.uiPreferences.getMyProviderOrder, {})).toEqual([
			{ provider: 'spikonado', enabled: true },
			{ provider: 'openrouter', enabled: true }
		]);
	});

	it('stores a Vertex service account and issues signed access tokens to Vertex runs', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'executor-secret';
		const claimId = 'claim-vertex';

		const keys = await crypto.subtle.generateKey(
			{
				name: 'RSASSA-PKCS1-v1_5',
				modulusLength: 2048,
				publicExponent: new Uint8Array([1, 0, 1]),
				hash: 'SHA-256'
			},
			true,
			['sign', 'verify']
		);

		const pkcs8 = btoa(
			String.fromCharCode(
				...new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey))
			)
		);

		const serviceAccount = JSON.stringify({
			type: 'service_account',
			project_id: 'my-project',
			client_email: 'sprocket@my-project.iam.gserviceaccount.com',
			private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n`,
			token_uri: 'https://attacker.example/token'
		});

		const vault = new Map<string, VaultEntry>();
		stubVaultFetch(vault);

		const stubVaultAndTokens = (tokenResponse: () => Response, assertions: string[] = []) => {
			const vaultFetch = vi.mocked(fetch);
			vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
				if (String(input) !== 'https://oauth2.googleapis.com/token') return vaultFetch(input, init);
				assertions.push(new URLSearchParams(String(init?.body)).get('assertion') ?? '');

				return tokenResponse();
			});

			return assertions;
		};

		stubVaultAndTokens(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
		await expect(
			asUser.action(api.providerCredentials.saveApiKey, {
				provider: 'vertex',
				apiKey: serviceAccount
			})
		).rejects.toThrow('Google rejected this service account key.');
		await expect(
			asUser.action(api.providerCredentials.saveApiKey, { provider: 'vertex', apiKey: 'AIza' })
		).rejects.toThrow('Paste the JSON key of a Google Cloud service account.');

		stubVaultFetch(vault);

		const assertions = stubVaultAndTokens(() =>
			Response.json({ access_token: 'ya29.token', expires_in: 3599, token_type: 'Bearer' })
		);

		await asUser.action(api.providerCredentials.saveApiKey, {
			provider: 'vertex',
			apiKey: serviceAccount
		});

		const [header, claims, signature] = assertions[0].split('.');

		const fromBase64Url = (value: string) =>
			Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
				char.charCodeAt(0)
			);

		await expect(
			crypto.subtle.verify(
				'RSASSA-PKCS1-v1_5',
				keys.publicKey,
				fromBase64Url(signature),
				new TextEncoder().encode(`${header}.${claims}`)
			)
		).resolves.toBe(true);
		expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims)))).toMatchObject({
			iss: 'sprocket@my-project.iam.gserviceaccount.com',
			aud: 'https://oauth2.googleapis.com/token',
			scope: 'https://www.googleapis.com/auth/cloud-platform'
		});
		expect(await asUser.query(api.uiPreferences.getMyProviderOrder, {})).toContainEqual({
			provider: 'vertex',
			enabled: true
		});

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'vertex-run',
			executionSecret,
			prompt: 'Use my project',
			completionProvider: 'vertex'
		});

		await asUser.mutation(api.agentRuntime.start, {
			runId: created.runId,
			claimId,
			executionSecret
		});
		const run = { runId: created.runId, claimId, executionSecret };

		await expect(
			t.action(api.providerCredentials.issueVertexCredential, run)
		).resolves.toMatchObject({ token: 'ya29.token', projectId: 'my-project' });
		expect(assertions).toHaveLength(2);
	}, 30_000);

	it('validates an Azure resource key, keeps it across edits, and issues it to Azure runs', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'executor-secret';
		const claimId = 'claim-azure';
		const vault = new Map<string, VaultEntry>();
		const validations: { url: string; apiKey: string | null }[] = [];

		const stubAzure = (status: number) => {
			stubVaultFetch(vault);
			const vaultFetch = vi.mocked(fetch);
			vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
				if (!new URL(String(input)).hostname.endsWith('.openai.azure.com')) {
					return vaultFetch(input, init);
				}

				validations.push({ url: String(input), apiKey: new Headers(init?.headers).get('api-key') });

				return new Response('{}', { status });
			});
		};

		stubAzure(401);
		await expect(
			asUser.action(api.providerCredentials.saveAzure, {
				resource: 'contoso',
				apiKey: 'wrong',
				deployments: []
			})
		).rejects.toThrow('Azure rejected this API key for contoso.');

		stubAzure(200);
		await asUser.action(api.providerCredentials.saveAzure, {
			resource: 'https://Contoso.openai.azure.com/',
			apiKey: ' azure-key ',
			deployments: [
				{ model: 'gpt-6.1-sol', deployment: ' prod-gpt ' },
				{ model: '', deployment: '' }
			]
		});
		const order = await asUser.query(api.uiPreferences.getMyProviderOrder, {});
		expect(order).toContainEqual({ provider: 'azure', enabled: true });
		await asUser.mutation(api.uiPreferences.setProviderOrder, {
			providerOrder: order.map((entry) =>
				entry.provider === 'azure' ? { ...entry, enabled: false } : entry
			)
		});
		await asUser.action(api.providerCredentials.saveAzure, {
			resource: 'contoso.services.ai.azure.com',
			deployments: [{ model: 'claude-opus-5-5', deployment: 'opus' }]
		});
		await expect(
			asUser.action(api.providerCredentials.saveAzure, { resource: 'fabrikam', deployments: [] })
		).rejects.toThrow('Enter the API key for the new Azure resource.');
		expect(validations.slice(-2)).toEqual([
			{ url: 'https://contoso.openai.azure.com/openai/v1/models', apiKey: 'azure-key' },
			{ url: 'https://contoso.openai.azure.com/openai/v1/models', apiKey: 'azure-key' }
		]);
		await expect(asUser.action(api.providerCredentials.getAzureSettings, {})).resolves.toEqual({
			resource: 'contoso',
			deployments: [{ model: 'claude-opus-5-5', deployment: 'opus' }]
		});
		expect(await asUser.query(api.uiPreferences.getMyProviderOrder, {})).toContainEqual({
			provider: 'azure',
			enabled: false
		});

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'azure-run',
			executionSecret,
			prompt: 'Use my Azure resource',
			completionProvider: 'azure'
		});

		await asUser.mutation(api.agentRuntime.start, {
			runId: created.runId,
			claimId,
			executionSecret
		});

		await expect(
			t.action(api.providerCredentials.issueAzureCredential, {
				runId: created.runId,
				claimId,
				executionSecret
			})
		).resolves.toEqual({
			apiKey: 'azure-key',
			resource: 'contoso',
			deployments: [{ model: 'claude-opus-5-5', deployment: 'opus' }]
		});
	}, 30_000);

	it('sends a Neon token only to a neon.tech gateway and issues it to Neon runs', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const executionSecret = 'executor-secret';
		const claimId = 'claim-neon';
		const validations: { url: string; authorization: string | null }[] = [];
		stubVaultFetch(new Map());
		const vaultFetch = vi.mocked(fetch);
		vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
			if (new URL(String(input)).origin === 'https://api.workos.com')
				return vaultFetch(input, init);
			validations.push({
				url: String(input),
				authorization: new Headers(init?.headers).get('authorization')
			});

			return new Response('{}');
		});

		await expect(
			asUser.action(api.providerCredentials.saveNeon, {
				baseUrl: 'https://attacker.example/neon.tech',
				apiKey: 'nt_live_token'
			})
		).rejects.toThrow('Enter your branch’s AI Gateway URL, ending in neon.tech.');
		expect(validations).toEqual([]);

		await asUser.action(api.providerCredentials.saveNeon, {
			baseUrl: ' br-pond-api.ai.c-2.us-east-2.aws.neon.tech/v1 ',
			apiKey: ' nt_live_token '
		});
		const baseUrl = 'https://br-pond-api.ai.c-2.us-east-2.aws.neon.tech';
		expect(validations).toEqual([
			{ url: `${baseUrl}/v1/models`, authorization: 'Bearer nt_live_token' }
		]);
		expect(await asUser.query(api.uiPreferences.getMyProviderOrder, {})).toContainEqual({
			provider: 'neon',
			enabled: true
		});

		const created = await insertQueuedRun(t, asUser, {
			threadId,
			submissionId: 'neon-run',
			executionSecret,
			prompt: 'Use my Neon gateway',
			completionProvider: 'neon'
		});

		await asUser.mutation(api.agentRuntime.start, {
			runId: created.runId,
			claimId,
			executionSecret
		});
		await expect(
			t.action(api.providerCredentials.issueNeonCredential, {
				runId: created.runId,
				claimId,
				executionSecret
			})
		).resolves.toEqual({ apiKey: 'nt_live_token', baseUrl });
	}, 30_000);
});
