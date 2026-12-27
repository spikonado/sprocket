use serde_json::json;

use super::*;

#[test]
fn uploaded_bodies_merge_into_their_parts() {
    let large_text = "x".repeat(INLINE_BODY_LIMIT);
    let uploaded = |part: JsonValue, body: JsonValue| {
        let encoded = encode(body.as_object().unwrap().clone()).unwrap();
        let mut part = serde_json::from_value::<StoredPart>(part).unwrap().part;
        merge(&mut part, serde_json::from_slice(&encoded.bytes).unwrap()).unwrap();
        part
    };

    let items = json!([{ "type": "text", "text": large_text }]);
    let completion = uploaded(
        json!({ "number": 1.0, "sourceKey": "c", "kind": "completion", "runId": "r" }),
        json!({ "items": items }),
    );
    assert_eq!(json!(completion.content_items()), items);

    let output = json!({ "stdout": large_text });
    let tool = uploaded(
        json!({
            "number": 2.0, "sourceKey": "t", "kind": "tool", "runId": "r",
            "tool": { "toolInvocationId": "i", "callId": "c", "name": "exec_cmd", "status": "completed" }
        }),
        json!({ "output": output }),
    );
    assert_eq!(tool.tool.unwrap().output, Some(output));
}
