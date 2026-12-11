use rig::completion::Usage;
use serde_json::json;

use super::{CLAUDE_INTERNAL_USAGE, UsageSource};
use crate::types::{CompletionProvider, DirectApiPricing, LongContextPricing, UsagePricing};

fn source(fast: bool, long_context_threshold_tokens: Option<u64>) -> UsageSource {
    UsageSource {
        provider: CompletionProvider::Spikonado,
        model: "gpt-6.1-sol".to_string(),
        service_tier: if fast { "fast" } else { "standard" }.into(),
        pricing: UsagePricing {
            cache_write_ttl: Some("30m".to_string()),
            direct_api: Some(DirectApiPricing {
                input: 2.0,
                cache_read: 0.1,
                cache_write: [("30m".to_string(), 2.5)].into(),
                output: 10.0,
                service_tier_multipliers: [("fast".into(), 2.0)].into(),
                long_context: long_context_threshold_tokens.map(|threshold_input_tokens| {
                    LongContextPricing {
                        threshold_input_tokens,
                        input_multiplier: 2.0,
                        output_multiplier: 1.5,
                    }
                }),
            }),
        },
    }
}

#[test]
fn reports_the_call_breakdown_in_the_convex_shape() {
    let usage = Usage::new()
        .input_tokens(300_000)
        .output_tokens(900)
        .cached_input_tokens(250_000)
        .cache_creation_input_tokens(10_000)
        .reasoning_tokens(400);

    let call = source(true, Some(272_000))
        .call_usage(usage, &json!(null))
        .unwrap();

    assert_eq!(
        serde_json::to_value(call).unwrap(),
        json!({
            "provider": "spikonado",
            "model": "gpt-6.1-sol",
            "serviceTier": "fast",
            "longContext": true,
            "cacheWriteTtl": "30m",
            "inputTokens": 300_000,
            "cacheReadTokens": 250_000,
            "cacheWriteTokens": 10_000,
            "outputTokens": 900,
            "reasoningTokens": 400,
        })
    );
}

#[test]
fn prices_the_call_like_the_web_usage_page() {
    let usage = Usage::new()
        .input_tokens(300_000)
        .output_tokens(900)
        .cached_input_tokens(250_000)
        .cache_creation_input_tokens(10_000)
        .reasoning_tokens(400);
    let source = source(true, Some(272_000));
    let call = source.call_usage(usage, &json!(null)).unwrap();

    let cost = source.cost_usd(&call).unwrap();
    assert!((cost - 0.547).abs() < 1e-9, "{cost}");

    let unpriced_ttl = UsageSource {
        pricing: UsagePricing {
            cache_write_ttl: Some("12h".to_string()),
            ..source.pricing.clone()
        },
        ..source
    };
    assert_eq!(
        unpriced_ttl.cost_usd(&unpriced_ttl.call_usage(usage, &json!(null)).unwrap()),
        None
    );
}

#[test]
fn stays_in_the_standard_band_without_a_long_context_price() {
    let usage = Usage::new().input_tokens(300_000).output_tokens(10);

    let call =
        serde_json::to_value(source(false, None).call_usage(usage, &json!(null)).unwrap()).unwrap();

    assert_eq!(call["longContext"], false);
    assert_eq!(call["serviceTier"], "standard");
}

#[test]
fn claude_retry_usage_does_not_move_a_call_into_the_long_context_band() {
    let mut source = source(false, Some(272_000));
    source.provider = CompletionProvider::Claude;
    let final_request = Usage::new().input_tokens(200_000).output_tokens(10);
    let internal = Usage::new().input_tokens(100_000).output_tokens(10);
    let call = source
        .call_usage(final_request, &json!({ CLAUDE_INTERNAL_USAGE: internal }))
        .unwrap();

    assert_eq!(call.input_tokens, 300_000);
    assert!(!call.long_context);
    assert_eq!(source.cost_usd(&call), Some(0.6002));
}

#[test]
fn skips_calls_without_token_counts() {
    assert_eq!(
        source(false, None).call_usage(Usage::new(), &json!(null)),
        None
    );
}

#[test]
fn served_tier_controls_accounting_and_anthropic_speed_is_recognized() {
    let usage = Usage::new().input_tokens(1_000_000);
    let mut source = source(true, None);
    let call = source
        .call_usage(usage, &json!({"service_tier": "default"}))
        .unwrap();
    assert_eq!(call.served_service_tier.as_deref(), Some("standard"));
    assert_eq!(source.cost_usd(&call), Some(2.0));
    source.provider = CompletionProvider::Anthropic;
    let call = source
        .call_usage(
            usage,
            &json!({"usage": {"speed": "fast", "service_tier": "standard"}}),
        )
        .unwrap();
    assert_eq!(call.served_service_tier.as_deref(), Some("fast"));
    assert_eq!(source.cost_usd(&call), Some(4.0));
    let call = source
        .call_usage(usage, &json!({"usage": {"speed": "future-tier"}}))
        .unwrap();
    assert_eq!(call.served_service_tier.as_deref(), Some("future-tier"));
    assert_eq!(source.cost_usd(&call), None);
}
