import { describe, expect, it, vi, afterEach } from 'vitest';
import {
	fetchGatewayModelCatalog,
	getCatalogModel,
	modelServiceTiers,
	resolveCatalogModel
} from './model-catalog';

const catalogPayload = {
	sprocket: {
		protocolVersion: 1,
		catalogVersion: 'test',
		defaultModelId: 'model-small',
		defaultReasoningEffort: 'medium',
		defaultServiceTier: 'standard',
		models: [
			{
				id: 'model-small',
				label: 'Model Small',
				provider: 'provider-one',
				supportsImages: false,
				contextWindowTokens: 100_000,
				autoCompactTokenLimit: 80_000,
				reasoningEfforts: ['low', 'medium'],
				defaultReasoningEffort: 'medium',
				serviceTiers: ['standard', 'fast'],
				byokServiceTiers: ['ultrafast'],
				directApiPricing: {
					input: 2,
					cacheRead: 1,
					cacheWrite: {},
					output: 4,
					longContext: null,
					serviceTierMultipliers: { priority: 3 }
				}
			}
		]
	}
};

describe('gateway model catalog', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('maps gateway autoCompactTokenLimit onto autoHandoffTokenLimit', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(catalogPayload), { status: 200 }))
		);
		const catalog = await fetchGatewayModelCatalog('https://ai-gateway.spikonado.com');
		expect(catalog.models.map((model) => model.autoHandoffTokenLimit)).toEqual(
			catalogPayload.sprocket.models.map((model) => model.autoCompactTokenLimit)
		);
		expect(catalog.models[0]).not.toHaveProperty('autoCompactTokenLimit');
		expect(catalog.models[0].serviceTiers).toEqual(['standard', 'fast']);
		expect(catalog.models[0].byokServiceTiers).toEqual(['ultrafast']);
		expect(catalog.models[0].directApiPricing?.serviceTierMultipliers).toEqual({ priority: 3 });
	});

	it('falls back to the catalog default rather than the first model', async () => {
		const payload = structuredClone(catalogPayload);
		payload.sprocket.models.push({
			...payload.sprocket.models[0],
			id: 'model-large',
			label: 'Model XL'
		});
		payload.sprocket.defaultModelId = 'model-large';
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json(payload))
		);
		const catalog = await fetchGatewayModelCatalog('https://ai-gateway.spikonado.com');
		expect(resolveCatalogModel(catalog, 'unknown')).toBe('model-large');
		expect(resolveCatalogModel(catalog, 'model-small')).toBe('model-small');
	});

	it('preserves gateway and BYOK service tiers', async () => {
		const payload = structuredClone(catalogPayload);
		payload.sprocket.models[0].serviceTiers = ['standard'];
		payload.sprocket.models[0].byokServiceTiers = ['fast', 'ultrafast'];
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }))
		);

		const catalog = await fetchGatewayModelCatalog('https://ai-gateway.spikonado.com');
		expect(catalog.models[0].serviceTiers).toEqual(['standard']);
		expect(catalog.models[0].byokServiceTiers).toEqual(['fast', 'ultrafast']);
		expect(modelServiceTiers(catalog.models[0])).toEqual(['standard', 'fast', 'ultrafast']);
	});

	it('parses featuredModelIds, aliases, and BYOK-only status', async () => {
		const payload = {
			sprocket: {
				...catalogPayload.sprocket,
				featuredModelIds: ['claude-opus-5-5', 'gemini-4-neon'],
				models: [
					{
						...catalogPayload.sprocket.models[0],
						id: 'claude-opus-5-5',
						aliases: ['opus-5.5', 'claude-opus-5.5', 'anthropic/claude-opus-5-5'],
						label: 'Claude Opus 5.5',
						provider: 'anthropic',
						usageWeights: {
							input: 4_000,
							cacheRead: 200,
							cacheWrite: 8_000,
							output: 20_000,
							fastMultiplier: 2
						}
					},
					{
						...catalogPayload.sprocket.models[0],
						id: 'gemini-4-neon',
						aliases: ['google/gemini-4-neon'],
						label: 'Gemini 4 Neon',
						provider: 'google',
						serviceTiers: ['standard'],
						usageWeights: null
					}
				]
			}
		};

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json(payload))
		);

		const catalog = await fetchGatewayModelCatalog('https://ai-gateway.spikonado.com');
		expect(catalog.featuredModelIds).toEqual(['claude-opus-5-5', 'gemini-4-neon']);
		expect(resolveCatalogModel(catalog, 'opus-5.5')).toBe('claude-opus-5-5');
		expect(resolveCatalogModel(catalog, 'claude-opus-5.5')).toBe('claude-opus-5-5');
		expect(resolveCatalogModel(catalog, 'anthropic/claude-opus-5-5')).toBe('claude-opus-5-5');
		expect(getCatalogModel(catalog, 'opus-5.5')?.byokOnly).toBe(false);
		expect(getCatalogModel(catalog, 'google/gemini-4-neon')?.byokOnly).toBe(true);
	});
});
