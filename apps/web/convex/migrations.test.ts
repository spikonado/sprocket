import { expect, test, vi } from 'vitest';
import { internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import { credentialName } from '@convex/lib/workosVault';
import { initConvexTest, seedOwnedThread, seedThreadRecord, stubVault } from '@convex/test.setup';

test('service tier migrations preserve canonical tiers and replace legacy fast mode', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const legacy = await seedThreadRecord(t, 'user_alice', 'legacy');
	const canonical = await seedThreadRecord(t, 'user_alice', 'canonical');
	await t.run(async (ctx) => {
		for (const [threadId, serviceTier] of [
			[legacy, undefined],
			[canonical, 'priority']
		] as const) {
			await ctx.db.patch('threadRecords', threadId, { serviceTier, fastMode: true });

			const runs = await ctx.db
				.query('runs')
				.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
				.collect();

			for (const run of runs) await ctx.db.patch('runs', run._id, { serviceTier, fastMode: true });
		}
	});
	await t.mutation(internal.migrations.backfillThreadServiceTier, {});
	await t.mutation(internal.migrations.backfillRunServiceTier, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	await t.run(async (ctx) => {
		for (const [threadId, tier] of [
			[legacy, 'fast'],
			[canonical, 'priority']
		] as const) {
			const thread = await ctx.db.get('threadRecords', threadId);

			const runs = await ctx.db
				.query('runs')
				.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
				.collect();

			expect(thread).toMatchObject({ serviceTier: tier });
			expect(thread).not.toHaveProperty('fastMode');
			expect(runs).toHaveLength(1);
			expect(runs[0]).toMatchObject({ serviceTier: tier });
			expect(runs[0]).not.toHaveProperty('fastMode');
		}
	});
	vi.useRealTimers();
});

test('run prefixes MCP server IDs and moves their preferences, policies and credentials', async () => {
	vi.useFakeTimers();
	vi.stubEnv('WORKOS_API_KEY', 'sk_workos_test');
	vi.stubEnv('WORKOS_CLIENT_ID', 'client_test');
	const vault = stubVault();
	const t = initConvexTest();
	const userId = 'user_alice';
	const vaultName = (id: string) => credentialName('sprocket-mcp-', `${userId}/${id}`);
	const server = { userId, url: 'https://mcp.example.com/mcp', headerNames: [] };

	vault.set(await vaultName('linear'), {
		id: 'secret_linear',
		name: await vaultName('linear'),
		value: '{"type":"oauth"}',
		metadata: { version_id: 'version_0' }
	});

	await t.run(async (ctx) => {
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'linear',
			name: 'Linear',
			catalogId: 'linear',
			auth: 'oauth',
			status: 'connected'
		});
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'notion',
			name: 'Notion',
			catalogId: 'notion',
			auth: 'oauth',
			status: 'connected'
		});
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'built-in:notion',
			auth: 'oauth',
			status: 'connected'
		});
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'tracker',
			name: 'Tracker',
			auth: 'none',
			status: 'connected'
		});
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'custom:tracker',
			name: 'Tracker Cloud',
			auth: 'none',
			status: 'connected'
		});
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'linear-2',
			name: 'Linear 2',
			catalogId: 'linear',
			auth: 'oauth',
			status: 'connected'
		});
		await ctx.db.insert('mcpServers', {
			...server,
			integrationId: 'figma',
			name: 'Figma',
			catalogId: 'figma',
			auth: 'oauth',
			status: 'connected'
		});
		await ctx.db.insert('mcpToolPolicies', {
			userId,
			integrationId: 'linear',
			tool: 'delete_issue',
			policy: 'disabled'
		});

		for (const id of [
			'remote:linear',
			'remote:tracker',
			'remote:linear-2',
			'remote:notion',
			'remote:gone',
			'github',
			'files'
		]) {
			await ctx.db.insert('integrationPreferences', { userId, id, enabled: false });
		}
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const { servers, policies, preferences } = await t.run(async (ctx) => ({
		servers: await ctx.db.query('mcpServers').collect(),
		policies: await ctx.db.query('mcpToolPolicies').collect(),
		preferences: await ctx.db.query('integrationPreferences').collect()
	}));

	expect(
		servers
			.map(({ integrationId, name, catalogId }) => ({ integrationId, name, catalogId }))
			.toSorted((a, b) => a.integrationId.localeCompare(b.integrationId))
	).toEqual([
		{ integrationId: 'built-in:linear', name: undefined, catalogId: undefined },
		{ integrationId: 'built-in:notion', name: undefined, catalogId: undefined },
		{ integrationId: 'custom:figma', name: 'Figma', catalogId: undefined },
		{ integrationId: 'custom:linear-2', name: 'Linear 2', catalogId: undefined },
		{ integrationId: 'custom:notion', name: 'Notion', catalogId: undefined },
		{ integrationId: 'custom:tracker', name: 'Tracker Cloud', catalogId: undefined },
		{ integrationId: 'custom:tracker-2', name: 'Tracker', catalogId: undefined }
	]);
	expect(policies.map(({ integrationId }) => integrationId)).toEqual(['built-in:linear']);
	expect(preferences.map(({ id }) => id)).toEqual([
		'built-in:linear',
		'custom:tracker-2',
		'custom:linear-2',
		'custom:notion',
		'built-in:github',
		'custom:local:files'
	]);
	expect(vault.get(await vaultName('built-in:linear'))?.value).toBe('{"type":"oauth"}');
	expect(vault.has(await vaultName('linear'))).toBe(false);
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

test('run backfills root inbox states from settlement and current work', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const ids: Id<'threadRecords'>[] = [];

	for (let i = 0; i < 4; i += 1) ids.push(await seedThreadRecord(t, 'user_alice', 'alpha'));
	const [unsettled, settled, working, child] = ids;
	await t.run(async (ctx) => {
		for (const id of ids) await ctx.db.patch('threadRecords', id, { inbox: undefined });

		await ctx.db.patch('threadRecords', settled, { archivedAt: 5 });
		await ctx.db.patch('threadRecords', working, { status: 'running' });
		await ctx.db.patch('threadRecords', child, { parentThreadId: unsettled });
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const inboxes = await t.run(async (ctx) =>
		Promise.all(
			[unsettled, settled, working, child].map(
				async (id) => (await ctx.db.get('threadRecords', id))?.inbox ?? null
			)
		)
	);

	expect(inboxes).toEqual([
		{ state: 'unsettled' },
		{ state: 'settled', settledAt: 5 },
		{ state: 'working' },
		null
	]);
	vi.useRealTimers();
});

test('run removes retired preferences', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();

	const preferencesId = await t.run((ctx) =>
		ctx.db.insert('uiPreferences', {
			userId: 'user-1',
			theme: 'dark',
			shareConversationContent: true,
			restrictSubagentsToProvider: true
		})
	);

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const preferences = await t.run((ctx) => ctx.db.get('uiPreferences', preferencesId));
	expect(preferences).not.toHaveProperty('shareConversationContent');
	expect(preferences).not.toHaveProperty('restrictSubagentsToProvider');
	expect(preferences?.theme).toBe('dark');
	vi.useRealTimers();
});

test('deleteToolImages revisits tool images after their runs end', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);
	const { threadId: runningThreadId } = await seedOwnedThread(t);
	await t.run((ctx) => ctx.db.patch('threadRecords', runningThreadId, { status: 'running' }));

	const deleteToolImages = async () => {
		await t.mutation(internal.migrations.deleteToolImages, { reset: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	};

	const upload = (sha256: string, uploadThreadId = threadId) =>
		t.run(async (ctx) => {
			const storageId = await ctx.storage.store(new Blob(['png'], { type: 'image/png' }));

			const id = await ctx.db.insert('imageUploads', {
				userId: 'user-1',
				storageId,
				name: 'tool-image',
				mediaType: 'image/png',
				size: 3,
				attached: true,
				threadId: uploadThreadId,
				sha256
			});

			return { id, storageId };
		});

	const toolImage = await upload('a'.repeat(64));
	const runningToolImage = await upload('b'.repeat(64), runningThreadId);

	await deleteToolImages();

	const [toolImageRow, toolImageFile, runningRow, runningFile] = await t.run((ctx) =>
		Promise.all([
			ctx.db.get('imageUploads', toolImage.id),
			ctx.storage.getUrl(toolImage.storageId),
			ctx.db.get('imageUploads', runningToolImage.id),
			ctx.storage.getUrl(runningToolImage.storageId)
		])
	);

	expect(toolImageRow).toBeNull();
	expect(toolImageFile).toBeNull();
	expect(runningRow).not.toBeNull();
	expect(runningFile).not.toBeNull();

	const newToolImage = await upload('c'.repeat(64));
	await t.run((ctx) => ctx.db.patch('threadRecords', runningThreadId, { status: 'completed' }));

	await deleteToolImages();

	await t.run(async (ctx) => {
		for (const { id, storageId } of [runningToolImage, newToolImage]) {
			expect(await ctx.db.get('imageUploads', id)).toBeNull();
			expect(await ctx.storage.getUrl(storageId)).toBeNull();
		}
	});
	vi.useRealTimers();
});
