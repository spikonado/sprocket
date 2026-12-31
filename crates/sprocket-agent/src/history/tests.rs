use super::*;
use crate::reasoning::{apply_completed_reasoning, merge_provider_metadata};
use crate::types::deserialize_agent_history;
use rig::completion::Message;
use rig::message::{AssistantContent, AssistantMessage, Origin, Reasoning};
use sprocket_transcript::{
    HiddenPromptKind, LiveAssistantParts, TranscriptCompletionBody, TranscriptPromptBody,
};

fn prompt(number: u32, run_id: &str, text: &str) -> TranscriptPart {
    TranscriptPart {
        number,
        source_key: format!("prompt:{number}"),
        kind: TranscriptPartKind::Prompt,
        run_id: run_id.to_string(),
        created_at: None,
        prompt: Some(TranscriptPromptBody {
            text: text.to_string(),
            image_uploads: Vec::new(),
            hidden: None,
        }),
        completion: None,
        tool: None,
    }
}

fn tool_part(
    number: u32,
    source_key: &str,
    call_id: &str,
    status: &str,
    output: Option<serde_json::Value>,
    tool_invocation_id: Option<&str>,
    job_id: Option<&str>,
) -> TranscriptPart {
    TranscriptPart {
        number,
        source_key: source_key.into(),
        kind: TranscriptPartKind::Tool,
        run_id: "run".into(),
        created_at: None,
        prompt: None,
        completion: None,
        tool: Some(TranscriptToolBody {
            job_id: job_id.map(str::to_string),
            tool_invocation_id: tool_invocation_id.map(str::to_string),
            call_id: call_id.into(),
            name: "exec_command".into(),
            input: None,
            output,
            status: status.into(),
        }),
    }
}

fn completion_with_call(number: u32, call_id: &str) -> TranscriptPart {
    TranscriptPart {
        number,
        source_key: format!("completion:{number}"),
        kind: TranscriptPartKind::Completion,
        run_id: "run".into(),
        created_at: None,
        prompt: None,
        completion: Some(TranscriptCompletionBody {
            items: vec![serde_json::json!({
                "type": "tool-call",
                "callId": call_id,
                "name": "exec_command",
                "input": {}
            })],
        }),
        tool: None,
    }
}

fn hidden(number: u32, run_id: &str, kind: HiddenPromptKind, text: &str) -> TranscriptPart {
    let mut part = prompt(number, run_id, text);
    part.source_key = format!("hiddenPrompt:{number}");
    part.prompt.as_mut().unwrap().hidden = Some(kind);
    part
}

fn texts(history: &[AgentHistoryMessage]) -> Vec<&str> {
    history
        .iter()
        .flat_map(|message| &message.contents)
        .filter_map(|content| match content {
            AgentHistoryContent::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[test]
fn shows_workspace_context_in_transcript_order() {
    let state = TranscriptState::default();
    let mut answer = completion_with_call(2, "call");
    answer.run_id = "earlier".into();
    let parts = [
        hidden(0, "earlier", HiddenPromptKind::Environment, "env one"),
        prompt(1, "earlier", "first task"),
        answer,
        hidden(3, "current", HiddenPromptKind::Instructions, "instructions"),
        prompt(4, "current", "second task"),
    ];

    let history = agent_history_from_parts(&state, &parts, Some("current"));
    assert_eq!(texts(&history), ["env one", "first task", "instructions"]);
    let shown: Vec<_> = shown_workspace_context(&state, &parts)
        .into_iter()
        .map(|prompt| prompt.text)
        .collect();
    assert_eq!(shown, ["env one", "instructions"]);
}

#[test]
fn set_cwd_outdates_earlier_environment_prompts() {
    let state = TranscriptState::default();
    let mut set_cwd = tool_part(2, "tool:cwd:finished", "cwd", "completed", None, None, None);
    set_cwd.tool.as_mut().unwrap().name = "set_cwd".into();
    let parts = [
        hidden(0, "earlier", HiddenPromptKind::Instructions, "instructions"),
        hidden(1, "earlier", HiddenPromptKind::Environment, "env root"),
        set_cwd,
    ];

    let shown: Vec<_> = shown_workspace_context(&state, &parts)
        .into_iter()
        .map(|prompt| prompt.text)
        .collect();
    assert_eq!(shown, ["instructions"]);
}

#[test]
fn continuation_of_a_run_without_output_answers_its_prompt() {
    let state = TranscriptState::default();
    let parts = [
        prompt(0, "earlier", "first task"),
        prompt(1, "parent", "original task"),
        hidden(2, "parent", HiddenPromptKind::Environment, "environment"),
    ];
    let pending = pending_prompt_part(&state, &parts, "continuation").unwrap();
    assert_eq!(pending.number, 1);
    let history = format!(
        "{:?}",
        agent_history_from_parts(&state, &parts, Some("continuation"))
    );
    assert!(history.contains("first task"));
    assert!(!history.contains("original task"));
}

#[test]
fn answers_calls_whose_tools_never_settled_before_the_next_prompt() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            prompt(0, "run", "wait on it"),
            completion_with_call(1, "poll"),
            tool_part(
                2,
                "tool:inv-1:started",
                "poll",
                "started",
                None,
                Some("inv-1"),
                None,
            ),
            prompt(3, "next", "keep going"),
        ],
        Some("next"),
    );
    assert_eq!(history.len(), 3);
    let interrupted = format!("{:?}", history[2]);
    assert!(interrupted.contains("ToolResult") && interrupted.contains("interrupted"));
    assert!(interrupted.contains("may still be running"));
    deserialize_agent_history(history).expect("every call has a result");
}

fn reasoning_completion(number: u32, item: serde_json::Value) -> TranscriptPart {
    TranscriptPart {
        number,
        source_key: format!("completion:{number}"),
        kind: TranscriptPartKind::Completion,
        run_id: "run".into(),
        created_at: None,
        prompt: None,
        completion: Some(TranscriptCompletionBody { items: vec![item] }),
        tool: None,
    }
}

fn reloaded_assistant(item: serde_json::Value) -> AssistantMessage {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(&state, &[reasoning_completion(0, item)], None);
    let Message::Assistant(message) = deserialize_agent_history(history).unwrap().remove(0) else {
        panic!("expected assistant message");
    };
    message
}

fn anthropic_origin() -> serde_json::Value {
    serde_json::to_value(Origin::new(ANTHROPIC_MESSAGES_API, "anthropic", "claude")).unwrap()
}

fn reloaded_reasoning_native(item: serde_json::Value) -> Option<serde_json::Value> {
    let message = reloaded_assistant(item);
    let AssistantContent::Reasoning(reasoning) = &message.content[0] else {
        panic!("expected reasoning");
    };
    reasoning.native.as_ref().map(|native| native.item.clone())
}

#[test]
fn anthropic_thinking_reloads_as_the_native_block() {
    let signed = serde_json::json!({ "type": "thinking", "thinking": "plan", "signature": "sig" });
    let redacted = serde_json::json!({ "type": "redacted_thinking", "data": "opaque" });
    for (reasoning, native) in [
        (Reasoning::new("plan"), signed),
        (
            Reasoning {
                redacted: true,
                ..Reasoning::default()
            },
            redacted,
        ),
    ] {
        let AssistantContent::Reasoning(live) =
            AssistantContent::Reasoning(reasoning).with_native(native.clone())
        else {
            unreachable!()
        };
        let mut parts = LiveAssistantParts::default();
        let mut metadata = HashMap::new();
        apply_completed_reasoning(&mut parts, &mut metadata, "s", "r", &live);
        let mut item = merge_provider_metadata(&parts.parts[0], metadata.get("reasoning:s:r"));
        assert!(item["providerMetadata"].get("openai").is_none());
        item["providerMetadata"]["origin"] = anthropic_origin();
        assert_eq!(reloaded_reasoning_native(item), Some(native));
    }
}

#[test]
fn released_anthropic_thinking_rebuilds_from_its_signature() {
    let released = |text: &str, signature: Option<&str>| {
        let mut item = serde_json::json!({
            "type": "reasoning", "text": text,
            "providerMetadata": { "origin": anthropic_origin() }
        });
        if let Some(signature) = signature {
            item["providerMetadata"]["openai"] =
                serde_json::json!({ "reasoningEncryptedContent": signature });
        }
        item
    };
    assert_eq!(
        reloaded_reasoning_native(released("plan", Some("sig"))),
        Some(serde_json::json!({ "type": "thinking", "thinking": "plan", "signature": "sig" }))
    );
    assert_eq!(reloaded_reasoning_native(released("unsigned", None)), None);
}

#[test]
fn reloads_empty_opaque_reasoning_without_inventing_ciphertext() {
    let message = reloaded_assistant(serde_json::json!({
        "type": "reasoning",
        "text": "",
        "providerMetadata": {
            "openai": { "itemId": "rs_empty", "reasoningEncryptedContent": "" }
        }
    }));
    let AssistantContent::Reasoning(reasoning) = &message.content[0] else {
        panic!("expected reasoning");
    };
    assert_eq!(
        reasoning.native.as_ref().unwrap().item,
        serde_json::json!({ "type": "reasoning", "id": "rs_empty", "summary": [] })
    );
    assert!(reasoning.text.is_empty());
}

#[test]
fn omitted_reasoning_replay_keeps_visible_history_and_later_reasoning() {
    let state = TranscriptState {
        reasoning_stripped_through_part_number: Some(1),
        ..Default::default()
    };
    let mut covered = reasoning_completion(
        1,
        serde_json::json!({
            "type": "reasoning",
            "text": "secret trace",
            "providerMetadata": {
                "openai": {
                    "itemId": "rs_old",
                    "reasoningEncryptedContent": "sgr1.secret"
                }
            }
        }),
    );
    let items = &mut covered.completion.as_mut().unwrap().items;
    items.push(serde_json::json!({
        "type": "text",
        "text": "visible answer",
        "providerMetadata": { "rigNative": { "thought_signature": "text-signature" } }
    }));
    items.push(serde_json::json!({
        "type": "tool-call",
        "callId": "toolu_keep",
        "name": "exec_cmd",
        "input": { "cmd": "pwd" },
        "providerMetadata": {
            "signature": "thought-signature",
            "toolCallAdditionalParams": { "thought_signature": "nested-signature" }
        }
    }));
    let later = reasoning_completion(
        2,
        serde_json::json!({
            "type": "reasoning",
            "text": "new trace",
            "providerMetadata": {
                "openai": {
                    "itemId": "rs_new",
                    "reasoningEncryptedContent": "sgr1.new"
                }
            }
        }),
    );
    let history = agent_history_from_parts(&state, &[covered, later], None);
    let tool_call = history
        .iter()
        .flat_map(|message| &message.contents)
        .find_map(|content| match content {
            AgentHistoryContent::ToolCall {
                call_id,
                native_item,
                ..
            } => Some((call_id.as_str(), native_item)),
            _ => None,
        });
    assert!(matches!(tool_call, Some(("toolu_keep", None))));
    let serialized = serde_json::to_string(&history).unwrap();
    assert!(matches!(
        &history[0].contents[0],
        AgentHistoryContent::Text { text, native_item: None } if text == "visible answer"
    ));
    assert!(serialized.contains("rs_new"));
    assert!(serialized.contains("sgr1.new"));
    assert!(!serialized.contains("secret trace"));
    assert!(!serialized.contains("rs_old"));
    assert!(!serialized.contains("sgr1.secret"));
    assert!(!serialized.contains("thought-signature"));
    assert!(!serialized.contains("text-signature"));
    assert!(!serialized.contains("nested-signature"));
}

#[test]
fn tool_call_native_item_only_restores_arguments_for_openai_function_calls() {
    let gemini_native = serde_json::json!({
        "functionCall": { "id": "call_g1", "name": "exec_cmd", "args": { "cmd": "pwd" } },
        "thoughtSignature": "c2ln"
    });
    let gemini = reloaded_assistant(serde_json::json!({
        "type": "tool-call",
        "callId": "call_g1",
        "name": "exec_cmd",
        "input": { "cmd": "pwd" },
        "providerMetadata": {
            "origin": Origin::new("gemini.generate_content", "gcp.gemini", "gemini-4-neon"),
            "rigNative": gemini_native,
        }
    }));
    assert_eq!(gemini.content[0].native_item(), Some(&gemini_native));

    let anthropic_native = serde_json::json!({
        "type": "tool_use",
        "id": "toolu_1",
        "name": "exec_cmd",
        "input": { "cmd": "pwd" }
    });
    let anthropic = reloaded_assistant(serde_json::json!({
        "type": "tool-call",
        "callId": "toolu_1",
        "name": "exec_cmd",
        "input": { "cmd": "pwd" },
        "providerMetadata": {
            "origin": anthropic_origin(),
            "rigNative": anthropic_native,
        }
    }));
    assert_eq!(anthropic.content[0].native_item(), Some(&anthropic_native));

    let openai = reloaded_assistant(serde_json::json!({
        "type": "tool-call",
        "callId": "call_o1",
        "name": "exec_cmd",
        "input": { "cmd": "pwd" },
        "providerMetadata": {
            "origin": Origin::new("openai.responses", "openai", "gpt-6"),
            "rigNative": {
                "type": "function_call",
                "id": "fc_1",
                "call_id": "call_o1",
                "name": "exec_cmd",
                "status": "completed"
            }
        }
    }));
    assert_eq!(
        openai.content[0].native_item().unwrap()["arguments"],
        r#"{"cmd":"pwd"}"#
    );

    let gemini_without_native = reloaded_assistant(serde_json::json!({
        "type": "tool-call",
        "callId": "call_g2",
        "name": "exec_cmd",
        "input": { "cmd": "pwd" },
        "providerMetadata": {
            "origin": Origin::new("gemini.generate_content", "gcp.gemini", "gemini-4-neon")
        }
    }));
    assert!(gemini_without_native.content[0].native_item().is_none());
}
