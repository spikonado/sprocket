use super::*;
use crate::types::LongContextPricing;

fn catalog_payload() -> GatewayModelsResponse {
    serde_json::from_value(serde_json::json!({
        "sprocket": {
            "protocolVersion": 1,
            "defaultModelId": "vision-model",
            "defaultServiceTier": "standard",
            "models": [
                {
                    "id": "vision-model",
                    "aliases": ["legacy-vision"],
                    "label": "Vision Model",
                    "provider": "openai",
                    "reasoningEfforts": ["medium", "high"],
                    "defaultReasoningEffort": "high",
                    "serviceTiers": ["standard", "fast"],
                    "byokServiceTiers": ["standard", "fast"],
                    "supportsImages": true,
                    "contextWindowTokens": 100000,
                    "autoCompactTokenLimit": 80000,
                    "cacheWriteTtl": "30m",
                    "directApiPricing": {
                        "input": 2,
                        "cacheRead": 0.1,
                        "cacheWrite": { "30m": 2.5, "12h": 5 },
                        "output": 10,
                        "fastMultiplier": 2,
                        "longContext": {
                            "thresholdInputTokens": 272000,
                            "inputMultiplier": 2,
                            "outputMultiplier": 1.5
                        }
                    }
                },
                {
                    "id": "long-context-model",
                    "label": "Long Context Model",
                    "provider": "other",
                    "reasoningEfforts": ["none"],
                    "defaultReasoningEffort": "none",
                    "serviceTiers": ["standard"],
                    "supportsImages": false,
                    "contextWindowTokens": 1000000,
                    "autoCompactTokenLimit": 900000
                }
            ]
        }
    }))
    .expect("catalog payload")
}

#[test]
fn reports_selected_model_metadata_from_one_payload() {
    let vision =
        select_catalog_model(&catalog_payload().sprocket, "vision-model").expect("vision model");
    assert!(vision.supports_images);
    assert!(vision.service_tiers.contains(&"fast".to_string()));
    assert_eq!(vision.label, "Vision Model");
    assert_eq!(vision.route.vendor, "openai");
    assert_eq!(vision.context_budget.context_window_tokens, 100_000);
    assert_eq!(vision.context_budget.auto_handoff_token_limit, 80_000);
    assert_eq!(
        vision.usage_pricing,
        UsagePricing {
            cache_write_ttl: Some("30m".to_string()),
            direct_api: Some(DirectApiPricing {
                input: 2.0,
                cache_read: 0.1,
                cache_write: [("30m".to_string(), 2.5), ("12h".to_string(), 5.0)].into(),
                output: 10.0,
                service_tier_multipliers: [("fast".into(), 2.0)].into(),
                long_context: Some(LongContextPricing {
                    threshold_input_tokens: 272_000,
                    input_multiplier: 2.0,
                    output_multiplier: 1.5,
                }),
            }),
        }
    );

    let long_context = select_catalog_model(&catalog_payload().sprocket, "long-context-model")
        .expect("long-context model");
    assert!(!long_context.supports_images);
    assert!(!long_context.service_tiers.contains(&"fast".to_string()));
    assert_eq!(long_context.route.vendor, "other");
    assert_eq!(long_context.context_budget.context_window_tokens, 1_000_000);
    assert_eq!(long_context.usage_pricing, UsagePricing::default());

    let alias =
        select_catalog_model(&catalog_payload().sprocket, "legacy-vision").expect("alias model");
    assert_eq!(alias, vision);
}

#[test]
fn claude_runtime_resolves_aliases_without_models_dev_data() {
    let mut catalog = catalog_payload().sprocket;
    catalog.models[0].id = "claude-opus-5-5".into();
    catalog.models[0].route.vendor = "anthropic".into();
    let capabilities = select_catalog_model(&catalog, "legacy-vision").unwrap();
    assert_eq!(
        CompletionProvider::Claude.model_id(&capabilities.model_id, &capabilities.route),
        Some("claude-opus-5-5")
    );
}

#[test]
fn missing_catalog_model_is_an_error() {
    let error = select_catalog_model(&catalog_payload().sprocket, "no-such-model")
        .expect_err("unknown model")
        .to_string();
    assert!(error.contains("no-such-model"));
}

#[test]
fn removed_handoff_model_uses_an_available_model_on_the_previous_provider() {
    for provider in [
        CompletionProvider::Spikonado,
        CompletionProvider::Chatgpt,
        CompletionProvider::Openai,
    ] {
        let (handoff, capabilities) = select_handoff_model(
            &catalog_payload().sprocket,
            ProviderHandoff {
                completion_provider: provider,
                selected_model: "retired-model".to_string(),
                reasoning_effort: "max".to_string(),
                service_tier: "fast".into(),
            },
            provider,
            "openai",
        )
        .expect("available handoff fallback")
        .expect("unknown historical vendor requires a handoff");
        assert_eq!(handoff.completion_provider, provider);
        assert_eq!(handoff.selected_model, "vision-model");
        assert_eq!(handoff.reasoning_effort, "high");
        assert_eq!(capabilities.route.vendor, "openai");
    }
}

#[test]
fn removed_handoff_model_filters_the_default_for_the_previous_provider() {
    for provider in [
        CompletionProvider::Spikonado,
        CompletionProvider::Chatgpt,
        CompletionProvider::Openai,
    ] {
        let mut catalog = catalog_payload().sprocket;
        catalog.default_model_id = "long-context-model".to_string();
        let (handoff, capabilities) = select_handoff_model(
            &catalog,
            ProviderHandoff {
                completion_provider: provider,
                selected_model: "retired-model".to_string(),
                reasoning_effort: "high".to_string(),
                service_tier: "fast".into(),
            },
            provider,
            "other",
        )
        .expect("provider-compatible handoff fallback")
        .expect("unknown historical vendor requires a handoff");
        assert_eq!(handoff.completion_provider, provider);
        assert_eq!(handoff.selected_model, "vision-model");
        assert_eq!(handoff.reasoning_effort, "high");
        assert_eq!(handoff.service_tier, "fast");
        assert_eq!(capabilities.route.vendor, "openai");
    }
}

#[test]
fn listed_handoff_model_keeps_its_settings_except_unlisted_fast_mode() {
    let result = select_handoff_model(
        &catalog_payload().sprocket,
        ProviderHandoff {
            completion_provider: CompletionProvider::Spikonado,
            selected_model: "long-context-model".to_string(),
            reasoning_effort: "none".to_string(),
            service_tier: "fast".into(),
        },
        CompletionProvider::Spikonado,
        "openai",
    );
    assert!(result.is_err());
}

#[test]
fn same_vendor_keeps_history_only_on_the_same_provider() {
    for target_provider in [CompletionProvider::Spikonado, CompletionProvider::Openai] {
        let handoff = select_handoff_model(
            &catalog_payload().sprocket,
            ProviderHandoff {
                completion_provider: CompletionProvider::Spikonado,
                selected_model: "vision-model".to_string(),
                reasoning_effort: "medium".to_string(),
                service_tier: "fast".into(),
            },
            target_provider,
            "openai",
        )
        .expect("listed source model");
        assert_eq!(
            handoff.is_some(),
            target_provider != CompletionProvider::Spikonado
        );
    }
}

#[test]
fn subagent_model_choices_filter_by_enabled_providers_and_parent_model() {
    let catalog = catalog_payload().sprocket;
    let ids = |providers: &[CompletionProvider], restrict_to_model: Option<&str>| -> Vec<String> {
        subagent_model_choices(&catalog, providers, restrict_to_model)
            .into_iter()
            .map(|choice| choice.id)
            .collect()
    };

    assert_eq!(
        ids(&[CompletionProvider::Spikonado], None),
        ["vision-model", "long-context-model"]
    );
    assert_eq!(ids(&[CompletionProvider::Openai], None), ["vision-model"]);
    assert_eq!(
        ids(&[CompletionProvider::Spikonado], Some("legacy-vision")),
        ["vision-model"]
    );
    assert!(ids(&[CompletionProvider::Openai], Some("long-context-model")).is_empty());
}

#[tokio::test]
async fn saved_catalog_survives_failed_fetches() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    const CATALOG: &str =
        r#"{"sprocket":{"protocolVersion":1,"defaultModelId":"m","models":[],"uiOnly":true}}"#;
    let requests = Arc::new(AtomicUsize::new(0));
    let served = Arc::clone(&requests);
    let arrived = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let (on_arrival, held) = (Arc::clone(&arrived), Arc::clone(&release));
    // Only the third request succeeds. The first is held until another caller has saved.
    let router = axum::Router::new().route(
        "/api/v1/models",
        axum::routing::get(move || async move {
            match served.fetch_add(1, Ordering::SeqCst) {
                0 => {
                    on_arrival.notify_one();
                    held.notified().await;
                    (axum::http::StatusCode::SERVICE_UNAVAILABLE, "")
                }
                2 => (axum::http::StatusCode::OK, CATALOG),
                _ => (axum::http::StatusCode::SERVICE_UNAVAILABLE, ""),
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let gateway = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let gateway = ModelGateway::new(gateway);

    let (overtaken, saved) = tokio::join!(gateway.saved_catalog(), async {
        arrived.notified().await;
        let saved = gateway.saved_catalog().await.unwrap();
        release.notify_one();
        saved
    });
    assert_eq!(overtaken.unwrap(), saved);
    assert_eq!(saved["sprocket"]["uiOnly"], true);
    assert!(gateway.refresh_catalog().await.is_err());
    gateway.saved_catalog().await.unwrap();
    assert_eq!(
        requests.load(Ordering::SeqCst),
        2 + 2 * FETCH_ATTEMPTS as usize
    );
}
