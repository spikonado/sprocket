import type { UsagePolicy } from "@convex/lib/models";
import type { CompletionProvider } from "@convex/lib/validators";

/** The provider's own API list prices in USD per million tokens. */
export type DirectApiPricing = {
  input: number;
  cacheRead: number;
  /** Keyed by cache lifetime, matching each usage row's `cacheWriteTtl`. */
  cacheWrite: Readonly<Record<string, number>>;
  output: number;
  serviceTierMultipliers?: Readonly<Record<string, number>>;
  fastMultiplier?: number;
  ultrafastMultiplier?: number;
  longContext: { inputMultiplier: number; outputMultiplier: number } | null;
};

export type CatalogModel = {
  id: string;
  aliases?: readonly string[];
  label: string;
  provider: string;
  supportsImages: boolean;
  contextWindowTokens: number;
  autoHandoffTokenLimit: number;
  reasoningEfforts: readonly string[];
  defaultReasoningEffort: string;
  serviceTiers: string[];
  byokServiceTiers: string[];
  byokOnly?: boolean;
  usagePolicy?: UsagePolicy;
  directApiPricing?: DirectApiPricing | null;
  /** The providers that can run the model, as the agent routes it. */
  /** Added by the local server. The site's catalog proxy for the demo leaves it out. */
  servedBy?: readonly CompletionProvider[];
};

export type ModelCatalog = {
  defaultModelId: string;
  defaultReasoningEffort: string;
  featuredModelIds?: readonly string[];
  models: readonly CatalogModel[];
  protocolVersion?: number;
};
