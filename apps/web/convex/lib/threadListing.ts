import type { Doc, Id } from '@convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '@convex/_generated/server';
import type { PaginationOptions } from 'convex/server';
import { mergedStream, SingletonStream, stream } from 'convex-helpers/server/stream';
import type { Infer } from 'convex/values';
import { storedInbox, type InboxState } from '@convex/lib/inboxState';
import { latestRunForThread } from '@convex/lib/runExecution';
import { findThreadRoot, hierarchyState } from '@convex/lib/threadHierarchy';
import type {
	RepositoryScope,
	vListThreadsResult,
	vSubagentSettings
} from '@convex/lib/validators';
import schema from '@convex/schema';
import { requestedServiceTier } from '@convex/lib/serviceTier';

type ReadCtx = QueryCtx | MutationCtx;

// Convex returns at most 1024 search results; titles past the first few hundred matches aren't useful.
const SEARCH_MATCH_LIMIT = 256;

export function threadSettings(
	source: Doc<'threadRecords'> | Doc<'runs'>
): Infer<typeof vSubagentSettings> {
	return {
		model: source.selectedModel,
		reasoning: source.reasoningEffort,
		serviceTier: requestedServiceTier(source),
		fast: requestedServiceTier(source) === 'fast',
		completionProvider: source.completionProvider
	};
}

function rootThreads(
	ctx: ReadCtx,
	userId: string,
	states: readonly InboxState[],
	repositoryKeys: RepositoryScope
) {
	const rows = stream(ctx.db, schema).query('threadRecords');
	// The Snoozed section lists the soonest wake first.
	const order = states.length === 1 && states[0] === 'snoozed' ? 'asc' : 'desc';

	const streams =
		repositoryKeys === 'all'
			? states.map((state) =>
					rows
						.withIndex('by_userId_parentThreadId_inbox', (range) =>
							range.eq('userId', userId).eq('parentThreadId', undefined).eq('inbox.state', state)
						)
						.order(order)
				)
			: states.flatMap((state) =>
					[...new Set(repositoryKeys)].map((repositoryKey) =>
						rows
							.withIndex('by_userId_parentThreadId_repositoryKey_inbox', (range) =>
								range
									.eq('userId', userId)
									.eq('parentThreadId', undefined)
									.eq('repositoryKey', repositoryKey)
									.eq('inbox.state', state)
							)
							.order(order)
					)
				);

	return mergedStream(streams, [
		'inbox.wakeAt',
		'inbox.settledAt',
		'lastMessageAt',
		'_creationTime'
	]);
}

export async function rootThreadsPage(
	ctx: ReadCtx,
	userId: string,
	states: readonly InboxState[],
	repositoryKeys: RepositoryScope,
	paginationOpts: PaginationOptions
) {
	return await rootThreads(ctx, userId, states, repositoryKeys).paginate(paginationOpts);
}

export async function rootThreadsPreview(
	ctx: ReadCtx,
	userId: string,
	state: InboxState,
	repositoryKeys: string[],
	limit: number
) {
	const roots = rootThreads(ctx, userId, [state], repositoryKeys);
	const page: Doc<'threadRecords'>[] = [];
	let boundary: SingletonStream<Doc<'threadRecords'>> | undefined;

	for await (const [root, key] of roots.iterWithKeys()) {
		if (!root) continue;

		if (boundary) {
			const { continueCursor } = await boundary.paginate({ numItems: 1, cursor: null });

			return { page, isDone: false, continueCursor };
		}

		page.push(root);

		// Look ahead one row, but let the stream library encode the last visible key.
		if (page.length === limit) {
			boundary = new SingletonStream(root, roots.getOrder(), roots.getIndexFields(), key, []);
		}
	}

	return { page, isDone: true, continueCursor: '' };
}

async function searchTitles(
	ctx: ReadCtx,
	userId: string,
	query: string,
	repositoryKeys: RepositoryScope
) {
	if (repositoryKeys === 'all') {
		return await ctx.db
			.query('threadRecords')
			.withSearchIndex('search_title', (search) =>
				search.search('title', query).eq('userId', userId)
			)
			.take(SEARCH_MATCH_LIMIT);
	}

	const searchProject = (repositoryKey: string, limit: number) =>
		ctx.db
			.query('threadRecords')
			.withSearchIndex('search_title', (search) =>
				search.search('title', query).eq('userId', userId).eq('repositoryKey', repositoryKey)
			)
			.take(limit);

	const found = new Map<string, Doc<'threadRecords'>[]>(
		[...new Set(repositoryKeys)].map((key) => [key, []])
	);

	// Projects that fill their share of the budget may have more matches, so they split what the others left.
	let hungry = [...found.keys()];

	while (hungry.length > 0) {
		const spare = SEARCH_MATCH_LIMIT - [...found.values()].reduce((sum, m) => sum + m.length, 0);

		if (spare <= 0) break;
		const limits = hungry.map((key) => found.get(key)!.length + Math.ceil(spare / hungry.length));
		const rounds = await Promise.all(hungry.map((key, i) => searchProject(key, limits[i])));

		hungry.forEach((key, i) => found.set(key, rounds[i]));
		hungry = hungry.filter((_, i) => rounds[i].length === limits[i]);
	}

	const perProject = [...found.values()];

	// Relevance scores aren't comparable across searches, so interleave each project's ranking.
	const longest = Math.max(...perProject.map((matches) => matches.length));

	const interleaved = Array.from({ length: longest }, (_, rank) =>
		perProject.flatMap((matches) => (rank < matches.length ? [matches[rank]] : []))
	).flat();

	return interleaved.slice(0, SEARCH_MATCH_LIMIT);
}

/** Root threads whose own or subagent titles match, in relevance order. */
export async function searchRootThreads(
	ctx: ReadCtx,
	userId: string,
	query: string,
	repositoryKeys: RepositoryScope,
	states: readonly InboxState[]
) {
	const roots = new Map<Id<'threadRecords'>, Doc<'threadRecords'>>();

	for (const match of await searchTitles(ctx, userId, query, repositoryKeys)) {
		const root = await findThreadRoot(ctx.db, match);

		if (root && !roots.has(root._id) && states.includes(storedInbox(root).state)) {
			roots.set(root._id, root);
		}
	}

	return [...roots.values()];
}

export async function searchChildThreads(
	ctx: ReadCtx,
	parent: Doc<'threadRecords'>,
	query: string
) {
	return await ctx.db
		.query('threadRecords')
		.withSearchIndex('search_title', (search) =>
			search.search('title', query).eq('userId', parent.userId).eq('parentThreadId', parent._id)
		)
		.take(SEARCH_MATCH_LIMIT);
}

export async function threadSummary(
	ctx: ReadCtx,
	thread: Doc<'threadRecords'>
): Promise<Infer<typeof vListThreadsResult>['threads'][number]> {
	const latest = await latestRunForThread(ctx.db, thread._id);
	const hierarchy = await hierarchyState(ctx.db, thread._id);

	return {
		threadId: thread._id,
		title: thread.title,
		status: latest?.status ?? thread.status,
		lastError: latest?.lastError,
		parentThreadId: thread.parentThreadId,
		repositoryKey: thread.repositoryKey,
		lastMessageAt: new Date(thread.lastMessageAt).toISOString(),
		settled: storedInbox(thread).state === 'settled',
		descendantCount: hierarchy?.descendantCount ?? 0,
		settings: threadSettings(thread),
		pullRequests: thread.pullRequests
	};
}
