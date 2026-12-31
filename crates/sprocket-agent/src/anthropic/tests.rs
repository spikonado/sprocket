use rig::completion::{Effort, GenerationOptions};
use rig::wire::Body;

use super::*;

#[test]
fn effort_only_models_get_no_thinking_display() {
    let wire = claude_messages(
        AnthropicConfig::new("key").completion("claude-opus-4-5"),
        "Be brief.",
        None,
        None,
    );
    let mut request = CompletionRequest::new("next");
    request.options = GenerationOptions::default().reasoning(Effort::High);
    let (encoded, _) = wire.encode(request, Mode::Streaming).unwrap();
    let Body::Bytes(bytes) = encoded.request.into_body() else {
        panic!("Messages uses JSON");
    };
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body.get("thinking"), None);
    assert_eq!(body["output_config"]["effort"], "high");
}
