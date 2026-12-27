use serde_json::json;

use super::*;

#[test]
fn downloaded_bodies_merge_into_their_parts() {
    let hydrated = |part: JsonValue, body: JsonValue| {
        let mut part = serde_json::from_value::<StoredPart>(part).unwrap().part;
        merge(&mut part, serde_json::from_value(body).unwrap()).unwrap();
        part
    };
    let items = json!([{ "type": "text", "text": "answer" }]);
    let completion = hydrated(
        json!({ "number": 1.0, "sourceKey": "c", "kind": "completion", "runId": "r" }),
        json!({ "items": items }),
    );
    assert_eq!(json!(completion.content_items()), items);

    let output = json!({ "stdout": "output" });
    let tool = hydrated(
        json!({
            "number": 2.0, "sourceKey": "t", "kind": "tool", "runId": "r",
            "tool": { "toolInvocationId": "i", "callId": "c", "name": "exec_cmd", "status": "completed" }
        }),
        json!({ "output": output }),
    );
    assert_eq!(tool.tool.unwrap().output, Some(output));
}
