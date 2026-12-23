import { describe, expect, it } from 'vitest';
import { isNonRetryableError } from '@convex-dev/workpool';
import { ExaError } from 'exa-js';
import { internal } from '@convex/_generated/api';
import { FREE_PLAN_SEARCH } from '@convex/lib/agentErrors';
import { classifyExaSearchFailure, parseSearchQuery } from '@convex/webTools';
import { initConvexTest, seedStartedWebJob } from './test.setup';

it('refuses hosted web search on the free plan', async () => {
	const t = initConvexTest();

	const { runId, claimId, jobId } = await seedStartedWebJob(t, {
		executionSecret: 'free-search-secret',
		kind: 'web_search',
		payload: { query: 'sprocket' },
		tier: 'free'
	});

	await expect(
		t.action(internal.webTools.executeWebSearch, { runId, claimId, jobId })
	).rejects.toThrow(FREE_PLAN_SEARCH);
});

describe('Exa search failures', () => {
	it.each([400, 401, 402, 403])('does not retry HTTP %i', (status) => {
		const error = classifyExaSearchFailure(new ExaError('provider rejected the request', status));

		expect(isNonRetryableError(error)).toBe(true);
		expect(error.message).toContain(`Exa search failed (${status}): provider rejected the request`);
	});

	it.each([408, 425, 429, 500, 503, 504])('retries transient HTTP %i', (status) => {
		const failure = new ExaError('transient', status);
		const error = classifyExaSearchFailure(failure);

		expect(error).toBe(failure);
		expect(isNonRetryableError(error)).toBe(false);
	});

	it('preserves transport failures for retry', () => {
		const failure = new Error('fetch failed');
		expect(classifyExaSearchFailure(failure)).toBe(failure);
	});
});

it('turns site: operators into Exa domain filters', () => {
	expect(
		parseSearchQuery(
			'STM32G0 OR STM32G4 (site:https://st.com/docs OR site:mouser.com) -site:reddit.com'
		)
	).toEqual({
		query: 'STM32G0 OR STM32G4',
		includeDomains: ['st.com/docs', 'mouser.com'],
		excludeDomains: ['reddit.com']
	});
});
