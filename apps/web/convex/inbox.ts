import {
	paginationOptsValidator,
	paginationResultValidator,
	type PaginationOptions
} from 'convex/server';
import { v } from 'convex/values';
import type { Doc } from './_generated/dataModel';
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
import { rootThreadsPage, rootThreadsPreview, searchRootThreads } from './lib/threadListing';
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

function searchPage(matches: Doc<'threadRecords'>[], opts?: PaginationOptions) {
	// Existing clients expect all search results in a single page.
	if (!opts) return { page: matches, isDone: true, continueCursor: '' };

	// Search ranks are interleaved across projects. Anchor the page to the root, not its rank.
	const boundary = (cursor: string) => {
		const index = matches.findIndex((thread) => thread._id === cursor);

		return index === -1 ? matches.length : index + 1;
	};

	const start = opts.cursor ? boundary(opts.cursor) : 0;
	const end = opts.endCursor ? boundary(opts.endCursor) : start + opts.numItems;
	const page = matches.slice(start, end);

	return { page, isDone: end >= matches.length, continueCursor: page.at(-1)?._id ?? '' };
}

export const overview = query({
	args: inboxArgs,
	returns: v.array(
		v.object({
			state: vInboxState,
			rows: v.array(vThreadRecord),
			canLoadMore: v.boolean(),
			continueCursor: v.union(v.string(), v.null())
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
				const result = matches
					? searchPage(
							matches.filter((root) => storedInbox(root).state === state),
							{ numItems: OVERVIEW_SIZE, cursor: null }
						)
					: await rootThreadsPreview(ctx, userId, state, repositoryKeys, OVERVIEW_SIZE);

				return {
					state,
					rows: result.page.map(withLegacyServiceTier),
					canLoadMore: !result.isDone,
					continueCursor: result.isDone ? null : result.continueCursor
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
		/** Seed the first page of a separate paginated subscription from overview. */
		after: v.optional(v.string()),
		paginationOpts: paginationOptsValidator
	},
	returns: paginationResultValidator(vThreadRecord),
	handler: async (ctx, args) => {
		const userId = await getUserId(ctx);
		const repositoryKeys = inboxRepositories(args.repositoryKeys);
		const states = args.section ? [args.section] : args.state && settlementStates(args.state);

		if (!states) throw new Error('Choose an inbox section.');

		const search = args.query?.trim();

		const opts = {
			...args.paginationOpts,
			cursor: args.paginationOpts.cursor ?? args.after ?? null
		};

		const result = search
			? searchPage(
					await searchRootThreads(ctx, userId, search, repositoryKeys, states),
					args.after === undefined ? undefined : opts
				)
			: await rootThreadsPage(ctx, userId, states, repositoryKeys, opts);

		return { ...result, page: result.page.map(withLegacyServiceTier) };
	}
});
