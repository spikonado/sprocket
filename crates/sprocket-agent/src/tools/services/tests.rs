use super::super::questions::QuestionAnswer;
use super::*;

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

#[test]
fn service_approval_preserves_the_full_message_and_only_accepts_offered_options() {
    let prompt = ServicePrompt {
        title: "Send email?".into(),
        message: format!("{}\nTo: external@example.com", "body".repeat(1500)),
        choices: vec![
            ("ALLOW_RESOURCE_ALWAYS".into(), "This message only".into()),
            ("ALLOW_TOOL_ALWAYS".into(), "Always for this tool".into()),
        ],
    };
    let question = service_question(&prompt);
    assert_eq!(question.detail.as_ref().unwrap()["message"], prompt.message);
    let choose = |status, answer| service_choice(&prompt, &question, &snapshot(status, answer));
    let resource = choose("answered", option("choice0")).unwrap();
    assert_eq!(resource.as_deref(), Some("ALLOW_RESOURCE_ALWAYS"));
    let tool = choose("answered", option("choice1")).unwrap();
    for path in [
        "built-in:gmail/send_message",
        "built-in:google-drive/share_file",
    ] {
        assert!(!should_enable_tool(path, resource.as_deref()));
        assert!(should_enable_tool(path, tool.as_deref()));
    }
    assert!(!should_enable_tool(
        "custom:gmail/send_message",
        tool.as_deref()
    ));

    for answer in [
        option("decline"),
        option("agent_decide"),
        option("choice2"),
        text("ALLOW_TOOL_ALWAYS"),
        Some(QuestionAnswer {
            option_id: Some("choice1".into()),
            text: Some("only once".into()),
        }),
    ] {
        assert_eq!(choose("answered", answer).unwrap(), None);
    }
    assert_eq!(choose("skipped", None).unwrap(), None);
    assert!(choose("cancelled", None).is_err());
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
    encode_stored_result(ServiceToolDescribeTool::NAME, &mut described);
    encode_stored_result(ServiceCallTool::NAME, &mut called);
    for value in [payload, described, called] {
        assert!(!has_reserved_convex_key(&value), "{value}");
    }
}

#[test]
fn integration_request_reports_the_missing_mcp_command() {
    let error = serde_json::from_value::<RequestIntegrationArgs>(
        json!({ "integration": { "name": "Local", "type": "stdio" } }),
    )
    .unwrap_err();
    assert!(error.to_string().contains("command"), "{error}");
}
