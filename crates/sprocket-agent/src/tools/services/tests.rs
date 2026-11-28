use super::super::questions::QuestionAnswer;
use super::*;

#[tokio::test]
async fn mcp_images_reach_the_model_as_images_and_replay_without_base64_text() {
    let directory = tempfile::tempdir().unwrap();
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 2)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    let data = STANDARD.encode(bytes.into_inner());
    let output = json!({
        "content": [
            {"type": "text", "text": "Box render"},
            {"type": "image", "data": data, "mimeType": "image/png"}
        ],
        "structuredContent": {"volume": 1000},
        "isError": false
    });
    let persisted = persist_service_output(output, directory.path(), &WorkspaceCancellation::new())
        .await
        .unwrap();
    assert!(persisted["content"][1].get("data").is_none());
    let live = replay_service_output(&persisted, true).await.unwrap();
    let [
        ToolResultContent::Json { value },
        ToolResultContent::Image(_),
    ] = live.as_content()
    else {
        panic!("expected text and an image");
    };
    assert_eq!(value["content"][0]["text"], "Box render");
    assert_eq!(value["structuredContent"]["volume"], 1000);
    assert!(!value.to_string().contains(&data));
    let mut stored = persisted.clone();
    encode_stored_result(ServiceCallTool::NAME, &mut stored);
    let history = replay_stored_service_output(&stored, true).await.unwrap();
    let [
        crate::types::AgentHistoryToolResultItem::Text { text },
        crate::types::AgentHistoryToolResultItem::Image { .. },
    ] = history.as_slice()
    else {
        panic!("expected service metadata and an image in history");
    };
    assert_eq!(serde_json::from_str::<Value>(text).unwrap(), *value);
    assert_eq!(
        replay_service_output(&persisted, false)
            .await
            .unwrap()
            .as_content()
            .len(),
        1
    );

    directory.close().unwrap();
    let history = replay_stored_service_output(&stored, true).await.unwrap();
    let [
        crate::types::AgentHistoryToolResultItem::Text { text },
        crate::types::AgentHistoryToolResultItem::Text { text: unavailable },
    ] = history.as_slice()
    else {
        panic!("expected service output and an unavailable image notice");
    };
    assert_eq!(serde_json::from_str::<Value>(text).unwrap(), *value);
    assert!(unavailable.contains("not available in the local cache"));

    let mut legacy = json!({"content": [{"type": "image", "mimeType": "image/png", "data": data}]});
    encode_stored_result(ServiceCallTool::NAME, &mut legacy);
    let history = replay_stored_service_output(&legacy, true).await.unwrap();
    let [crate::types::AgentHistoryToolResultItem::Text { text }] = history.as_slice() else {
        panic!("expected legacy image metadata");
    };
    assert_eq!(
        serde_json::from_str::<Value>(text).unwrap(),
        json!({
            "content": [{"type": "image", "mimeType": "image/png"}]
        })
    );
}

fn snapshot(status: &str, answer: Option<QuestionAnswer>) -> QuestionSnapshot {
    QuestionSnapshot {
        question_id: "q1".to_string(),
        status: status.to_string(),
        answer,
        detail: None,
    }
}

fn option(id: &str) -> Option<QuestionAnswer> {
    Some(QuestionAnswer {
        option_id: Some(id.to_string()),
        ..QuestionAnswer::default()
    })
}

fn text(text: &str) -> Option<QuestionAnswer> {
    Some(QuestionAnswer {
        text: Some(text.to_string()),
        ..QuestionAnswer::default()
    })
}

#[test]
fn approvals_allow_only_the_allow_options_and_return_the_users_words() {
    let approval = |status, answer| approval_from_snapshot(&snapshot(status, answer)).unwrap();
    assert_eq!(approval("answered", option("allow")), Approval::Once);
    assert_eq!(approval("answered", option("always")), Approval::Always);
    assert_eq!(
        approval("answered", option("deny")),
        Approval::Denied { text: None }
    );
    assert_eq!(
        approval("answered", text("use the staging project")),
        Approval::Denied {
            text: Some("use the staging project".to_string())
        }
    );
    for status in ["skipped", "timedOut"] {
        assert_eq!(approval(status, None), Approval::Denied { text: None });
    }
    assert!(approval_from_snapshot(&snapshot("cancelled", None)).is_err());
}

fn has_reserved_convex_key(value: &Value) -> bool {
    match value {
        Value::Object(object) => object
            .iter()
            .any(|(key, value)| key.starts_with(['$', '_']) || has_reserved_convex_key(value)),
        Value::Array(items) => items.iter().any(has_reserved_convex_key),
        _ => false,
    }
}

#[test]
fn stored_service_jobs_have_no_keys_convex_rejects() {
    let schema = json!({ "$schema": "https://json-schema.org/draft/2020-12/schema" });
    let mut payload = json!({ "path": "gh/search", "arguments": { "_meta": {} } });
    let mut described = json!({ "tools": [{ "path": "gh/search", "inputSchema": schema }] });
    let mut called = json!({
        "content": [{ "type": "text", "text": "ok", "_meta": {} }],
        "structuredContent": { "_id": 1 },
        "isError": false,
    });
    encode_stored_payload(ServiceCallTool::NAME, &mut payload);
    encode_stored_result(ServiceDescribeTool::NAME, &mut described);
    encode_stored_result(ServiceCallTool::NAME, &mut called);
    for value in [payload, described, called] {
        assert!(!has_reserved_convex_key(&value), "{value}");
    }
}

#[test]
fn connector_requests_name_the_wrong_custom_field() {
    let args: RequestConnectorArgs =
        serde_json::from_value(json!({ "connector": "linear" })).unwrap();
    assert!(matches!(args.connector, ConnectorRequest::Known(id) if id == "linear"));

    let error = serde_json::from_value::<RequestConnectorArgs>(
        json!({ "connector": { "name": "Local", "type": "stdio" } }),
    )
    .unwrap_err();
    assert!(error.to_string().contains("command"), "{error}");
}
