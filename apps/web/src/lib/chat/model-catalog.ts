import type { CatalogModel, ModelCatalog } from '@convex/lib/uiModelCatalog';
import {
	CATALOG_UNAVAILABLE_MESSAGE,
	GATEWAY_API_PREFIX,
	GATEWAY_PROTOCOL_VERSION
} from '@convex/lib/gatewayProtocol';
import { z } from 'zod';

export type { CatalogModel, ModelCatalog };

export type CatalogModelId = CatalogModel['id'];

export { CATALOG_UNAVAILABLE_MESSAGE };

export function findCatalogModel<T extends Pick<CatalogModel, 'id' | 'aliases'>>(
	models: readonly T[],
	modelId: string
): T | undefined {
	return (
		models.find((model) => model.id === modelId) ??
		models.find((model) => model.aliases?.includes(modelId))
	);
}

export function getCatalogModel(
	catalog: ModelCatalog | undefined,
	modelId: CatalogModelId
): CatalogModel | undefined {
	return catalog ? findCatalogModel(catalog.models, modelId) : undefined;
}

export function showsReasoningControl(model: CatalogModel): boolean {
	return model.reasoningEfforts.length !== 1 || model.reasoningEfforts[0] !== 'none';
}

export function modelServiceTiers(model: CatalogModel): string[] {
	return [...new Set([...model.serviceTiers, ...model.byokServiceTiers])];
}

export function serviceTierLabel(tier: string): string {
	return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export function resolveCatalogModel(
	catalog: ModelCatalog,
	modelId: CatalogModelId | undefined
): CatalogModelId {
	const match = modelId ? getCatalogModel(catalog, modelId) : undefined;

	return match ? match.id : catalog.defaultModelId;
}

export function reasoningEffortLabel(effort: string): string {
	switch (effort) {
		case 'none':
			return 'None';
		case 'low':
			return 'Low';
		case 'medium':
			return 'Medium';
		case 'high':
			return 'High';
		case 'xhigh':
			return 'Extra High';
		case 'max':
			return 'Max';
		default:
			return effort;
	}
}

const price = z.number().nonnegative();

const multiplier = z.number().positive();

const labelCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

const directApiPricingSchema = z.object({
	input: price,
	cacheRead: price,
	cacheWrite: z.record(z.string(), price),
	output: price,
	serviceTierMultipliers: z.record(z.string(), multiplier).optional(),
	fastMultiplier: multiplier.optional(),
	ultrafastMultiplier: multiplier.optional(),
	longContext: z.object({ inputMultiplier: multiplier, outputMultiplier: multiplier }).nullable()
});

const gatewayModelSchema = z.looseObject({
	id: z.string().min(1),
	aliases: z.array(z.string().min(1)).optional(),
	label: z.string().min(1),
	provider: z.string().min(1),
	supportsImages: z.boolean(),
	contextWindowTokens: z.int(),
	autoCompactTokenLimit: z.int(),
	reasoningEfforts: z.array(z.string()).min(1),
	defaultReasoningEffort: z.string().min(1),
	serviceTiers: z.array(z.string()),
	byokServiceTiers: z.array(z.string()).default([]),
	usageWeights: z.looseObject({}).nullable().optional(),
	usagePolicy: z.literal('unlimited').optional(),
	directApiPricing: directApiPricingSchema.nullable().catch(null)
});

const gatewayModelsResponseSchema = z.object({
	sprocket: z.object({
		protocolVersion: z.int(),
		defaultModelId: z.string().min(1),
		defaultReasoningEffort: z.string().min(1),
		defaultServiceTier: z.string().min(1),
		featuredModelIds: z.array(z.string().min(1)).optional(),
		models: z.array(gatewayModelSchema).min(1)
	})
});

function catalogFromGatewayPayload(
	payload: z.infer<typeof gatewayModelsResponseSchema>
): ModelCatalog {
	const sprocket = payload.sprocket;

	if (sprocket.protocolVersion !== GATEWAY_PROTOCOL_VERSION) {
		throw new Error(
			`${CATALOG_UNAVAILABLE_MESSAGE} Unsupported protocol version ${sprocket.protocolVersion}.`
		);
	}

	return {
		protocolVersion: sprocket.protocolVersion,
		defaultModelId: sprocket.defaultModelId,
		defaultReasoningEffort: sprocket.defaultReasoningEffort,
		featuredModelIds: sprocket.featuredModelIds,
		models: sprocket.models
			.map((model) => ({
				id: model.id,
				aliases: model.aliases,
				label: model.label,
				provider: model.provider,
				supportsImages: model.supportsImages,
				contextWindowTokens: model.contextWindowTokens,
				autoHandoffTokenLimit: model.autoCompactTokenLimit,
				reasoningEfforts: model.reasoningEfforts,
				defaultReasoningEffort: model.defaultReasoningEffort,
				serviceTiers: model.serviceTiers,
				byokServiceTiers: model.byokServiceTiers,
				byokOnly: model.usageWeights === null,
				usagePolicy: model.usagePolicy,
				directApiPricing: model.directApiPricing
			}))
			.sort((a, b) => labelCollator.compare(a.label, b.label))
	};
}

function waitForRetry(delay: number, signal?: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(done, delay);

		function done() {
			clearTimeout(timer);
			signal?.removeEventListener('abort', done);
			resolve();
		}

		signal?.addEventListener('abort', done);
	});
}

export async function fetchGatewayModelCatalog(
	gatewayOrigin: string,
	signal?: AbortSignal
): Promise<ModelCatalog> {
	const origin = gatewayOrigin.replace(/\/+$/, '');

	if (!origin) throw new Error(CATALOG_UNAVAILABLE_MESSAGE);

	const url = `${origin}${GATEWAY_API_PREFIX}/v1/models`;

	for (const delay of [0, 300, 1_000]) {
		if (delay && !signal?.aborted) await waitForRetry(delay, signal);

		signal?.throwIfAborted();

		const timeout = new AbortController();
		const timer = setTimeout(() => timeout.abort(), 5_000);
		let payload: unknown;

		try {
			const response = await fetch(url, {
				headers: { accept: 'application/json' },
				signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
			});

			if (!response.ok) {
				const { status } = response;
				timeout.abort();

				if (status === 408 || status === 429 || status >= 500) continue;

				break;
			}

			payload = await response.json();
		} catch (error) {
			signal?.throwIfAborted();

			if (timeout.signal.aborted || error instanceof TypeError) continue;

			throw error;
		} finally {
			clearTimeout(timer);
		}

		const parsed = gatewayModelsResponseSchema.safeParse(payload);

		if (!parsed.success) break;

		return catalogFromGatewayPayload(parsed.data);
	}

	throw new Error(CATALOG_UNAVAILABLE_MESSAGE);
}
