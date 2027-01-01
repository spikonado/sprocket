use super::*;

const MAX_YIELD_MS: u64 = 1_770_000;

#[test]
fn exec_command_schema_does_not_expose_the_preview_limit() {
    let schema = exec_command_parameters(MAX_YIELD_MS);
    let properties = schema["properties"].as_object().unwrap();
    assert_eq!(properties.len(), 5);
    assert!(!properties.contains_key("maxOutputChars"));
    assert_eq!(schema["required"], json!(["title", "cmd"]));
    assert!(properties["timeoutMs"].get("default").is_none());
}

fn command_part(
    number: u32,
    name: &str,
    status: &str,
    input: serde_json::Value,
    output: serde_json::Value,
) -> TranscriptPart {
    serde_json::from_value(json!({
        "number": number,
        "sourceKey": format!("tool:{number}"),
        "kind": "tool",
        "runId": "run",
        "tool": {
            "callId": format!("call-{number}"),
            "name": name,
            "input": input,
            "output": output,
            "status": status,
        },
    }))
    .unwrap()
}

async fn read_from(cursors: &CommandCursors, session_id: &str, next: u64) -> u64 {
    let mut seen = None;
    cursors
        .read(session_id, |from| {
            seen = Some(from);
            async move { Ok(json!({ "nextOffset": next })) }
        })
        .await
        .unwrap();
    seen.unwrap()
}

#[tokio::test]
async fn cursors_resume_from_the_furthest_recorded_read_of_each_session() {
    let parts = [
        command_part(
            4,
            "poll_cmd",
            "completed",
            json!({"sessionId": "a"}),
            json!({"nextOffset": 5.0, "running": false}),
        ),
        command_part(
            1,
            "exec_cmd",
            "completed",
            json!({"cmd": "build"}),
            json!({"sessionId": "a", "nextOffset": 2}),
        ),
        command_part(
            2,
            "exec_cmd",
            "completed",
            json!({"cmd": "test"}),
            json!({"sessionId": "b", "nextOffset": 3}),
        ),
        command_part(
            5,
            "poll_cmd",
            "completed",
            json!({"sessionId": "b"}),
            json!({"running": false}),
        ),
        command_part(
            6,
            "poll_cmd",
            "failed",
            json!({"sessionId": "b"}),
            json!({"nextOffset": 9}),
        ),
        command_part(
            7,
            "poll_cmd",
            "completed",
            json!({"sessionIds": ["d", "c"]}),
            json!([
                {"sessionId": "d", "nextOffset": 7},
                {"sessionId": "c", "error": "unknown command session: c"}
            ]),
        ),
        command_part(
            8,
            "poll",
            "completed",
            json!({"commands": [{"sessionId": "e"}], "pullRequests": [{"repository": "github.com/o/r", "number": 1}]}),
            json!({
                "commands": [{"sessionId": "e", "nextOffset": 4}],
                "pullRequests": [{"repository": "github.com/o/r", "number": 1, "error": "offline"}]
            }),
        ),
    ];
    let cursors = CommandCursors::from_parts(&parts);
    assert_eq!(read_from(&cursors, "a", 6).await, 5);
    assert_eq!(read_from(&cursors, "b", 4).await, 3);
    assert_eq!(read_from(&cursors, "d", 8).await, 7);
    assert_eq!(read_from(&cursors, "e", 5).await, 4);
    assert_eq!(read_from(&cursors, "c", 1).await, 0);
    assert_eq!(read_from(&cursors, "new", 1).await, 0);
}

#[tokio::test]
async fn failed_reads_keep_the_cursor() {
    let cursors = CommandCursors::default();
    assert_eq!(read_from(&cursors, "a", 2).await, 0);
    cursors
        .read("a", |_| async {
            Err(tool_error(anyhow::anyhow!("offline")))
        })
        .await
        .unwrap_err();
    assert_eq!(read_from(&cursors, "a", 3).await, 2);
}
