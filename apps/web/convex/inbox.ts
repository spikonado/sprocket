import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import { query } from './_generated/server';
import { getUserId } from './lib/auth';
import {
	INBOX_STATES,
	MAX_INBOX_REPOSITORIES,
	settlementStates,
	storedInbox,
	vInboxState,
	vSettlement
} from './lib/inboxState';
import { rootThreadsPage, searchRootThreads } from './lib/threadListing';
import { vThreadRecord } from './lib/docs';
import { withLegacyServiceTier } from './lib/serviceTier';

const OVERVIEW_SIZE = 10;

const inboxArgs = {
	repositoryKeys: v.array(v.string()),
	query: v.optional(v.string())
};

function inboxRepositories(keys: string[]) {
	const repositoryKeys = [...new Set(keys)];

	if (repositoryKeys.length === 0) throw new Error('Choose at least one project.');

	if (repositoryKeys.length > MAX_INBOX_REPOSITORIES) {
		throw new Error(`Choose at most ${MAX_INBOX_REPOSITORIES} projects.`);
	}

	return repositoryKeys;
}

export const overview = query({
	args: inboxArgs,
	returns: v.array(
		v.object({
			state: vInboxState,
			rows: v.array(vThreadRecord),
			canLoadMore: v.boolean()
		})
	),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const repositoryKeys = inboxRepositories(args.repositoryKeys);
		const search = args.query?.trim();

		const matches = search
			? await searchRootThreads(ctx, userId, search, repositoryKeys, INBOX_STATES)
			: null;

		return await Promise.all(
			INBOX_STATES.map(async (state) => {
				const rows = matches
					? matches.filter((root) => storedInbox(root).state === state)
					: (
							await rootThreadsPage(ctx, userId, [state], repositoryKeys, {
								numItems: OVERVIEW_SIZE + 1,
								cursor: null
							})
						).page;

				return {
					state,
					rows: rows.slice(0, OVERVIEW_SIZE).map(withLegacyServiceTier),
					canLoadMore: rows.length > OVERVIEW_SIZE
				};
			})
		);
	}
});

export const list = query({
	args: {
		...inboxArgs,
		section: v.optional(vInboxState),
		/** Released clients list by settlement, so their unsettled list includes working threads. */
		state: v.optional(vSettlement),
		paginationOpts: paginationOptsValidator
	},
	returns: paginationResultValidator(vThreadRecord),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const repositoryKeys = inboxRepositories(args.repositoryKeys);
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
