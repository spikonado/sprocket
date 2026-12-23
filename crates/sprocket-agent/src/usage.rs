use rig::completion::{PromptError, Usage};
use rig::json_utils::Lenient;
use serde::{Deserialize, Serialize};

use crate::types::{CompletionProvider, LongContextPricing, UsagePricing};

/// Earlier requests count toward billing, but only the last one sizes the context.
pub(crate) const CLAUDE_INTERNAL_USAGE: &str = "sprocket_claude_internal_usage";
/// The usage of the request a failed Claude Code turn ended on.
pub(crate) const CLAUDE_FINAL_USAGE: &str = "sprocket_claude_final_usage";

pub(crate) fn anthropic_usage(raw: &serde_json::Value) -> Usage {
    let read = raw["cache_read_input_tokens"].as_u64_lenient();
    let written = raw["cache_creation_input_tokens"].as_u64_lenient();
    let input = raw["input_tokens"].as_u64_lenient().map(|uncached| {
        uncached
            .saturating_add(read.unwrap_or(0))
            .saturating_add(written.unwrap_or(0))
    });
    let output = raw["output_tokens"].as_u64_lenient();
    let mut usage = Usage::default();
    usage.input_tokens = input;
    usage.output_tokens = output;
    usage.total_tokens = input
        .zip(output)
        .map(|(input, output)| input.saturating_add(output));
    usage.cached_input_tokens = read;
    usage.cache_creation_input_tokens = written;
    usage.reasoning_tokens = raw["output_tokens_details"]["thinking_tokens"].as_u64_lenient();
    usage
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct UsageSource {
    pub(crate) provider: CompletionProvider,
    pub(crate) model: String,
    pub(crate) service_tier: String,
    pub(crate) pricing: UsagePricing,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelCallUsage {
    provider: CompletionProvider,
    model: String,
    service_tier: String,
    #[serde(skip)]
    pub(crate) served_service_tier: Option<String>,
    long_context: bool,
    cache_write_ttl: Option<String>,
    pub(crate) input_tokens: u64,
    pub(crate) cache_read_tokens: u64,
    pub(crate) cache_write_tokens: u64,
    pub(crate) output_tokens: u64,
    pub(crate) reasoning_tokens: u64,
}

impl UsageSource {
    pub(crate) fn failed_claude_call(&self, error: &PromptError) -> Option<ModelCallUsage> {
        if self.provider != CompletionProvider::Claude {
            return None;
        }
        let response = crate::stream_recovery::provider_response(error)?;
        let raw: serde_json::Value = serde_json::from_str(&response.body).ok()?;
        let final_request = raw
            .get(CLAUDE_FINAL_USAGE)
            .and_then(|usage| Usage::deserialize(usage).ok())
            .unwrap_or_default();
        self.call_usage(final_request, &raw)
    }

    pub(crate) fn call_usage(
        &self,
        usage: Usage,
        raw: &serde_json::Value,
    ) -> Option<ModelCallUsage> {
        let long_context = self
            .long_context_pricing(usage.input_tokens.unwrap_or(0))
            .is_some();
        let usage = if matches!(
            self.provider,
            CompletionProvider::Claude
                | CompletionProvider::Anthropic
                | CompletionProvider::Vertex
                | CompletionProvider::Azure
                | CompletionProvider::Neon
        )
            // Rig preserves the native delta's fields in its reassembled raw reply.
            && let Some(internal) = raw.get(CLAUDE_INTERNAL_USAGE)
            && let Ok(internal) = Usage::deserialize(internal)
        {
            usage + internal
        } else {
            usage
        };
        if usage.input_tokens.is_none() && usage.output_tokens.is_none() {
            return None;
        }
        let input_tokens = usage.input_tokens.unwrap_or(0);
        let output_tokens = usage.output_tokens.unwrap_or(0);
        // Convex rejects counts that break rig's subset contract, which would fail the run.
        let cache_read_tokens = usage.cached_input_tokens.unwrap_or(0).min(input_tokens);
        let cache_write_tokens = usage
            .cache_creation_input_tokens
            .unwrap_or(0)
            .min(input_tokens - cache_read_tokens);
        let served_service_tier = served_service_tier(self.provider, raw);
        Some(ModelCallUsage {
            provider: self.provider,
            model: self.model.clone(),
            service_tier: served_service_tier
                .clone()
                .unwrap_or_else(|| self.service_tier.clone()),
            served_service_tier,
            long_context,
            cache_write_ttl: self.pricing.cache_write_ttl.clone(),
            input_tokens,
            cache_read_tokens,
            cache_write_tokens,
            output_tokens,
            reasoning_tokens: usage.reasoning_tokens.unwrap_or(0).min(output_tokens),
        })
    }

    /// Matches the web's `apiCost`, so it is `None` when the catalog can't price the call.
    pub(crate) fn cost_usd(&self, call: &ModelCallUsage) -> Option<f64> {
        let pricing = self.pricing.direct_api.as_ref()?;
        let cache_write_price = match call
            .cache_write_ttl
            .as_ref()
            .and_then(|ttl| pricing.cache_write.get(ttl))
        {
            Some(price) => *price,
            None if call.cache_write_tokens > 0 => return None,
            None => 0.0,
        };
        let (input_multiplier, output_multiplier) = match &pricing.long_context {
            Some(long_context) if call.long_context => (
                long_context.input_multiplier,
                long_context.output_multiplier,
            ),
            _ => (1.0, 1.0),
        };
        let tier_multiplier = if call.service_tier == "standard" {
            1.0
        } else {
            *pricing.service_tier_multipliers.get(&call.service_tier)?
        };
        let uncached_input = call.input_tokens - call.cache_read_tokens - call.cache_write_tokens;
        let input = uncached_input as f64 * pricing.input
            + call.cache_read_tokens as f64 * pricing.cache_read
            + call.cache_write_tokens as f64 * cache_write_price;
        let output = call.output_tokens as f64 * pricing.output;
        Some(
            (input * input_multiplier + output * output_multiplier) * tier_multiplier / 1_000_000.0,
        )
    }

    fn long_context_pricing(&self, input_tokens: u64) -> Option<&LongContextPricing> {
        self.pricing
            .direct_api
            .as_ref()?
            .long_context
            .as_ref()
            .filter(|long_context| input_tokens > long_context.threshold_input_tokens)
    }
}

fn served_service_tier(provider: CompletionProvider, raw: &serde_json::Value) -> Option<String> {
    let value = if provider == CompletionProvider::Anthropic {
        raw.pointer("/usage/speed")
    } else {
        raw.get("service_tier")
    }?
    .as_str()?;
    match value {
        "default" | "standard" => Some("standard".into()),
        "priority" | "fast" => Some("fast".into()),
        "auto" | "" => None,
        tier => Some(tier.into()),
    }
}

#[cfg(test)]
mod tests;
