use super::*;
use rig::completion::{Effort, GenerationOptions};
use rig::wire::Body;
use serde_json::Value;

fn encode(wire: &GeminiContent, effort: Effort) -> (String, Value) {
    let mut request = CompletionRequest::new("next");
    request.options = GenerationOptions::default().reasoning(effort);
    let encoded = wire.encode(request, Mode::Streaming).unwrap();
    let uri = encoded.request.uri().to_string();
    let Body::Bytes(bytes) = encoded.request.into_body() else {
        panic!("GenerateContent uses JSON");
    };
    (uri, serde_json::from_slice(&bytes).unwrap())
}

#[test]
fn requests_carry_instructions_and_ask_for_thought_summaries() {
    let wire = gemini_content(
        GeminiConfig::new("key"),
        "gemini-3.8-flash",
        "Be brief.",
        None,
    );
    let (uri, body) = encode(&wire, Effort::High);
    assert!(uri.contains("/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse"));
    assert_eq!(body["systemInstruction"]["parts"][0]["text"], "Be brief.");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"],
        serde_json::json!({"thinkingLevel": "high", "includeThoughts": true})
    );
}

#[test]
fn gemini_4_takes_extra_high_thinking() {
    let wire = gemini_content(GeminiConfig::new("key"), "gemini-4-neon", "", None);
    let (_, body) = encode(&wire, Effort::XHigh);
    assert_eq!(
        body["generationConfig"]["thinkingConfig"],
        serde_json::json!({"thinkingLevel": "xhigh", "includeThoughts": true})
    );
}

#[test]
fn vertex_requests_go_to_the_project_without_an_api_key() {
    let models_url =
        "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models";
    let wire = gemini_content(
        GeminiConfig::new(""),
        "gemini-3.8-flash",
        "Be brief.",
        Some(models_url.to_string()),
    );
    let (uri, _) = encode(&wire, Effort::High);
    assert_eq!(
        uri,
        format!("{models_url}/gemini-3.8-flash:streamGenerateContent?alt=sse")
    );
}

#[test]
fn neon_requests_go_to_the_branch_with_a_bearer_token() {
    let wire = neon_content(
        "https://br-test-api.ai.c-2.us-east-2.aws.neon.tech",
        "nt_live_test",
        "gemini-3-8-flash",
        "",
    )
    .unwrap();
    let encoded = wire
        .encode(CompletionRequest::new("next"), Mode::Streaming)
        .unwrap();
    assert_eq!(
        encoded.request.uri().to_string(),
        "https://br-test-api.ai.c-2.us-east-2.aws.neon.tech/gemini/v1beta/models/gemini-3-8-flash:streamGenerateContent?alt=sse"
    );
    let headers = encoded.request.headers();
    assert_eq!(headers["authorization"], "Bearer nt_live_test");
    assert!(!headers.contains_key("x-goog-api-key"));
}
