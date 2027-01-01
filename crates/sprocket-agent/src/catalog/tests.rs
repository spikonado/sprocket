use super::*;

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
