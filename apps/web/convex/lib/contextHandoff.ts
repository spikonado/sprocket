import type { Doc, Id } from '@convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '@convex/_generated/server';
import type { Infer } from 'convex/values';
import type { vProviderHandoff } from '@convex/lib/docs';
import { getOrCreateTranscriptState, getTranscriptState } from '@convex/lib/transcriptParts';

export async function stripRunReasoning(
	ctx: MutationCtx,
	run: Pick<Doc<'runs'>, '_id' | 'threadId'>
): Promise<void> {
	const state = await getOrCreateTranscriptState(ctx, run.threadId);
	const throughPartNumber = (await handoffPartCount(ctx, state, run._id)) - 1;
	const stripped = state.reasoningStrippedThroughPartNumber ?? -1;

	if (throughPartNumber <= stripped) return;

	await ctx.db.patch('threadTranscriptStates', state._id, {
		reasoningStrippedThroughPartNumber: throughPartNumber
	});
}

export function contextHandoffKey(runId: Id<'runs'>, claimId: string, attemptSeq: number): string {
	return `${runId}:${claimId}:${attemptSeq}`;
}

export async function handoffPartCount(
	ctx: QueryCtx,
	state: Doc<'threadTranscriptStates'>,
	runId: Id<'runs'>
): Promise<number> {
	const part = await ctx.db
		.query('threadTranscriptParts')
		.withIndex('by_threadId_and_runId_and_number', (query) =>
			query.eq('threadId', state.threadId).eq('runId', runId)
		)
		.order('desc')
		.first();

	return part ? part.number + 1 : state.totalParts;
}

export function transcriptHistoryFromNumber(state: Doc<'threadTranscriptStates'> | null): number {
	if (state?.contextSummary !== undefined && state.contextSummaryPartCount === undefined) {
		throw new Error('Conversation context is missing its history cutoff.');
	}

	return state?.contextSummaryPartCount ?? 0;
}

export async function getProviderHandoff(
	ctx: QueryCtx | MutationCtx,
	run: Doc<'runs'>
): Promise<Infer<typeof vProviderHandoff> | undefined> {
	const state = await getTranscriptState(ctx, run.threadId);

	const completions = ctx.db
		.query('threadTranscriptParts')
		.withIndex('by_threadId_kind_number', (query) =>
			query
				.eq('threadId', run.threadId)
				.eq('kind', 'completion')
				.gte('number', transcriptHistoryFromNumber(state))
		)
		.order('desc');

	for await (const part of completions) {
		if (part.runId === run._id || !(part.blob || part.completion?.items.length)) continue;
		const source = await ctx.db.get('runs', part.runId);

		if (!source) throw new Error('Conversation completion run not found.');

		const completionProvider = source.lastCompletionProvider ?? source.completionProvider;

		if (completionProvider === run.completionProvider && source.selectedModel === run.selectedModel)
			return undefined;

		return {
			completionProvider,
			selectedModel: source.selectedModel,
			reasoningEffort: source.reasoningEffort,
			serviceTier: 'standard',
			fastMode: false
		};
	}

	return undefined;
}
