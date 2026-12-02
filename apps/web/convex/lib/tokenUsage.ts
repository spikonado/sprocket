import type { Doc } from '@convex/_generated/dataModel';
import type { MutationCtx } from '@convex/_generated/server';
import { getRunExecutionState } from '@convex/lib/runExecution';
import {
	isRunFinalStatus,
	type ModelCallUsage,
	type TokenCounts,
	type TokenUsageTotals
} from '@convex/lib/validators';

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const utf8Encoder = new TextEncoder();

function isAtOrBeforeUtf8(a: string, b: string): boolean {
	const aBytes = utf8Encoder.encode(a);
	const bBytes = utf8Encoder.encode(b);
	const length = Math.min(aBytes.length, bBytes.length);

	for (let i = 0; i < length; i++) {
		if (aBytes[i] !== bBytes[i]) return aBytes[i] < bBytes[i];
	}

	return aBytes.length <= bBytes.length;
}

export const emptyCounts: TokenCounts = {
	inputTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	outputTokens: 0,
	reasoningTokens: 0
};

type UsageTotals = Pick<TokenUsageTotals, 'calls' | 'standard' | 'longContext'>;

type TotalsKey = Pick<TokenUsageTotals, 'provider' | 'model' | 'serviceTier' | 'cacheWriteTtl'>;

function totalsKey(entry: TotalsKey): TotalsKey {
	return {
		provider: entry.provider,
		model: entry.model,
		serviceTier: entry.serviceTier,
		cacheWriteTtl: entry.cacheWriteTtl
	};
}

function assertValidCounts(call: ModelCallUsage): void {
	const valid =
		[
			call.inputTokens,
			call.cacheReadTokens,
			call.cacheWriteTokens,
			call.outputTokens,
			call.reasoningTokens
		].every((count) => Number.isSafeInteger(count) && count >= 0) &&
		call.cacheReadTokens + call.cacheWriteTokens <= call.inputTokens &&
		call.reasoningTokens <= call.outputTokens;

	if (!valid) throw new Error('Invalid token count.');
}

function addCounts(total: TokenCounts, call: TokenCounts): TokenCounts {
	return {
		inputTokens: total.inputTokens + call.inputTokens,
		cacheReadTokens: total.cacheReadTokens + call.cacheReadTokens,
		cacheWriteTokens: total.cacheWriteTokens + call.cacheWriteTokens,
		outputTokens: total.outputTokens + call.outputTokens,
		reasoningTokens: total.reasoningTokens + call.reasoningTokens
	};
}

function addCall(totals: UsageTotals | null, call: ModelCallUsage): UsageTotals {
	const standard = totals?.standard ?? emptyCounts;
	const longContext = totals?.longContext ?? emptyCounts;

	return {
		calls: (totals?.calls ?? 0) + 1,
		standard: call.longContext ? standard : addCounts(standard, call),
		longContext: call.longContext ? addCounts(longContext, call) : longContext
	};
}

export function sumModelCalls(
	calls: readonly ModelCallUsage[],
	initialTotals: readonly TokenUsageTotals[] = []
): TokenUsageTotals[] {
	const totals = new Map<string, TokenUsageTotals>();

	for (const entry of initialTotals) {
		const key = totalsKey(entry);
		totals.set(JSON.stringify(key), { ...entry });
	}

	for (const call of calls) {
		const key = totalsKey(call);
		const keyId = JSON.stringify(key);

		totals.set(keyId, {
			...key,
			...addCall(totals.get(keyId) ?? null, call)
		});
	}

	return [...totals.values()];
}

async function addToThreadTotals(
	ctx: MutationCtx,
	thread: Doc<'threadRecords'>,
	call: ModelCallUsage
) {
	const existing = await ctx.db
		.query('threadTokenUsage')
		.withIndex('by_threadId_model', (query) =>
			query
				.eq('threadId', thread._id)
				.eq('provider', call.provider)
				.eq('model', call.model)
				.eq('serviceTier', call.serviceTier)
				.eq('cacheWriteTtl', call.cacheWriteTtl)
		)
		.unique();

	const totals = addCall(existing, call);

	if (existing) {
		await ctx.db.patch('threadTokenUsage', existing._id, totals);
	} else {
		await ctx.db.insert('threadTokenUsage', {
			threadId: thread._id,
			userId: thread.userId,
			...totalsKey(call),
			...totals
		});
	}
}

async function addToUserBucket(
	ctx: MutationCtx,
	userId: string,
	granularity: 'hour' | 'day',
	now: number,
	call: ModelCallUsage
) {
	const size = granularity === 'hour' ? HOUR_MS : DAY_MS;
	const bucketStart = now - (now % size);

	const existing = await ctx.db
		.query('userTokenUsage')
		.withIndex('by_userId_bucket', (query) =>
			query
				.eq('userId', userId)
				.eq('granularity', granularity)
				.eq('bucketStart', bucketStart)
				.eq('provider', call.provider)
				.eq('model', call.model)
				.eq('serviceTier', call.serviceTier)
				.eq('cacheWriteTtl', call.cacheWriteTtl)
		)
		.unique();

	const totals = addCall(existing, call);

	if (existing) {
		await ctx.db.patch('userTokenUsage', existing._id, totals);
	} else {
		await ctx.db.insert('userTokenUsage', {
			userId,
			granularity,
			bucketStart,
			...totalsKey(call),
			...totals
		});
	}
}

export async function recordModelCallUsage(
	ctx: MutationCtx,
	thread: Doc<'threadRecords'>,
	args: {
		run: Pick<Doc<'runs'>, '_id' | 'status' | 'usageTotals'>;
		eventId: string;
		call: ModelCallUsage;
	}
): Promise<void> {
	assertValidCounts(args.call);

	const existing = await ctx.db
		.query('modelCallUsage')
		.withIndex('by_runId_eventId', (query) =>
			query.eq('runId', args.run._id).eq('eventId', args.eventId)
		)
		.unique();

	if (existing) return;

	await ctx.db.insert('modelCallUsage', {
		userId: thread.userId,
		runId: args.run._id,
		eventId: args.eventId,
		...args.call
	});

	const now = Date.now();
	await addToThreadTotals(ctx, thread, args.call);
	await addToUserBucket(ctx, thread.userId, 'hour', now, args.call);
	await addToUserBucket(ctx, thread.userId, 'day', now, args.call);

	if (args.run.usageTotals !== undefined) {
		const nextTotals = sumModelCalls([args.call], args.run.usageTotals);
		await ctx.db.patch('runs', args.run._id, { usageTotals: nextTotals });
		args.run.usageTotals = nextTotals;
	} else if (isRunFinalStatus(args.run.status)) {
		const state = await getRunExecutionState(ctx.db, args.run._id);

		if (state?.usageRollup && isAtOrBeforeUtf8(args.eventId, state.usageRollup.cursor)) {
			await ctx.db.patch('runExecutionStates', state._id, {
				usageRollup: {
					cursor: state.usageRollup.cursor,
					totals: sumModelCalls([args.call], state.usageRollup.totals)
				}
			});
		}
	}
}
