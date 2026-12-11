use serde_json::json;

use super::*;

fn stored(part: serde_json::Value, body: &EncodedBody) -> StoredPart {
    let mut part = part;
    part["blob"] = json!({ "sha256": body.blob.sha256, "size": body.blob.size as f64 });
    serde_json::from_value(part).unwrap()
}

fn large_text() -> String {
    "x".repeat(INLINE_BODY_LIMIT)
}

#[test]
fn uploaded_bodies_merge_into_their_parts() {
    let items = json!([{ "type": "text", "text": large_text() }]);
    let completion_body = encode(Map::from_iter([("items".into(), items.clone())])).unwrap();
    let completion = stored(
        json!({ "number": 1.0, "sourceKey": "c", "kind": "completion", "runId": "r" }),
        &completion_body,
    );
    let completion = with_known_body(completion, Some(&completion_body))
        .unwrap()
        .unwrap();
    assert_eq!(json!(completion.content_items()), items);

    let output = json!({ "stdout": large_text() });
    let tool_body = encode(Map::from_iter([("output".into(), output.clone())])).unwrap();
    let tool = stored(
        json!({
            "number": 2.0, "sourceKey": "t", "kind": "tool", "runId": "r",
            "tool": { "toolInvocationId": "i", "callId": "c", "name": "exec_cmd", "status": "completed" }
        }),
        &tool_body,
    );
    let tool = with_known_body(tool, Some(&tool_body)).unwrap().unwrap();
    assert_eq!(tool.tool.unwrap().output, Some(output));
}
