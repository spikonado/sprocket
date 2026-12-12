import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import { query } from './_generated/server';
import { getUserId } from './lib/auth';
import {
	MAX_INBOX_REPOSITORIES,
	settlementStates,
	vInboxState,
	vSettlement
} from './lib/inboxState';
import { rootThreadsPage, searchRootThreads } from './lib/threadListing';
import { vThreadRecord } from './lib/docs';
import { withLegacyServiceTier } from './lib/serviceTier';

export const list = query({
	args: {
		section: v.optional(vInboxState),
		/** Released clients list by settlement, so their unsettled list includes working threads. */
		state: v.optional(vSettlement),
		repositoryKeys: v.array(v.string()),
		/** Title search. Returns every matching root thread as one page, in relevance order. */
		query: v.optional(v.string()),
		paginationOpts: paginationOptsValidator
	},
	returns: paginationResultValidator(vThreadRecord),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const repositoryKeys = [...new Set(args.repositoryKeys)];

		if (repositoryKeys.length === 0) {
			throw new Error('Choose at least one project.');
		}

		if (repositoryKeys.length > MAX_INBOX_REPOSITORIES) {
			throw new Error(`Choose at most ${MAX_INBOX_REPOSITORIES} projects.`);
		}

		const states = args.section ? [args.section] : args.state && settlementStates(args.state);

		if (!states) throw new Error('Choose an inbox section.');

		const search = args.query?.trim();

		if (search) {
			const page = await searchRootThreads(ctx, userId, search, repositoryKeys, states);

			return { page: page.map(withLegacyServiceTier), isDone: true, continueCursor: '' };
		}

		const page = await rootThreadsPage(ctx, userId, states, repositoryKeys, args.paginationOpts);

		return { ...page, page: page.page.map(withLegacyServiceTier) };
	}
});
