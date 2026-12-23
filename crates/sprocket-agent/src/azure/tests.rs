use rig::catalog::Catalog;
use rig::completion::CompletionRequest;
use rig::providers::registry::ProviderId;
use rig::wire::{Body, Encoded, Mode, Wire};
use serde_json::Value;

use super::*;
use crate::types::AzureDeployment;

fn credential() -> AzureCredential {
    AzureCredential {
        api_key: "azure-key".to_string(),
        resource: "contoso".to_string(),
        deployments: vec![
            AzureDeployment {
                model: "gpt-6.1-sol".to_string(),
                deployment: "prod-gpt".to_string(),
            },
            AzureDeployment {
                model: "claude-opus-5-5".to_string(),
                deployment: "claude-haiku-4-5".to_string(),
            },
        ],
    }
}

fn sent(encoded: Encoded) -> (String, http::HeaderMap, Value) {
    let (parts, body) = encoded.request.into_parts();
    let Body::Bytes(bytes) = body else {
        panic!("Azure requests use JSON");
    };
    (
        parts.uri.to_string(),
        parts.headers,
        serde_json::from_slice(&bytes).unwrap(),
    )
}

#[test]
fn openai_models_go_to_the_mapped_deployment_on_the_v1_responses_api() {
    let (uri, headers, body) = sent(
        responses_wire(&credential(), "gpt-6.1-sol", "gpt-6.1-sol", "")
            .encode(CompletionRequest::new("next"), Mode::Streaming)
            .unwrap(),
    );
    assert_eq!(uri, "https://contoso.openai.azure.com/openai/v1/responses");
    assert_eq!(headers["api-key"], "azure-key");
    assert!(!headers.contains_key("authorization"));
    assert_eq!(body["model"], "prod-gpt");
}

#[test]
fn claude_deployments_on_foundry_keep_the_selected_models_capabilities() {
    let wire = messages_wire(&credential(), "claude-opus-5-5", "claude-opus-5-5");
    let opus = Catalog::builtin()
        .get(ProviderId::catalog("anthropic").unwrap(), "claude-opus-5-5")
        .unwrap();
    assert_eq!(
        wire.describe().spec().map(|spec| &spec.display_name),
        Some(&opus.spec.display_name)
    );
    let (uri, headers, body) = sent(
        wire.encode(CompletionRequest::new("next"), Mode::Streaming)
            .unwrap(),
    );
    assert_eq!(
        uri,
        "https://contoso.services.ai.azure.com/anthropic/v1/messages"
    );
    assert_eq!(headers["x-api-key"], "azure-key");
    assert_eq!(body["model"], "claude-haiku-4-5");
}
