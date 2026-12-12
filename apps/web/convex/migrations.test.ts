import { expect, test, vi } from 'vitest';
import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import type { TranscriptCompletionItem } from '@convex/lib/validators';
import { credentialName } from '@convex/lib/workosVault';
import {
	initConvexTest,
	insertUser,
	seedOwnedThread,
	seedThreadRecord,
	stubVault
} from '@convex/test.setup';
import { getOrCreateTranscriptState, getTranscriptState } from '@convex/lib/transcriptParts';

const DAY = 86_400_000;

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

test('run backfills tool invocation IDs from source keys', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);
	const migratedSourceKey = 'migrated-tool:message-1:web_search_3';

	const toolPart = {
		threadId,
		kind: 'tool' as const,
		tool: { callId: 'web_search_3', name: 'web_search', status: 'completed' as const },
		work: { ranges: [] }
	};

	const [migratedId, currentId] = await t.run(async (ctx) => {
		const run = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
			.unique();

		if (!run) throw new Error('Missing fixture run.');

		return Promise.all([
			ctx.db.insert('threadTranscriptParts', {
				...toolPart,
				runId: run._id,
				number: 0,
				sourceKey: migratedSourceKey
			}),
			ctx.db.insert('threadTranscriptParts', {
				...toolPart,
				runId: run._id,
				number: 1,
				sourceKey: 'tool:invocation-1:finished',
				tool: { ...toolPart.tool, toolInvocationId: 'invocation-1' }
			})
		]);
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const [migrated, current] = await t.run((ctx) =>
		Promise.all([
			ctx.db.get('threadTranscriptParts', migratedId),
			ctx.db.get('threadTranscriptParts', currentId)
		])
	);

	expect(migrated?.tool?.toolInvocationId).toBe(migratedSourceKey);
	expect(current?.tool?.toolInvocationId).toBe('invocation-1');
	vi.useRealTimers();
});

test('run backfills completion tool invocation IDs by item index and preserves legacy history', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);

	const toolCall = {
		type: 'tool-call' as const,
		callId: 'reused-call',
		name: 'web_search',
		input: { query: 'transcripts' },
		providerMetadata: { provider: 'preserved' }
	};

	const completion = {
		streamId: 'legacy-stream',
		items: [
			{ type: 'text' as const, id: 'text-1', text: 'Searching.' },
			toolCall,
			{ type: 'reasoning' as const, id: 'reasoning-1', text: 'Compare results.' },
			{ ...toolCall, input: { query: 'tool calls' } },
			{ ...toolCall, toolInvocationId: 'already-present' },
			{ ...toolCall, callId: 'unassigned-call' }
		]
	};

	const work = {
		ranges: [{ start: 1, end: 6, sectionKey: 'legacy-section' }],
		toolInvocations: [
			{ item: 3, toolInvocationId: 'second-invocation' },
			{ item: 1, toolInvocationId: 'first-invocation' },
			{ item: 4, toolInvocationId: 'stale-assignment' }
		]
	};

	const parts = await t.run(async (ctx) => {
		const run = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
			.unique();

		if (!run) throw new Error('Missing fixture run.');

		const bodies = [
			{ completion, work },
			{ completion: { items: [toolCall] }, work: { ranges: [] } }
		];

		return Promise.all(
			bodies.map(async (body, number) => {
				const id = await ctx.db.insert('threadTranscriptParts', {
					threadId,
					runId: run._id,
					kind: 'completion',
					number,
					sourceKey: `completion:legacy:${number}`,
					...body
				});

				return ctx.db.get('threadTranscriptParts', id);
			})
		);
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const migrated = await t.run((ctx) =>
		ctx.db
			.query('threadTranscriptParts')
			.withIndex('by_threadId_and_number', (q) => q.eq('threadId', threadId))
			.collect()
	);

	const items: TranscriptCompletionItem[] = [...completion.items];
	items[1] = { ...toolCall, toolInvocationId: 'first-invocation' };
	items[3] = { ...toolCall, input: { query: 'tool calls' }, toolInvocationId: 'second-invocation' };
	expect(migrated).toEqual([{ ...parts[0], completion: { ...completion, items } }, parts[1]]);

	await t.mutation(internal.migrations.backfillCompletionToolInvocationIds, {
		cursor: null,
		oneBatchOnly: true,
		dryRun: false
	});
	expect(await t.run((ctx) => ctx.db.query('threadTranscriptParts').collect())).toEqual(migrated);
	vi.useRealTimers();
});

test('run splits legacy artifact content without changing identity or overwriting an intervening edit', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const asUser = t.withIdentity({ subject: 'user_alice' });

	const artifactId = await t.run((ctx) =>
		ctx.db.insert('artifacts', {
			userId: 'user_alice',
			scope: 'project',
			repositoryKey: 'alpha',
			registrationId: 'registration',
			content: '<p>hi</p>',
			type: 'html',
			sourcePath: 'docs/page.html',
			title: 'page.html',
			revision: 1,
			updatedAt: 1
		})
	);

	const editedId = await t.run((ctx) =>
		ctx.db.insert('artifacts', {
			userId: 'user_alice',
			scope: 'project',
			repositoryKey: 'alpha',
			registrationId: 'edited',
			content: 'before deploy',
			title: 'edited.md',
			revision: 4,
			updatedAt: 1
		})
	);

	expect(
		await asUser.query(api.artifacts.getArtifact, { artifactId, repositoryKey: 'alpha' })
	).toMatchObject({ content: '<p>hi</p>', revision: 1 });
	expect(
		await asUser.mutation(api.artifacts.syncArtifact, {
			artifactId: editedId,
			repositoryKey: 'alpha',
			expectedRevision: 4,
			content: 'edited after deploy'
		})
	).toBe(true);

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const artifact = await t.run((ctx) => ctx.db.get('artifacts', artifactId));
	expect(artifact).not.toHaveProperty('type');
	expect(artifact).not.toHaveProperty('content');
	expect(artifact).not.toHaveProperty('scope');
	expect(artifact).not.toHaveProperty('sourcePath');
	expect(artifact).toMatchObject({
		title: 'page.html',
		revision: 1,
		registrationId: 'registration'
	});
	expect(
		await asUser.query(api.artifacts.getArtifact, { artifactId, repositoryKey: 'alpha' })
	).toMatchObject({ content: '<p>hi</p>', revision: 1 });
	expect(
		await asUser.query(api.artifacts.getArtifact, { artifactId: editedId, repositoryKey: 'alpha' })
	).toMatchObject({ content: 'edited after deploy', revision: 5 });
	await t.mutation(internal.migrations.splitArtifactContents, {
		cursor: null,
		oneBatchOnly: true,
		dryRun: false
	});
	expect(await t.run((ctx) => ctx.db.query('artifactContents').collect())).toHaveLength(2);
	vi.useRealTimers();
});

test.each([
	{ legacyStripped: 2, currentStripped: 4 },
	{ legacyStripped: -1, currentStripped: undefined }
])(
	'run moves legacy context and preserves active transcript state (%j)',
	async ({ legacyStripped, currentStripped }) => {
		vi.useFakeTimers();
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);
		const { threadId: activeThreadId } = await seedOwnedThread(t);

		const oldContext = {
			contextSummary: 'Covered work',
			contextSummaryPartCount: 0,
			contextSummaryHandoffKey: 'old-handoff',
			reasoningStrippedThroughPartNumber: legacyStripped
		};

		const newContext = {
			contextSummary: 'Newer summary',
			contextSummaryPartCount: 5,
			contextSummaryHandoffKey: 'new-handoff',
			reasoningStrippedThroughPartNumber: currentStripped
		};

		await t.run(async (ctx) => {
			await ctx.db.patch('threadRecords', threadId, oldContext);
			await ctx.db.patch('threadRecords', activeThreadId, oldContext);
			const state = await getOrCreateTranscriptState(ctx, activeThreadId);
			await ctx.db.patch('threadTranscriptStates', state._id, {
				...newContext,
				totalParts: 7
			});
		});

		const before = await asUser.query(api.transcript.getState, { threadId });
		await t.mutation(internal.migrations.run, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);

		const [migrated, active, thread] = await t.run((ctx) =>
			Promise.all([
				getTranscriptState(ctx, threadId),
				getTranscriptState(ctx, activeThreadId),
				ctx.db.get('threadRecords', threadId)
			])
		);

		expect(migrated).toMatchObject({ ...oldContext, totalParts: 0 });
		expect(active).toMatchObject({
			...newContext,
			reasoningStrippedThroughPartNumber: currentStripped ?? legacyStripped,
			totalParts: 7
		});

		for (const field of Object.keys(oldContext)) expect(thread).not.toHaveProperty(field);
		expect(await asUser.query(api.transcript.getState, { threadId })).toEqual(before);
		vi.useRealTimers();
	}
);

test('run moves tier grants to users, strips projection fields and empties retired billing tables', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();

	const { grantUserId, revokedUserId, paidId, checkId } = await t.run(async (ctx) => {
		const checkId = await ctx.scheduler.runAfter(
			DAY,
			internal.billingAudit.deleteWebhookEvents,
			{}
		);

		const grantUserId = await insertUser(ctx, 'grant');
		await ctx.db.insert('subscriptions', { userId: 'grant', tier: 'pro', status: 'active' });
		const revokedUserId = await insertUser(ctx, 'revoked');
		await ctx.db.insert('subscriptions', {
			userId: 'revoked',
			tier: 'max',
			status: 'cancelled',
			eventAt: 2
		});
		await ctx.db.insert('subscriptions', {
			userId: 'revoked',
			tier: 'pro',
			status: 'active',
			eventAt: 1
		});
		await ctx.db.insert('subscriptions', { userId: 'bootstrap', tier: 'free', status: 'active' });
		await ctx.db.insert('subscriptionReconciliations', { subscriptionId: 'retired' });
		await ctx.db.insert('supersededSubscriptions', { dodoSubscriptionId: 'sub_retired' });
		await ctx.db.insert('billingCheckoutSessions', { attemptId: 'retired' });
		await ctx.db.insert('billingCheckoutAttempts', { attemptId: 'retired' });
		await ctx.db.insert('dodoPricingCache', { productId: 'prod_retired' });

		const paidId = await ctx.db.insert('subscriptions', {
			userId: 'paid',
			tier: 'pro',
			status: 'active',
			eventAt: 1,
			dodoSubscriptionId: 'sub_paid',
			dodoProductId: 'prod_pro',
			billingPeriodStart: 1,
			billingPeriodEnd: 2,
			cancelAtNextBillingDate: false,
			accessPhase: 'paid',
			billingPeriodCheckId: checkId,
			quotaResetAt: 5,
			quotaGeneration: 2
		});

		return { grantUserId, revokedUserId, paidId, checkId };
	});

	await t.mutation(internal.migrations.run, {});

	for (let step = 0; step < 30; step += 1) {
		vi.advanceTimersByTime(1);
		await t.finishInProgressScheduledFunctions();
	}

	const state = await t.run(async (ctx) => ({
		grantUser: await ctx.db.get('users', grantUserId),
		revokedUser: await ctx.db.get('users', revokedUserId),
		subscriptions: await ctx.db.query('subscriptions').collect(),
		paid: await ctx.db.get('subscriptions', paidId),
		check: await ctx.db.system.get('_scheduled_functions', checkId),
		retired: [
			...(await ctx.db.query('subscriptionReconciliations').collect()),
			...(await ctx.db.query('supersededSubscriptions').collect()),
			...(await ctx.db.query('billingCheckoutSessions').collect()),
			...(await ctx.db.query('billingCheckoutAttempts').collect()),
			...(await ctx.db.query('dodoPricingCache').collect())
		]
	}));

	expect(state.grantUser?.grantedTier).toBe('pro');
	expect(state.revokedUser).not.toHaveProperty('grantedTier');
	expect(state.subscriptions).toHaveLength(1);
	expect(state.paid).toEqual({
		_id: paidId,
		_creationTime: expect.any(Number),
		userId: 'paid',
		status: 'active',
		dodoSubscriptionId: 'sub_paid',
		dodoProductId: 'prod_pro',
		billingPeriodStart: 1,
		billingPeriodEnd: 2,
		cancelAtNextBillingDate: false,
		quotaResetAt: 5,
		syncedAt: 0
	});
	expect(state.check?.state.kind).toBe('canceled');
	expect(state.retired).toEqual([]);
	vi.useRealTimers();
});

test('run removes stored question settle timestamps', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);

	const questionId = await t.run(async (ctx) => {
		const run = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
			.unique();

		if (!run) throw new Error('Missing fixture run.');

		const jobId = await ctx.db.insert('executorJobs', {
			threadId,
			runId: run._id,
			kind: 'ask_question',
			toolInvocationId: 'invocation-question',
			payload: { question: 'Which?', options: [{ id: 'a', label: 'A' }] },
			status: 'completed',
			enqueuedAt: 1,
			claimedAt: 1,
			sequence: 0
		});

		return ctx.db.insert('agentQuestions', {
			threadId,
			runId: run._id,
			jobId,
			question: 'Which?',
			options: [{ id: 'a', label: 'A' }],
			status: 'skipped',
			answeredAt: 1,
			sequence: 1
		});
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const question = await t.run((ctx) => ctx.db.get('agentQuestions', questionId));
	expect(question).not.toHaveProperty('answeredAt');
	expect(question?.status).toBe('skipped');
	vi.useRealTimers();
});

test('run backfills missing completion providers as spikonado', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const [thread, run] = await t.run(async (ctx) =>
		Promise.all([
			ctx.db.get('threadRecords', threadId),
			ctx.db
				.query('runs')
				.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
				.unique()
		])
	);

	expect(thread?.completionProvider).toBe('spikonado');
	expect(run?.completionProvider).toBe('spikonado');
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

test('run counts waiting descendants and moves their working roots to unsettled', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const root = await seedThreadRecord(t, 'user_alice', 'alpha');
	const subagent = await seedThreadRecord(t, 'user_alice', 'alpha');

	const rootState = await t.run(async (ctx) => {
		await ctx.db.patch('threadRecords', root, { status: 'running', inbox: { state: 'working' } });
		await ctx.db.patch('threadRecords', subagent, { parentThreadId: root, inbox: undefined });

		const run = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', subagent))
			.first();

		const question = { threadId: subagent, runId: run!._id, sequence: 0 };

		const jobId = await ctx.db.insert('executorJobs', {
			...question,
			kind: 'ask_question',
			payload: { question: 'Continue?', options: [] },
			status: 'completed',
			enqueuedAt: 0,
			toolInvocationId: 'question'
		});

		await ctx.db.insert('agentQuestions', {
			...question,
			jobId,
			question: 'Continue?',
			options: [],
			status: 'pending'
		});

		const counts = { descendantCount: 1, activeDescendantCount: 1, workingDescendantCount: 0 };
		await ctx.db.insert('threadHierarchyStates', {
			threadId: subagent,
			...counts,
			descendantCount: 0
		});

		return await ctx.db.insert('threadHierarchyStates', { threadId: root, ...counts });
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	expect(
		(await t.run((ctx) => ctx.db.get('threadHierarchyStates', rootState)))?.waitingDescendantCount
	).toBe(1);
	expect((await t.run((ctx) => ctx.db.get('threadRecords', root)))?.inbox).toEqual({
		state: 'unsettled'
	});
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

test('post-deploy migrations remove old attachments and revisit tool images after runs end', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);
	const { threadId: runningThreadId } = await seedOwnedThread(t);
	await t.run((ctx) => ctx.db.patch('threadRecords', runningThreadId, { status: 'running' }));

	const runPostDeployMigrations = async () => {
		await t.mutation(internal.migrations.run, {});
		await t.mutation(internal.migrations.deleteToolImages, { reset: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	};

	const upload = (name: string, sha256?: string, uploadThreadId = threadId) =>
		t.run(async (ctx) => {
			const storageId = await ctx.storage.store(new Blob(['png'], { type: 'image/png' }));

			const id = await ctx.db.insert('imageUploads', {
				userId: 'user-1',
				storageId,
				name,
				mediaType: 'image/png',
				size: 3,
				attached: true,
				threadId: uploadThreadId,
				sha256
			});

			return { id, storageId };
		});

	const attachment = await upload('photo.png');
	const toolImage = await upload('tool-image', 'a'.repeat(64));
	const runningToolImage = await upload('tool-image', 'b'.repeat(64), runningThreadId);

	await runPostDeployMigrations();

	const [attachmentRow, attachmentFile, toolImageRow, toolImageFile, runningRow, runningFile] =
		await t.run((ctx) =>
			Promise.all([
				ctx.db.get('imageUploads', attachment.id),
				ctx.storage.getUrl(attachment.storageId),
				ctx.db.get('imageUploads', toolImage.id),
				ctx.storage.getUrl(toolImage.storageId),
				ctx.db.get('imageUploads', runningToolImage.id),
				ctx.storage.getUrl(runningToolImage.storageId)
			])
		);

	expect(attachmentRow).toBeNull();
	expect(attachmentFile).toBeNull();
	expect(toolImageRow).toBeNull();
	expect(toolImageFile).toBeNull();
	expect(runningRow).not.toBeNull();
	expect(runningFile).not.toBeNull();

	const newToolImage = await upload('tool-image', 'c'.repeat(64));
	await t.run((ctx) => ctx.db.patch('threadRecords', runningThreadId, { status: 'completed' }));

	await runPostDeployMigrations();

	await t.run(async (ctx) => {
		for (const { id, storageId } of [runningToolImage, newToolImage]) {
			expect(await ctx.db.get('imageUploads', id)).toBeNull();
			expect(await ctx.storage.getUrl(storageId)).toBeNull();
		}
	});
	vi.useRealTimers();
});

test('run strips jobs of reconciled runs and keeps jobs of runs still reconciling', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { threadId } = await seedOwnedThread(t);

	const [reconciledJobId, reconcilingJobId] = await t.run(async (ctx) => {
		const reconciledRun = await ctx.db
			.query('runs')
			.withIndex('by_threadId', (q) => q.eq('threadId', threadId))
			.unique();

		if (!reconciledRun) throw new Error('Missing fixture run.');

		const reconcilingRunId = await ctx.db.insert('runs', {
			threadId,
			userId: reconciledRun.userId,
			submissionId: 'reconciling-submission',
			status: 'completed',
			executionSecretHash: 'fixture',
			selectedModel: reconciledRun.selectedModel,
			reasoningEffort: reconciledRun.reasoningEffort,
			fastMode: false
		});

		await ctx.db.insert('runExecutionStates', {
			runId: reconcilingRunId,
			completionAttemptSeq: 0,
			terminalJobsReconciled: false
		});

		const job = {
			threadId,
			kind: 'read_skill' as const,
			payload: { name: 'example' },
			status: 'completed' as const,
			result: 'Skill',
			enqueuedAt: 1,
			sequence: 0
		};

		return Promise.all([
			ctx.db.insert('executorJobs', {
				...job,
				runId: reconciledRun._id,
				toolInvocationId: 'reconciled'
			}),
			ctx.db.insert('executorJobs', {
				...job,
				runId: reconcilingRunId,
				toolInvocationId: 'reconciling'
			})
		]);
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	const [reconciledJob, reconcilingJob] = await t.run((ctx) =>
		Promise.all([
			ctx.db.get('executorJobs', reconciledJobId),
			ctx.db.get('executorJobs', reconcilingJobId)
		])
	);

	expect(reconciledJob).not.toHaveProperty('payload');
	expect(reconciledJob).not.toHaveProperty('result');
	expect(reconcilingJob).toMatchObject({ payload: { name: 'example' }, result: 'Skill' });
	vi.useRealTimers();
});

test('run dates each tree from its latest subagent message', async () => {
	vi.useFakeTimers();
	const t = initConvexTest();
	const { subject, threadId: root } = await seedOwnedThread(t);
	const subagent = await seedThreadRecord(t, subject, 'alpha');
	const nested = await seedThreadRecord(t, subject, 'alpha');

	const stateId = await t.run(async (ctx) => {
		await ctx.db.patch('threadRecords', subagent, { parentThreadId: root, lastMessageAt: 20 });
		await ctx.db.patch('threadRecords', nested, { parentThreadId: subagent, lastMessageAt: 30 });

		return await ctx.db.insert('threadHierarchyStates', {
			threadId: root,
			descendantCount: 2,
			activeDescendantCount: 0,
			workingDescendantCount: 0
		});
	});

	await t.mutation(internal.migrations.run, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	expect((await t.run((ctx) => ctx.db.get('threadHierarchyStates', stateId)))?.lastActivityAt).toBe(
		30
	);
	vi.useRealTimers();
});
