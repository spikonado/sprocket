use rig::completion::CompletionRequest;
use rig::wire::{Body, Encoded, Mode, Wire};
use serde_json::Value;

use super::*;

fn credential() -> NeonCredential {
    NeonCredential {
        api_key: "nt_live_test".to_string(),
        base_url: "https://br-test-api.ai.c-2.us-east-2.aws.neon.tech".to_string(),
    }
}

fn sent(encoded: Encoded) -> (String, http::HeaderMap, Value) {
    let (parts, body) = encoded.request.into_parts();
    let Body::Bytes(bytes) = body else {
        panic!("Neon requests use JSON");
    };
    (
        parts.uri.to_string(),
        parts.headers,
        serde_json::from_slice(&bytes).unwrap(),
    )
}

#[test]
fn gpt_goes_to_the_branch_responses_endpoint_with_a_bearer_token() {
    let (uri, headers, body) = sent(
        responses_wire(&credential(), "openai", "gpt-6.1-sol", "gpt-6-1-sol", "")
            .encode(CompletionRequest::new("next"), Mode::Streaming)
            .unwrap(),
    );
    assert_eq!(
        uri,
        "https://br-test-api.ai.c-2.us-east-2.aws.neon.tech/openai/v1/responses"
    );
    assert_eq!(headers["authorization"], "Bearer nt_live_test");
    assert_eq!(body["model"], "gpt-6-1-sol");
}

#[test]
fn claude_goes_to_the_branch_messages_endpoint_with_a_bearer_token() {
    let (uri, headers, body) = sent(
        messages_wire(&credential(), "claude-opus-5-5", "claude-opus-5-5")
            .encode(CompletionRequest::new("next"), Mode::Streaming)
            .unwrap(),
    );
    assert_eq!(
        uri,
        "https://br-test-api.ai.c-2.us-east-2.aws.neon.tech/anthropic/v1/messages"
    );
    assert_eq!(headers["authorization"], "Bearer nt_live_test");
    assert!(!headers.contains_key("x-api-key"));
    assert_eq!(body["model"], "claude-opus-5-5");
}
