import { describe, expect, it } from 'vitest';
import { api } from '@convex/_generated/api';
import type { Doc } from '@convex/_generated/dataModel';
import { initConvexTest, seedOwnedThread } from '../test.setup';
import { getOrCreateTranscriptState } from './transcriptParts';

type ContextFields = Pick<
	Doc<'threadTranscriptStates'>,
	'contextSummary' | 'contextSummaryPartCount' | 'reasoningStrippedThroughPartNumber'
>;

async function seedContext(fields: ContextFields) {
	const t = initConvexTest();
	const { asUser, threadId } = await seedOwnedThread(t);
	await t.run(async (ctx) => {
		const state = await getOrCreateTranscriptState(ctx, threadId);
		await ctx.db.patch('threadTranscriptStates', state._id, fields);
	});

	return () => asUser.query(api.transcript.getState, { threadId });
}

describe('context handoff part-number cutoff', () => {
	it('loads the full transcript for an unsummarized thread', async () => {
		const t = initConvexTest();
		const { asUser, threadId } = await seedOwnedThread(t);

		expect(await asUser.query(api.transcript.getState, { threadId })).toMatchObject({
			historyFromNumber: 0
		});
	});

	it('loads the full transcript after a handoff covering an empty prefix', async () => {
		const getState = await seedContext({
			contextSummary: 'No prior work',
			contextSummaryPartCount: 0
		});

		expect(await getState()).toMatchObject({
			historyFromNumber: 0,
			contextSummary: 'No prior work'
		});
	});

	it('loads history after the summarized prefix', async () => {
		const getState = await seedContext({
			contextSummary: 'Covered prior work',
			contextSummaryPartCount: 3,
			reasoningStrippedThroughPartNumber: 2
		});

		expect(await getState()).toMatchObject({
			historyFromNumber: 3,
			contextSummary: 'Covered prior work',
			reasoningStrippedThroughPartNumber: 2
		});
	});

	it('rejects a summary missing its cutoff instead of replaying covered reasoning', async () => {
		const getState = await seedContext({ contextSummary: 'Covered prior work' });

		await expect(getState()).rejects.toThrow('Conversation context is missing its history cutoff.');
	});
});
