use super::*;
use crate::TranscriptStore;

fn parse_remote_parts(value: serde_json::Value) -> anyhow::Result<Vec<TranscriptPart>> {
    let parsed: RemotePartsResult = serde_json::from_value(value)?;
    Ok(parsed.parts.into_iter().map(|stored| stored.part).collect())
}

#[test]
fn parses_canonical_parts_without_legacy_metadata() {
    let parts = parse_remote_page(serde_json::json!({
        "threadId": "thread",
        "parts": [
            {"number":0.0, "sourceKey":"completion:run:0", "kind":"completion", "runId":"run",
                "completion":{"items":[{"type":"tool-call", "callId":"call", "name":"read_file", "input":{}, "toolInvocationId":"invocation"}]}},
            {"number":1.0, "sourceKey":"tool:invocation:completed", "kind":"tool", "runId":"run",
                "tool":{"toolInvocationId":"invocation", "status":"completed", "output":{"text":"file"}}}
        ]
    }), "thread").unwrap().into_iter().map(|stored| stored.part).collect::<Vec<_>>();
    assert_eq!(
        parts[0].content_items()[0]["toolInvocationId"],
        "invocation"
    );
    let tool = serde_json::to_value(parts[1].tool.as_ref().unwrap()).unwrap();
    assert_eq!(
        tool,
        serde_json::json!({"toolInvocationId":"invocation", "status":"completed", "output":{"text":"file"}})
    );
}

#[test]
fn parses_legacy_work_and_normalizes_call_invocations() {
    let parts = parse_remote_parts(serde_json::json!({
        "parts": [{
            "number": 2,
            "sourceKey": "completion:run:stream",
            "kind": "completion",
            "runId": "run",
            "work": {
                "ranges": [{ "start": 0, "end": 2, "sectionKey": "section" }],
                "toolInvocations": [{ "item": 1, "toolInvocationId": "invocation" }]
            },
            "completion": {
                "streamId": "stream",
                "items": [
                    { "type": "reasoning", "text": "thinking" },
                    { "type": "tool-call", "callId": "call", "name": "read_file" }
                ]
            }
        }]
    }))
    .unwrap();
    assert_eq!(parts[0].content_items().len(), 2);
    assert_eq!(
        parts[0].content_items()[1]["toolInvocationId"],
        "invocation"
    );
}

#[test]
fn attachments_keep_file_ids_and_treat_storage_only_ones_as_deleted() {
    for (ids, file_id) in [
        (
            serde_json::json!({"fileId": "file", "storageId": "file"}),
            Some("file"),
        ),
        (serde_json::json!({"storageId": "storage"}), None),
    ] {
        let mut attachment =
            serde_json::json!({"name": "file.txt", "mediaType": "text/plain", "size": 4});
        attachment
            .as_object_mut()
            .unwrap()
            .extend(ids.as_object().unwrap().clone());
        let parts = parse_remote_parts(serde_json::json!({"parts": [{
            "number": 0.0, "sourceKey": "prompt:0", "kind": "prompt", "runId": "run",
            "prompt": {"text": "hi", "imageUploads": [attachment.clone()]}
        }]}))
        .unwrap();
        let meta = &parts[0].prompt.as_ref().unwrap().image_uploads[0];
        assert_eq!(meta.file_id.as_deref(), file_id);
        assert_eq!(
            serde_json::from_value::<TranscriptAttachmentMeta>(attachment).unwrap(),
            *meta
        );
    }
}

#[test]
fn remote_parts_read_convex_creation_time() {
    let parts = parse_remote_parts(serde_json::json!({
        "parts": [{
            "number": 2.0,
            "sourceKey": "tool:inv:started",
            "kind": "tool",
            "runId": "run",
            "_creationTime": 1_700_000_000_000.125,
            "tool": {
                "callId": "c1",
                "name": "exec_command",
                "status": "started"
            }
        }]
    }))
    .unwrap();
    assert_eq!(parts[0].created_at, Some(1_700_000_000_000));
    assert_eq!(parts[0].tool.as_ref().unwrap().call_id, "c1");
    assert_eq!(parts[0].tool.as_ref().unwrap().input, None);
}

#[tokio::test]
async fn remote_command_inputs_survive_local_storage() {
    let inputs = [
        serde_json::json!({"sessionId":"session"}),
        serde_json::json!({"sessionId":"session","action":"write"}),
    ];
    let parts = parse_remote_parts(serde_json::json!({
        "parts": [
            {
                "number": 0.0,
                "sourceKey": "tool:poll:started",
                "kind": "tool",
                "runId": "run",
                "tool": {
                    "callId": "poll",
                    "name": "poll_cmd",
                    "input": inputs[0],
                    "status": "started"
                }
            },
            {
                "number": 1.0,
                "sourceKey": "tool:control:failed",
                "kind": "tool",
                "runId": "run",
                "tool": {
                    "callId": "control",
                    "name": "control_cmd",
                    "input": inputs[1],
                    "output": {"error":"session unavailable"},
                    "status": "failed"
                }
            }
        ]
    }))
    .unwrap();
    for (part, input) in parts.iter().zip(&inputs) {
        assert_eq!(part.tool.as_ref().unwrap().input.as_ref(), Some(input));
    }

    let dir = tempfile::tempdir().unwrap();
    let store = TranscriptStore::new(dir.path().to_owned());
    store.append_parts("user", "thread", &parts).await.unwrap();
    let stored = store.read_parts("user", "thread", &[0, 1]).await.unwrap();
    assert_eq!(stored, parts);
}

#[test]
fn remote_parts_keep_working_without_creation_time() {
    let parts = parse_remote_parts(serde_json::json!({
        "parts": [{
            "number": 0.0,
            "sourceKey": "prompt:0",
            "kind": "prompt",
            "runId": "run",
            "prompt": { "text": "hi", "imageUploads": [] }
        }]
    }))
    .unwrap();
    assert_eq!(parts[0].created_at, None);
    assert_eq!(parts[0].prompt.as_ref().unwrap().text, "hi");
}
