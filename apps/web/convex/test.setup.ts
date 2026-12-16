/// <reference types="vite/client" />

import migrationsTest from '@convex-dev/migrations/test';
import exaTest from '@exalabs/convex-exa/test';
import workpoolTest from '@convex-dev/workpool/test';
import posthogTest from '@posthog/convex/test';
import { vWorkId, type WorkId } from '@convex-dev/workpool';
import { parse } from 'convex-helpers/validators';
import { convexTest, type TestConvex } from 'convex-test';
import { vi } from 'vitest';
import { z } from 'zod';
import { api, internal } from '@convex/_generated/api';
import type { Id } from '@convex/_generated/dataModel';
import type { MutationCtx } from '@convex/_generated/server';
import type { FunctionArgs } from 'convex/server';
import type { CompletionProvider } from '@convex/lib/validators';
import { abandonRunRecord } from '@convex/lib/runFinalize';
import { getRunWithExecution } from '@convex/lib/runExecution';
import { MODEL_USAGE_UNITS_PER_DOLLAR } from '@convex/lib/tiers';
import schema from './schema';

export const modules = import.meta.glob([
	'./**/*.ts',
	'./**/*.js',
	'!./**/*.test.ts',
	'!./**/*.config.ts',
	'!./**/*.d.ts',
	'!./**/*test.setup.ts'
]);

export type ConvexTestInstance = TestConvex<typeof schema>;

/**
 * convex-test starts each transaction at or after the last commit, so once two
 * commits share a frozen fake millisecond, functions see Date.now() 1ms ahead.
 * Call this before a transaction whose timestamps the test asserts exactly.
 */
export function tickPastLastCommit() {
	vi.setSystemTime(Date.now() + 1);
}

type VaultEntry = { id: string; name: string; value: string; metadata: { version_id: string } };

export type FetchHandler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/** Fakes WorkOS Vault's version checks; other URLs go to `fallback`. */
export function stubVault(fallback?: FetchHandler): Map<string, VaultEntry> {
	const entries = new Map<string, VaultEntry>();
	let versions = 0;
	const nextVersion = () => `version_${(versions += 1)}`;

	vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));

		if (url.origin !== 'https://api.workos.com') {
			return fallback ? await fallback(url, init) : new Response(null, { status: 404 });
		}

		const byName = url.pathname.match(/^\/vault\/v1\/kv\/name\/(.+)$/);
		const byId = url.pathname.match(/^\/vault\/v1\/kv\/([^/]+)$/);
		const entryWithId = (id: string) => [...entries.values()].find((entry) => entry.id === id);

		if (byName) {
			const entry = entries.get(decodeURIComponent(byName[1]!));

			return entry ? Response.json(entry) : new Response(null, { status: 404 });
		}

		if (init?.method === 'POST' && url.pathname === '/vault/v1/kv') {
			const body = z
				.object({ name: z.string(), value: z.string() })
				.parse(JSON.parse(String(init.body)));

			if (entries.has(body.name)) return new Response(null, { status: 409 });

			const entry = {
				id: `secret_${entries.size + 1}_${versions}`,
				...body,
				metadata: { version_id: nextVersion() }
			};

			entries.set(entry.name, entry);

			return Response.json(entry);
		}

		const entry = byId ? entryWithId(decodeURIComponent(byId[1]!)) : undefined;

		if (!entry) return new Response(null, { status: 404 });

		if (init?.method === 'PUT') {
			const body = z
				.object({ value: z.string(), version_check: z.string() })
				.parse(JSON.parse(String(init.body)));

			if (body.version_check !== entry.metadata.version_id)
				return new Response(null, { status: 409 });
			entries.set(entry.name, {
				...entry,
				value: body.value,
				metadata: { version_id: nextVersion() }
			});

			return Response.json(entries.get(entry.name));
		}

		if (init?.method === 'DELETE') {
			if (url.searchParams.get('version_check') !== entry.metadata.version_id) {
				return new Response(null, { status: 409 });
			}

			entries.delete(entry.name);

			return new Response(null, { status: 204 });
		}

		return new Response(null, { status: 405 });
	});

	return entries;
}

export async function finishDueScheduledFunctions(t: ConvexTestInstance) {
	for (let iteration = 0; iteration < 1000; iteration++) {
		const pending = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());

		if (
			!pending.some(
				(entry) => entry.state.kind === 'pending' && entry.scheduledTime <= Date.now() + 1
			)
		)
			return;
		await vi.advanceTimersByTimeAsync(1);
		await t.finishInProgressScheduledFunctions();
	}

	throw new Error('Due scheduled functions did not settle.');
}

export function fixtureWorkId(value: string): WorkId {
	return parse(vWorkId, value);
}

export function insertUser(ctx: MutationCtx, subject: string, dodoCustomerId?: string) {
	return ctx.db.insert('users', {
		subject,
		tokenIdentifier: subject,
		email: `${subject}@example.com`,
		dodoCustomerId
	});
}

export function insertDraftFile(ctx: MutationCtx, userId: string) {
	return ctx.db.insert('files', {
		userId,
		sha256: 'a'.repeat(64),
		blobId: 'blob',
		name: 'robot.png',
		mediaType: 'image/png',
		size: 5
	});
}

const DODO_WEBHOOK_SECRET = 'test_webhook_secret';

export function stubDodoEnv() {
	vi.stubEnv('DODO_PAYMENTS_API_KEY', 'test_key');
	vi.stubEnv('DODO_PAYMENTS_ENVIRONMENT', 'test_mode');
	vi.stubEnv(
		'DODO_PAYMENTS_WEBHOOK_SECRET',
		`whsec_${Buffer.from(DODO_WEBHOOK_SECRET).toString('base64')}`
	);
}

export async function sendDodoWebhook<Data>(
	t: ConvexTestInstance,
	type: string,
	data: Data,
	{ tamper = false } = {}
) {
	const body = JSON.stringify({ business_id: 'business', type, timestamp: new Date(), data });
	const webhookId = `webhook_${crypto.randomUUID()}`;
	const timestamp = String(Math.floor(Date.now() / 1_000));
	const encoder = new TextEncoder();

	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(DODO_WEBHOOK_SECRET),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);

	const signature = await crypto.subtle.sign(
		'HMAC',
		key,
		encoder.encode(`${webhookId}.${timestamp}.${body}`)
	);

	return await t.fetch('/dodopayments-webhook', {
		method: 'POST',
		body,
		headers: {
			'webhook-id': webhookId,
			'webhook-timestamp': timestamp,
			'webhook-signature': tamper
				? 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
				: `v1,${Buffer.from(signature).toString('base64')}`
		}
	});
}

export async function seedTiers(t: ConvexTestInstance): Promise<void> {
	await t.run(async (ctx) => {
		await ctx.db.insert('tiers', {
			tierId: 'free',
			label: 'Free',
			monthly: 15 * MODEL_USAGE_UNITS_PER_DOLLAR
		});
		await ctx.db.insert('tiers', {
			tierId: 'pro',
			label: 'Pro',
			monthlyProductId: 'prod_pro',
			annualProductId: 'prod_pro_annual',
			monthly: 75 * MODEL_USAGE_UNITS_PER_DOLLAR
		});
		await ctx.db.insert('tiers', {
			tierId: 'max',
			label: 'Max',
			monthlyProductId: 'prod_max',
			monthly: 500 * MODEL_USAGE_UNITS_PER_DOLLAR
		});
	});
}

type AuthenticatedTest = ReturnType<ConvexTestInstance['withIdentity']>;

export function toolTranscriptAssignment(
	runId: Id<'runs'>,
	claimId: string,
	sectionOrdinal = 1,
	attemptSeq = 0,
	streamId = `test-stream-${sectionOrdinal}`
) {
	return {
		attemptSeq,
		streamId,
		sectionOrdinal,
		toolInvocationId: `test-invocation-${sectionOrdinal}`,
		sectionKey: `agent:${runId}:${claimId}:${attemptSeq}:section:${sectionOrdinal}`
	};
}

export const emptyCompletionAssignments = {
	work: { ranges: [] },
	toolInvocations: [],
	sections: []
};

export const knownProviders: CompletionProvider[] = ['spikonado', 'openai', 'chatgpt'];

export function initConvexTest(): ConvexTestInstance {
	const t = convexTest({ schema, modules, transactionLimits: true });
	migrationsTest.register(t);
	exaTest.register(t);
	workpoolTest.register(t, 'webSearchWorkpool');
	posthogTest.register(t);

	return t;
}

export async function seedOwnedThread(
	t: ConvexTestInstance,
	subject = 'user_alice'
): Promise<{
	asUser: AuthenticatedTest;
	subject: string;
	repositoryKey: string;
	threadId: Id<'threadRecords'>;
}> {
	const asUser = t.withIdentity({ subject });
	const repositoryKey = 'alpha';
	const threadId = await seedThreadRecord(t, subject, repositoryKey);

	return {
		asUser,
		subject,
		repositoryKey,
		threadId
	};
}

export function expectThreadFound<T>(value: T | null): T {
	if (!value) throw new Error('Thread not found.');

	return value;
}

export async function readTranscriptRange(
	asUser: AuthenticatedTest,
	threadId: Id<'threadRecords'>,
	start: number,
	end: number
) {
	return expectThreadFound(
		await asUser.query(api.transcript.getPartsPage, { threadId, start, end, order: 'asc' })
	);
}

export async function readTranscriptState(
	asUser: AuthenticatedTest,
	threadId: Id<'threadRecords'>
) {
	return expectThreadFound(await asUser.query(api.transcript.getState, { threadId }));
}

export async function readThread(asUser: AuthenticatedTest, threadId: Id<'threadRecords'>) {
	return expectThreadFound(await asUser.query(api.threads.getByThreadId, { threadId }));
}

export async function seedThreadRecord(
	t: ConvexTestInstance,
	userId: string,
	repositoryKey: string
): Promise<Id<'threadRecords'>> {
	return await t.run(async (ctx) => {
		const submissionId = `thread-${userId}-${Date.now()}-${Math.random()}`;

		const threadId = await ctx.db.insert('threadRecords', {
			userId,
			status: 'completed',
			repositoryKey,
			selectedModel: 'gpt-5.6-sol',
			completionProvider: 'spikonado',
			reasoningEffort: 'medium',
			serviceTier: 'standard',
			lastMessageAt: Date.now(),
			inbox: { state: 'unsettled' }
		});

		const runId = await ctx.db.insert('runs', {
			threadId,
			userId,
			submissionId,
			status: 'completed',
			executionSecretHash: 'fixture',
			selectedModel: 'gpt-5.6-sol',
			completionProvider: 'spikonado',
			reasoningEffort: 'medium',
			serviceTier: 'standard',
			completedAt: Date.now()
		});

		await ctx.db.insert('runExecutionStates', {
			runId,
			completionAttemptSeq: 0,
			terminalJobsReconciled: true
		});

		return threadId;
	});
}

export function settledFields(at: number) {
	return { archivedAt: at, inbox: { state: 'settled', settledAt: at } } as const;
}

export async function abandonRun(t: ConvexTestInstance, runId: Id<'runs'>) {
	await t.run(async (ctx) => {
		await abandonRunRecord(ctx, (await getRunWithExecution(ctx.db, runId))!);
	});
}

export async function insertQueuedRun(
	t: ConvexTestInstance,
	asUser: AuthenticatedTest,
	args: {
		threadId: Id<'threadRecords'>;
		submissionId: string;
		executionSecret: string;
		prompt: string;
		fileIds?: Id<'files'>[];
		selectedModel?: string;
		completionProvider?: CompletionProvider;
		reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
		fastMode?: boolean;
		serviceTier?: string;
		machineId?: string;
		continuationOfRunId?: Id<'runs'>;
		automaticRecovery?: boolean;
	}
) {
	const thread = await readThread(asUser, args.threadId);

	const request: FunctionArgs<typeof internal.agentRuntime.insertGatewayRun> = {
		userId: thread.userId,
		submissionId: args.submissionId,
		threadId: args.threadId,
		prompt: args.prompt,
		fileIds: args.fileIds ?? [],
		selectedModel: args.selectedModel ?? 'gpt-5.6-sol',
		completionProvider: args.completionProvider ?? 'spikonado',
		reasoningEffort: args.reasoningEffort ?? 'medium',
		serviceTier: args.serviceTier ?? (args.fastMode === undefined ? 'standard' : undefined),
		fastMode: args.fastMode,
		executionSecret: args.executionSecret,
		machineId: args.machineId
	};

	if (args.continuationOfRunId) request.continuationOfRunId = args.continuationOfRunId;

	if (args.automaticRecovery) request.automaticRecovery = true;

	return await t.mutation(internal.agentRuntime.insertGatewayRun, request);
}

export async function createQueuedRun(
	t: ConvexTestInstance,
	asUser: AuthenticatedTest,
	threadId: Id<'threadRecords'>,
	submissionId: string,
	executionSecret: string,
	prompt = 'Do the thing'
) {
	return await insertQueuedRun(t, asUser, { threadId, submissionId, executionSecret, prompt });
}

export async function startRun(
	t: ConvexTestInstance,
	claim: { runId: Id<'runs'>; claimId: string; executionSecret: string }
) {
	const started = await t.mutation(api.agentRuntime.start, claim);
	await t.mutation(api.agentRuntime.beginRun, { ...claim, workspaceContext: [] });

	return started;
}

export async function seedStartedWebJob(
	t: ConvexTestInstance,
	options: {
		executionSecret: string;
		kind: 'web_search' | 'scrape_url';
		payload: { query: string } | { url: string };
		prompt?: string;
		claimId?: string;
		tier?: string;
	}
) {
	const { asUser, subject, threadId } = await seedOwnedThread(t);
	const claimId = options.claimId ?? 'claim-a';
	const tier = options.tier ?? 'pro';

	await seedTiers(t);
	await t.run(async (ctx) => {
		const existing = await ctx.db
			.query('users')
			.withIndex('by_subject', (query) => query.eq('subject', subject))
			.unique();
		const id = existing?._id ?? (await insertUser(ctx, subject));

		if (tier !== 'free') await ctx.db.patch('users', id, { grantedTier: tier });
	});

	const created = await createQueuedRun(
		t,
		asUser,
		threadId,
		options.executionSecret,
		options.executionSecret,
		options.prompt ?? 'Search'
	);

	await startRun(t, { runId: created.runId, claimId, executionSecret: options.executionSecret });

	const job = await asUser.mutation(api.agentRuntime.beginToolJob, {
		runId: created.runId,
		claimId,
		...toolTranscriptAssignment(created.runId, claimId),
		kind: options.kind,
		payload: options.payload,
		executionSecret: options.executionSecret
	});

	return {
		asUser,
		runId: created.runId,
		claimId,
		jobId: job.jobId,
		executionSecret: options.executionSecret
	};
}
