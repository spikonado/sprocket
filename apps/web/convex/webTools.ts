'use node';

import { v, type Infer } from 'convex/values';
import { Exa, ExaError } from 'exa-js';
import { env, internalAction } from '@convex/_generated/server';
import { internal } from '@convex/_generated/api';
import { vWebSearchResult, type ExecutorJobPayload } from '@convex/lib/validators';
import { FREE_PLAN_SEARCH, RUN_NO_LONGER_ACTIVE } from '@convex/lib/agentErrors';
import { NonRetryableError } from '@convex-dev/workpool';

const SEARCH_TIMEOUT_MS = 30_000;

/** Exa's default highlights budget is ~2.5k chars per result; 1k still carries the answer at half the old 2k text cap. */
const HIGHLIGHT_MAX_CHARS_PER_RESULT = 1_000;

const HIGHLIGHT_SEPARATOR = '\n\n…\n\n';

function isRetryableHttpStatus(status: number): boolean {
	return status === 408 || status === 425 || status === 429 || status >= 500;
}

export function classifyExaSearchFailure(error: Error): Error {
	if (error instanceof ExaError && !isRetryableHttpStatus(error.statusCode)) {
		const detail = error.message.trim();

		return new NonRetryableError(
			detail
				? `Exa search failed (${error.statusCode}): ${detail}`
				: `Exa search failed (${error.statusCode}).`,
			{ cause: error }
		);
	}

	return error;
}

const SITE_OPERATOR = /^\(?(-?)site:([^\s()]+)\)?$/i;

/** Agents write Google-style `site:` operators, which Exa ignores in the query; Exa wants domain filters. */
export function parseSearchQuery(raw: string) {
	const includeDomains: string[] = [];
	const excludeDomains: string[] = [];
	const tokens = raw.trim().split(/\s+/);
	const isSite = tokens.map((token) => SITE_OPERATOR.test(token));

	const kept = tokens.filter((token, index) => {
		const site = SITE_OPERATOR.exec(token);

		if (site) {
			const domain = site[2]!.replace(/^https?:\/\//i, '');
			(site[1] ? excludeDomains : includeDomains).push(domain);

			return false;
		}

		const joinsSites = /^(OR|\|)$/.test(token) && (isSite[index - 1] || isSite[index + 1]);

		return !joinsSites;
	});

	return { query: kept.join(' '), includeDomains, excludeDomains };
}

async function runSearch(rawQuery: string): Promise<Infer<typeof vWebSearchResult>> {
	const { query, includeDomains, excludeDomains } = parseSearchQuery(rawQuery);

	if (!query) {
		throw new NonRetryableError('Search query cannot be empty.');
	}

	const apiKey = env.EXA_API_KEY?.trim();

	if (!apiKey) throw new NonRetryableError('EXA_API_KEY is not configured.');

	let response;

	try {
		response = await new Exa(apiKey).search(
			query,
			{
				type: 'lite',
				contents: { highlights: { maxCharacters: HIGHLIGHT_MAX_CHARS_PER_RESULT } },
				...(includeDomains.length > 0 && { includeDomains }),
				...(excludeDomains.length > 0 && { excludeDomains })
			},
			{ timeout: SEARCH_TIMEOUT_MS }
		);
	} catch (error) {
		throw error instanceof Error
			? classifyExaSearchFailure(error)
			: new Error('Exa search failed with an invalid error.', { cause: error });
	}

	return {
		results: response.results.flatMap((result) => {
			if (!result.url) {
				return [];
			}

			const item: Infer<typeof vWebSearchResult>['results'][number] = {
				url: result.url
			};

			if (result.title) item.title = result.title;

			if (result.publishedDate) item.publishedDate = result.publishedDate;

			if (result.author) item.author = result.author;

			const text = result.highlights.join(HIGHLIGHT_SEPARATOR).trim();

			if (text) item.text = text;

			return [item];
		})
	};
}

const executeArgs = {
	jobId: v.id('executorJobs'),
	runId: v.id('runs'),
	claimId: v.string()
};

function webSearchQuery(payload: ExecutorJobPayload): string {
	return 'query' in payload && payload.query !== undefined ? payload.query : '';
}

export const executeWebSearch = internalAction({
	args: executeArgs,
	returns: vWebSearchResult,
	handler: async (ctx, args): Promise<Infer<typeof vWebSearchResult>> => {
		const job = await ctx.runMutation(internal.webSearchPool.getWebSearchJob, args);

		if (!job || job.kind !== 'web_search') {
			throw new NonRetryableError(RUN_NO_LONGER_ACTIVE);
		}

		if (!job.paidPlan) throw new NonRetryableError(FREE_PLAN_SEARCH);

		return await runSearch(webSearchQuery(job.payload));
	}
});
