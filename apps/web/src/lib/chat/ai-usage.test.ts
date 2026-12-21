import { describe, expect, it } from 'vitest';
import type { ModelCatalog } from '@convex/lib/uiModelCatalog';
import {
	apiCost,
	apiCostByType,
	breakdownOf,
	newTokens,
	rangeQuery,
	usageRanges
} from '$lib/chat/ai-usage';

const catalog: ModelCatalog = {
	defaultModelId: 'sol',
	defaultReasoningEffort: 'medium',
	models: [
		{
			id: 'sol',
			label: 'Sol',
			provider: 'openai',
			supportsImages: true,
			contextWindowTokens: 272_000,
			autoHandoffTokenLimit: 252_000,
			reasoningEfforts: ['medium'],
			defaultReasoningEffort: 'medium',
			serviceTiers: ['standard', 'fast'],
			byokServiceTiers: [],
			servedBy: ['spikonado'],
			directApiPricing: {
				input: 2,
				cacheRead: 0.1,
				cacheWrite: { '30m': 2.5, '12h': 5 },
				output: 10,
				fastMultiplier: 2,
				ultrafastMultiplier: 6,
				longContext: { inputMultiplier: 2, outputMultiplier: 1.5 }
			}
		}
	]
};

describe('apiCost', () => {
	it.each([
		['30m', 15.2],
		['12h', 15.7],
		['5m', null],
		[null, null]
	])(
		'prices %s cache writes at their own rate, with long-context and fast multipliers',
		(ttl, usd) => {
			const cost = apiCost(
				{
					provider: 'chatgpt',
					model: 'sol',
					serviceTier: 'fast',
					cacheWriteTtl: ttl,
					calls: 2,
					standard: {
						inputTokens: 1_000_000,
						cacheReadTokens: 500_000,
						cacheWriteTokens: 100_000,
						outputTokens: 100_000,
						reasoningTokens: 0
					},
					longContext: {
						inputTokens: 1_000_000,
						cacheReadTokens: 0,
						cacheWriteTokens: 0,
						outputTokens: 100_000,
						reasoningTokens: 0
					}
				},
				catalog
			);

			if (usd === null) expect(cost).toBeNull();
			else expect(cost).toBeCloseTo(usd);
		}
	);
	it('uses the catalog multiplier for an arbitrary service tier', () => {
		const tokens = {
			inputTokens: 1_000_000,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			outputTokens: 0,
			reasoningTokens: 0
		};

		const model = catalog.models[0];

		const tierCatalog = {
			...catalog,
			models: [
				{
					...model,
					directApiPricing: {
						...model.directApiPricing!,
						serviceTierMultipliers: { priority: 3, fast: 4 }
					}
				}
			]
		};

		const row = {
			provider: 'chatgpt' as const,
			model: 'sol',
			serviceTier: 'priority',
			cacheWriteTtl: '30m',
			calls: 1,
			standard: tokens,
			longContext: { ...tokens, inputTokens: 0 }
		};

		expect(apiCost(row, tierCatalog)).toBe(6);
		expect(apiCost({ ...row, serviceTier: 'standard' }, tierCatalog)).toBe(2);
		expect(
			apiCost(
				{ ...row, serviceTier: 'standard' },
				{
					...tierCatalog,
					models: [
						{
							...tierCatalog.models[0],
							directApiPricing: {
								...tierCatalog.models[0].directApiPricing,
								serviceTierMultipliers: { standard: 4 }
							}
						}
					]
				}
			)
		).toBe(2);
		expect(apiCost({ ...row, serviceTier: 'fast' }, tierCatalog)).toBe(8);
		expect(apiCost({ ...row, serviceTier: 'ultrafast' }, catalog)).toBe(12);
		expect(apiCost({ ...row, serviceTier: 'ultrafast' }, tierCatalog)).toBeNull();
		expect(apiCost({ ...row, serviceTier: 'unpriced' }, tierCatalog)).toBeNull();
	});
});

describe('apiCostByType', () => {
	it('prices each token type, with reasoning at the output rate', () => {
		const none = {
			inputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			outputTokens: 0,
			reasoningTokens: 0
		};

		const cost = apiCostByType(
			{
				provider: 'chatgpt',
				model: 'sol',
				serviceTier: 'standard',
				cacheWriteTtl: '30m',
				calls: 1,
				standard: {
					inputTokens: 1_000_000,
					cacheReadTokens: 500_000,
					cacheWriteTokens: 100_000,
					outputTokens: 100_000,
					reasoningTokens: 20_000
				},
				longContext: none
			},
			catalog
		);

		expect(cost?.uncachedInput).toBeCloseTo(0.8);
		expect(cost?.cacheRead).toBeCloseTo(0.05);
		expect(cost?.cacheWrite).toBeCloseTo(0.25);
		expect(cost?.output).toBeCloseTo(1);
		expect(cost?.reasoning).toBeCloseTo(0.2);
	});
});

describe('rangeQuery', () => {
	const now = Date.parse('2026-10-21T10:30:00.000Z');

	it.each([
		['24h', 'hour', '2026-10-20T11:00:00.000Z', '2026-10-21T11:00:00.000Z'],
		['12w', 'day', '2026-08-03T00:00:00.000Z', '2026-10-26T00:00:00.000Z'],
		['12m', 'day', '2025-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z']
	])('%s reads %s rows covering whole UTC buckets', (id, granularity, from, to) => {
		const range = usageRanges.find((candidate) => candidate.id === id)!;

		expect(rangeQuery(range, now)).toEqual({
			granularity,
			from: Date.parse(from),
			to: Date.parse(to)
		});
	});
});

describe('newTokens', () => {
	it('counts uncached input, cache writes and output, but not cache reads', () => {
		const counts = {
			inputTokens: 1_000,
			cacheReadTokens: 600,
			cacheWriteTokens: 300,
			outputTokens: 50,
			reasoningTokens: 10
		};

		const breakdown = breakdownOf([
			{
				provider: 'spikonado',
				model: 'sol',
				serviceTier: 'standard',
				cacheWriteTtl: '30m',
				calls: 1,
				standard: counts,
				longContext: counts
			}
		]);

		expect(newTokens(breakdown)).toBe(900);
	});
});
