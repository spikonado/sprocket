import { describe, expect, it, vi, afterEach } from 'vitest';
import { fetchGatewayModelCatalog } from './model-catalog';

const catalogPayload = {
	sprocket: {
		protocolVersion: 1,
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
				servedBy: ['spikonado', 'openrouter'],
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
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('recovers from network and gateway failures before surfacing a catalog error', async () => {
		vi.useFakeTimers();

		const request = vi
			.fn()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(Response.json(catalogPayload));

		vi.stubGlobal('fetch', request);
		const catalog = fetchGatewayModelCatalog();
		await vi.runAllTimersAsync();
		expect(request).toHaveBeenCalledWith('/api/model-catalog', expect.anything());
		await expect(catalog).resolves.toMatchObject({
			defaultModelId: 'model-small'
		});
	});

	it('bounds retries when the gateway stalls while sending the body', async () => {
		vi.useFakeTimers();

		const request = vi.fn((_url, { signal }) => ({
			ok: true,
			json: () =>
				new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
		}));

		vi.stubGlobal('fetch', request);

		const failure = expect(fetchGatewayModelCatalog()).rejects.toThrow('unavailable');

		await vi.runAllTimersAsync();
		await failure;
		expect(request).toHaveBeenCalledTimes(3);
	});

	it('cancels pending retries when the caller aborts', async () => {
		vi.useFakeTimers();
		const request = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
		vi.stubGlobal('fetch', request);
		const controller = new AbortController();
		const catalog = fetchGatewayModelCatalog(controller.signal);
		await vi.advanceTimersByTimeAsync(0);
		controller.abort();
		await expect(catalog).rejects.toBe(controller.signal.reason);
		expect(request).toHaveBeenCalledTimes(1);
	});
});
