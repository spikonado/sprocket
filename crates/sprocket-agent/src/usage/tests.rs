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
