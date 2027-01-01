use serde_json::json;

use super::*;

#[test]
fn redacts_completion_items_and_their_provider_copies() {
    let text = "use sk-proj-Q3v9xYb2LmN8pR4tW6zA1cD5";
    let redacted = "use [redacted:openai-key]";
    for (kind, content, native, redacted_metadata) in [
        (
            "reasoning",
            "text",
            json!({ "type": "thinking", "signature": "sig" }),
            json!({ "reasoningIssuer": "redacted" }),
        ),
        (
            "text",
            "text",
            json!({ "text": text, "thoughtSignature": "c2ln" }),
            json!({ "rigNative": { "thoughtSignature": "c2ln" } }),
        ),
        (
            "tool-call",
            "input",
            json!({ "type": "function_call", "id": "fc_1", "arguments": text }),
            json!({ "rigNative": { "type": "function_call", "id": "fc_1" } }),
        ),
        (
            "tool-call",
            "input",
            json!({ "functionCall": { "name": "exec_cmd", "args": { "cmd": text } } }),
            json!({ "rigNative": { "functionCall": { "name": "exec_cmd" } } }),
        ),
    ] {
        let mut item = json!({
            "type": kind,
            content: text,
            "providerMetadata": { "rigNative": native },
        });
        redact_completion_item(&mut item);
        assert_eq!(item[content], redacted);
        assert_eq!(item["providerMetadata"], redacted_metadata);
    }
}
