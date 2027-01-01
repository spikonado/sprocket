use std::collections::HashMap;

use super::test_support::coded_convex_error;
use super::transcript_sink::{
    apply_completed_text, apply_completed_tool_call, durable_items_json, visible_live_parts,
};
use super::{ProviderErrorDisposition, classify_provider_error};
use sprocket_transcript::{LiveAssistantPart, LiveAssistantParts};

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
        "Every provider failed.\nChatGPT Subscription is temporarily unavailable. Try again in a moment, or switch to another provider.\nSprocket: We are currently at capacity, please try again later.\nOpenAI API: Incorrect API key provided."
    );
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

fn reasoning_envelope() -> serde_json::Value {
    serde_json::json!({
        "openai": {
            "itemId": "rs_1",
            "reasoningEncryptedContent": "envelope"
        }
    })
}
