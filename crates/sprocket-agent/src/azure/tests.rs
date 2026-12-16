use rig::completion::CompletionRequest;
use rig::providers::openai::responses_api::wire::Responses;
use rig::wire::{Body, Encoded, Mode, Wire};
use serde_json::Value;

use super::*;
use crate::types::AzureDeployment;

fn credential() -> AzureCredential {
    AzureCredential {
        api_key: "azure-key".to_string(),
        resource: "contoso".to_string(),
        deployments: vec![AzureDeployment {
            model: "gpt-6.1-sol".to_string(),
            deployment: "prod-gpt".to_string(),
        }],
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
    let credential = credential();
    let deployment = deployment_name(&credential, "gpt-6.1-sol", "gpt-6.1-sol");
    let (uri, headers, body) = sent(
        Responses::new(responses_config(&credential), deployment)
            .encode(CompletionRequest::new("next"), Mode::Streaming)
            .unwrap(),
    );
    assert_eq!(uri, "https://contoso.openai.azure.com/openai/v1/responses");
    assert_eq!(headers["api-key"], "azure-key");
    assert!(!headers.contains_key("authorization"));
    assert_eq!(body["model"], "prod-gpt");
}

#[test]
fn claude_models_default_to_their_model_named_deployment_on_foundry() {
    let credential = credential();
    let deployment = deployment_name(&credential, "claude-opus-5-5", "claude-opus-5-5");
    let (uri, headers, body) = sent(
        messages_config(&credential)
            .completion(deployment)
            .encode(CompletionRequest::new("next"), Mode::Streaming)
            .unwrap(),
    );
    assert_eq!(
        uri,
        "https://contoso.services.ai.azure.com/anthropic/v1/messages"
    );
    assert_eq!(headers["x-api-key"], "azure-key");
    assert_eq!(body["model"], "claude-opus-5-5");
}
