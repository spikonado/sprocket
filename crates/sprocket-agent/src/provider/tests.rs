use std::collections::HashMap;

use super::test_support::coded_convex_error;
use super::transcript_sink::{
    apply_completed_text, apply_completed_tool_call, cited_sources, durable_items_json,
    visible_live_parts,
};
use super::{ProviderErrorDisposition, RunNoLongerActive, classify_provider_error};
use sprocket_transcript::{LiveAssistantPart, LiveAssistantParts};

#[test]
fn spikonado_only_replaces_hosted_search_on_supported_routes() {
    use crate::types::CompletionProvider::Spikonado;

    for vendor in ["openai", "google", "xai"] {
        let params = super::native_web_search_params(Spikonado, vendor).unwrap();
        assert_eq!(params["tools"][0]["type"], "web_search");
    }
    for vendor in ["anthropic", "deepseek", "meta", "unknown"] {
        assert!(super::native_web_search_params(Spikonado, vendor).is_none());
    }
}

#[test]
fn web_search_lists_only_sources_missing_from_the_answer() {
    use rig::message::{Citation, Source, SourceLocation, Text};
    let cite = |url: &str, title: Option<&str>| {
        let mut source = Source::new(SourceLocation::Url {
            url: url.to_string(),
        });
        source.title = title.map(str::to_string);
        Citation::new([source])
    };
    let blocks = [
        Text::new("Dock Seven is open, ").with_citations([cite("https://a.example", Some("A"))]),
        Text::new("per [B](https://b.example) and [C](https://c.example/report-2025).")
            .with_citations([
                cite("https://b.example", Some("B")),
                cite("https://a.example", Some("A")),
                cite("https://c.example/report", None),
            ]),
    ];
    assert_eq!(
        cited_sources(&blocks.map(rig::message::AssistantContent::Text)),
        "\n\nSources:\n- [A](<https://a.example/>)\n- [https://c.example/report](<https://c.example/report>)"
    );
}

#[test]
fn spikonado_errors_show_the_gateway_message() {
    for details in [
        serde_json::json!({
            "message": "We are currently at capacity, please try again later.",
            "type": "server_error",
            "param": null,
            "code": crate::gateway::AT_CAPACITY_CODE,
        }),
        serde_json::json!({
            "message": "The model provider is rate limited. Try again shortly.",
            "type": "rate_limit_error",
            "param": null,
            "code": "rate_limit_exceeded",
        }),
        serde_json::json!({
            "message": "Your Sprocket usage limit has been reached. It resets in 1h. Upgrade your plan, or switch to another provider.",
            "type": "rate_limit_error",
            "param": null,
            "code": null,
        }),
    ] {
        for body in [
            serde_json::json!({"error": details}),
            serde_json::json!({"type": "error", "code": details["code"].as_str().or(details["type"].as_str()), "message": details["message"]}),
            serde_json::json!({"type": "error", "code": details["code"], "error": details}),
            serde_json::json!({"response": {"error": details}}),
        ] {
            let error = rig::completion::PromptError::Provider(
                rig::ProviderError::from_provider_body(body.to_string()),
            );
            let error =
                super::user_facing_error(anyhow::Error::new(error).context("Completion failed"));
            assert_eq!(error.to_string(), details["message"].as_str().unwrap());
            assert!(
                error
                    .chain()
                    .any(|cause| cause.is::<rig::completion::PromptError>())
            );
        }
    }
}

#[test]
fn every_failed_provider_is_shown() {
    use crate::types::CompletionProvider;

    let capacity = rig::ProviderError::from_provider_body(
        serde_json::json!({"error": {
            "code": crate::gateway::AT_CAPACITY_CODE,
            "message": "We are currently at capacity, please try again later.",
        }})
        .to_string(),
    );
    let chatgpt_outage = || {
        anyhow::Error::new(rig::ProviderError::ProviderResponse(
            rig::ProviderResponseError::new(
                http::StatusCode::BAD_REQUEST,
                r#"{"error":{"message":"Bad Request"}}"#,
            ),
        ))
    };
    let error = super::user_facing_error(super::provider_failures(vec![
        (CompletionProvider::Chatgpt, chatgpt_outage()),
        (CompletionProvider::Chatgpt, chatgpt_outage()),
        (CompletionProvider::Spikonado, anyhow::Error::new(capacity)),
        (
            CompletionProvider::Openai,
            anyhow::anyhow!("Incorrect API key provided."),
        ),
    ]));
    assert_eq!(
        error.to_string(),
        "Every provider failed.\nChatGPT Subscription is temporarily unavailable. Try again in a moment, or switch to another provider.\nSpikonado: We are currently at capacity, please try again later.\nOpenAI API: Incorrect API key provided."
    );
}

#[test]
fn fast_mode_sends_each_providers_service_tier() {
    use crate::types::CompletionProvider;
    for (provider, tier) in [
        (CompletionProvider::Spikonado, "fast"),
        (CompletionProvider::Openai, "priority"),
        (CompletionProvider::Chatgpt, "priority"),
    ] {
        assert_eq!(
            serde_json::Value::Object(super::service_tier_params(provider, "fast")),
            serde_json::json!({ "service_tier": tier })
        );
    }
    assert_eq!(
        super::service_tier_params(CompletionProvider::Chatgpt, "ultrafast")["service_tier"],
        "ultrafast"
    );
    assert_eq!(
        super::service_tier_params(CompletionProvider::Anthropic, "fast")["speed"],
        "fast"
    );
    assert!(super::service_tier_params(CompletionProvider::Claude, "standard").is_empty());
}

#[test]
fn live_projection_omits_empty_reasoning_without_removing_durable_state() {
    let parts = vec![
        LiveAssistantPart::Reasoning {
            id: "empty".into(),
            text: " \n".into(),
            started_at: None,
            completed_at: None,
            turn_id: None,
        },
        LiveAssistantPart::Reasoning {
            id: "visible".into(),
            text: "plan".into(),
            started_at: None,
            completed_at: None,
            turn_id: None,
        },
    ];
    let metadata = HashMap::from([("reasoning:empty".into(), reasoning_envelope())]);
    let live = visible_live_parts(&parts);
    assert_eq!(live.len(), 1);
    assert!(matches!(&live[0], LiveAssistantPart::Reasoning { id, .. } if id == "visible"));
    let durable = durable_items_json(&parts, &metadata);
    assert_eq!(durable.len(), 2);
    assert_eq!(durable[0]["providerMetadata"], reasoning_envelope());
}

#[test]
fn search_reasoning_stays_live_only_in_either_completion_order() {
    use super::transcript_sink::SearchReasoning;
    use crate::reasoning::apply_completed_reasoning;
    use rig::message::Reasoning;

    let mut parts = LiveAssistantParts::default();
    let mut metadata = HashMap::new();
    let mut search = SearchReasoning::default();
    search.record_search("s", 1);
    for (part, text) in [(0, "search first"), (2, "reasoning first"), (4, "keep")] {
        apply_completed_reasoning(
            &mut parts,
            &mut metadata,
            "s",
            &format!("reasoning:{part}"),
            &Reasoning::new(text),
        );
    }
    search.record_search("s", 3);
    assert_eq!(visible_live_parts(&parts.parts).len(), 3);
    let durable = durable_items_json(search.durable_parts(&parts.parts), &metadata);
    assert_eq!(durable.len(), 1);
    assert_eq!(durable[0]["text"], "keep");
}

#[test]
fn anthropic_search_reloads_as_text_without_dangling_result_references() {
    use rig::message::AssistantContent;
    let AssistantContent::Text(answer) =
        AssistantContent::text("Open").with_native(serde_json::json!({
            "type": "text", "text": "Open",
            "citations": [{"type": "web_search_result_location", "encrypted_index": "index"}]
        }))
    else {
        unreachable!();
    };
    let mut parts = LiveAssistantParts::default();
    let mut metadata = HashMap::new();
    apply_completed_text(&mut parts, &mut metadata, "stream", 0, &answer);
    let items = durable_items_json(&parts.parts, &metadata);
    assert_eq!(items[0]["text"], "Open");
    assert!(items[0]["providerMetadata"]["rigNative"].is_null());
}

#[test]
fn consecutive_text_parts_preserve_their_own_phase_and_authoritative_text() {
    let mut parts = LiveAssistantParts::default();
    let mut metadata = HashMap::new();
    parts.apply_text_delta(
        "text",
        "stream:text:0".into(),
        "partial",
        Some("stream".into()),
        1,
    );
    let rig::message::AssistantContent::Text(commentary) =
        rig::message::AssistantContent::text("Working").with_native(serde_json::json!({
            "type": "message", "id": "msg_commentary", "phase": "commentary",
            "role": "assistant", "content": [{"type": "output_text", "text": "Working"}]
        }))
    else {
        unreachable!();
    };
    assert_eq!(
        apply_completed_text(&mut parts, &mut metadata, "stream", 0, &commentary),
        "partial"
    );
    let rig::message::AssistantContent::Text(answer) = rig::message::AssistantContent::text("Done")
        .with_native(serde_json::json!({
            "type": "message", "id": "msg_answer", "phase": "final_answer",
            "role": "assistant", "content": [{"type": "output_text", "text": "Done"}]
        }))
    else {
        unreachable!();
    };
    assert_eq!(
        apply_completed_text(&mut parts, &mut metadata, "stream", 1, &answer),
        ""
    );
    let durable = durable_items_json(&parts.parts, &metadata);
    assert_eq!(durable.len(), 2);
    assert_eq!(durable[0]["text"], "Working");
    assert!(
        durable[0]["providerMetadata"]["rigNative"]["content"][0]
            .get("text")
            .is_none()
    );
    assert_eq!(
        durable[0]["providerMetadata"]["rigNative"]["phase"],
        "commentary"
    );
    assert_eq!(durable[1]["text"], "Done");
    assert_eq!(
        durable[1]["providerMetadata"]["rigNative"]["phase"],
        "final_answer"
    );

    let part = serde_json::from_value(serde_json::json!({
        "number": 0, "sourceKey": "completion", "kind": "completion", "runId": "run",
        "completion": {"streamId": "stream", "items": durable}
    }))
    .unwrap();
    let history =
        crate::types::deserialize_agent_history(crate::history::agent_history_from_parts(
            &sprocket_transcript::TranscriptState::default(),
            &[part],
            None,
        ))
        .unwrap();
    let rig::message::Message::Assistant(message) = &history[0] else {
        panic!("expected assistant text");
    };
    assert_eq!(
        message.content,
        vec![
            rig::message::AssistantContent::Text(commentary),
            rig::message::AssistantContent::Text(answer),
        ]
    );
}

#[test]
fn persisted_tool_turn_reloads_native_identity_and_replay_metadata() {
    use rig::message::{AssistantContent, ToolCall, ToolFunction, UserContent};
    use serde_json::json;

    let call = ToolCall::from_wire(
        "call_1",
        ToolFunction::new("exec_cmd".try_into().unwrap(), json!({"cmd": "pwd"})),
    );
    let AssistantContent::ToolCall(call) = AssistantContent::ToolCall(call).with_native(json!({
        "type": "function_call", "id": "fc_1", "call_id": "call_1",
        "name": "exec_cmd", "arguments": "{\"cmd\": \"pwd\"}", "futureField": "opaque"
    })) else {
        unreachable!();
    };
    let mut parts = LiveAssistantParts::default();
    let mut metadata = HashMap::new();
    apply_completed_tool_call(
        &mut parts,
        &mut metadata,
        "stream",
        Some("stream:tool:0".into()),
        call.clone(),
    );
    let durable = durable_items_json(&parts.parts, &metadata);
    assert_eq!(durable[0]["callId"], "call_1");
    assert_eq!(
        durable[0]["providerMetadata"]["rigNative"]["arguments"],
        "{\"cmd\": \"pwd\"}"
    );

    let transcript = serde_json::from_value::<Vec<sprocket_transcript::TranscriptPart>>(json!([
        {
            "number": 0, "sourceKey": "completion", "kind": "completion", "runId": "run",
            "completion": {"streamId": "stream", "items": durable}
        },
        {
            "number": 1, "sourceKey": "tool", "kind": "tool", "runId": "run",
            "tool": {"callId": "call_1", "name": "exec_cmd", "status": "completed", "output": "/workspace"}
        }
    ])).unwrap();
    let history = crate::history::agent_history_from_parts(
        &sprocket_transcript::TranscriptState::default(),
        &transcript,
        None,
    );
    let messages = crate::types::deserialize_agent_history(history).unwrap();
    let rig::message::Message::Assistant(message) = &messages[0] else {
        panic!("expected assistant call");
    };
    assert_eq!(
        message.content,
        vec![AssistantContent::ToolCall(call.clone())]
    );
    let rig::message::Message::User { content } = &messages[1] else {
        panic!("expected tool result");
    };
    let UserContent::ToolResult(result) = &content[0] else {
        panic!("expected tool result content");
    };
    assert_eq!(result.call, call.id);
    assert_eq!(result.name, call.function.name);
}

#[test]
fn edited_calls_reload_the_edited_fields_without_stale_native_data() {
    use rig::message::{AssistantContent, ToolCall, ToolFunction};
    use serde_json::json;
    let AssistantContent::ToolCall(mut call) = AssistantContent::ToolCall(ToolCall::from_wire(
        "call_edited",
        ToolFunction::new("old_tool".try_into().unwrap(), json!({"old": true})),
    ))
    .with_native(json!({
        "type": "function_call", "id": "fc_old", "call_id": "call_edited",
        "name": "old_tool", "arguments": "{\"old\":true}", "secret": "stale"
    })) else {
        unreachable!()
    };
    call.function = ToolFunction::new("new_tool".try_into().unwrap(), json!({"new": true}));
    let mut parts = LiveAssistantParts::default();
    let mut metadata = HashMap::new();
    apply_completed_tool_call(&mut parts, &mut metadata, "stream", None, call);
    let items = durable_items_json(&parts.parts, &metadata);
    assert!(items[0]["providerMetadata"]["rigNative"].is_null());
    let part = serde_json::from_value(json!({
        "number": 0, "sourceKey": "completion", "kind": "completion", "runId": "run",
        "completion": {"items": items}
    }))
    .unwrap();
    let messages =
        crate::types::deserialize_agent_history(crate::history::agent_history_from_parts(
            &sprocket_transcript::TranscriptState::default(),
            &[part],
            None,
        ))
        .unwrap();
    let rig::message::Message::Assistant(message) = &messages[0] else {
        unreachable!()
    };
    let AssistantContent::ToolCall(call) = &message.content[0] else {
        unreachable!()
    };
    assert_eq!(call.function.name, "new_tool");
    assert_eq!(call.function.arguments_value(), json!({"new": true}));
    assert!(call.native.as_ref().unwrap().item.get("secret").is_none());
}

#[test]
fn native_items_strip_duplicates_and_restore_on_replay() {
    use crate::reasoning::apply_completed_reasoning;
    use rig::message::{AssistantContent, Reasoning, Text, ToolCall, ToolFunction};
    use serde_json::json;

    let input = json!({
        "path": "built-in:local:solidcraft/batch",
        "arguments": { "commands": [{ "params": { "edges": [[28.0, 51.0, 4.5]] } }] }
    });
    let text_with_native = |text: &str, native: &serde_json::Value| {
        let AssistantContent::Text(item) =
            AssistantContent::Text(Text::from(text)).with_native(native.clone())
        else {
            unreachable!();
        };
        item
    };
    let call_with_native = |id: &str, native: &serde_json::Value| {
        let AssistantContent::ToolCall(item) = AssistantContent::ToolCall(ToolCall::from_wire(
            id,
            ToolFunction::new("service_call".try_into().unwrap(), input.clone()),
        ))
        .with_native(native.clone()) else {
            unreachable!();
        };
        item
    };

    let gemini_reasoning_native = json!({
        "text": "Plan the shell",
        "thought": true,
        "thoughtSignature": "c2ln"
    });
    let AssistantContent::Reasoning(gemini_reasoning) =
        AssistantContent::Reasoning(Reasoning::new("Plan the shell"))
            .with_native(gemini_reasoning_native.clone())
    else {
        unreachable!();
    };
    let gemini_text_native = json!({ "text": "Creating shell", "thoughtSignature": "dGV4dA==" });
    let gemini_call_native = json!({
        "functionCall": { "id": "call_g1", "name": "service_call", "args": input },
        "thoughtSignature": "Y2FsbA=="
    });
    let anthropic_text_native = json!({ "type": "text", "text": "Done", "citations": [] });
    let anthropic_call_native = json!({
        "type": "tool_use",
        "id": "toolu_1",
        "name": "service_call",
        "input": input
    });
    let chat_call_native = json!({
        "type": "function",
        "id": "call_c1",
        "function": { "name": "service_call", "arguments": input.to_string() }
    });

    let mut parts = LiveAssistantParts::default();
    let mut metadata = HashMap::new();
    apply_completed_reasoning(
        &mut parts,
        &mut metadata,
        "stream",
        "r:0",
        &gemini_reasoning,
    );
    apply_completed_text(
        &mut parts,
        &mut metadata,
        "stream",
        0,
        &text_with_native("Creating shell", &gemini_text_native),
    );
    apply_completed_tool_call(
        &mut parts,
        &mut metadata,
        "stream",
        Some("stream:tool:0".into()),
        call_with_native("call_g1", &gemini_call_native),
    );
    apply_completed_text(
        &mut parts,
        &mut metadata,
        "stream",
        1,
        &text_with_native("Done", &anthropic_text_native),
    );
    apply_completed_tool_call(
        &mut parts,
        &mut metadata,
        "stream",
        Some("stream:tool:1".into()),
        call_with_native("toolu_1", &anthropic_call_native),
    );
    apply_completed_tool_call(
        &mut parts,
        &mut metadata,
        "stream",
        Some("stream:tool:2".into()),
        call_with_native("call_c1", &chat_call_native),
    );

    let durable = durable_items_json(&parts.parts, &metadata);
    assert!(
        durable[0]["providerMetadata"]["rigNative"]
            .get("text")
            .is_none()
    );
    assert!(
        durable[1]["providerMetadata"]["rigNative"]
            .get("text")
            .is_none()
    );
    assert!(
        durable[2]["providerMetadata"]["rigNative"]["functionCall"]
            .get("args")
            .is_none()
    );
    assert!(
        durable[3]["providerMetadata"]["rigNative"]
            .get("text")
            .is_none()
    );
    assert!(
        durable[4]["providerMetadata"]["rigNative"]
            .get("input")
            .is_none()
    );
    assert!(
        durable[5]["providerMetadata"]["rigNative"]["function"]
            .get("arguments")
            .is_none()
    );

    let part = serde_json::from_value(json!({
        "number": 0, "sourceKey": "completion", "kind": "completion", "runId": "run",
        "completion": {"streamId": "stream", "items": durable}
    }))
    .unwrap();
    let messages =
        crate::types::deserialize_agent_history(crate::history::agent_history_from_parts(
            &sprocket_transcript::TranscriptState::default(),
            &[part],
            None,
        ))
        .unwrap();
    let rig::message::Message::Assistant(message) = &messages[0] else {
        unreachable!();
    };
    let expected = [
        &gemini_reasoning_native,
        &gemini_text_native,
        &gemini_call_native,
        &anthropic_text_native,
        &anthropic_call_native,
        &chat_call_native,
    ];
    assert_eq!(message.content.len(), expected.len());
    for (content, native) in message.content.iter().zip(expected) {
        assert_eq!(content.native_item(), Some(native));
    }
}

#[test]
fn classifies_superseded_completion_without_treating_it_as_failure() {
    assert_eq!(
        classify_provider_error(&coded_convex_error("COMPLETION_STREAM_SUPERSEDED")),
        ProviderErrorDisposition::Superseded
    );
}

#[test]
fn classifies_ended_runs_as_cancellation() {
    for error in [
        coded_convex_error("RUN_CANCELLED"),
        coded_convex_error("RUN_NO_LONGER_ACTIVE"),
        anyhow::Error::new(RunNoLongerActive),
    ] {
        assert_eq!(
            classify_provider_error(&error),
            ProviderErrorDisposition::Cancelled
        );
    }
    assert_eq!(
        classify_provider_error(&coded_convex_error("MACHINE_NOT_ACTIVE")),
        ProviderErrorDisposition::Failed
    );
}

fn reasoning_envelope() -> serde_json::Value {
    serde_json::json!({
        "openai": {
            "itemId": "rs_1",
            "reasoningEncryptedContent": "envelope"
        }
    })
}
