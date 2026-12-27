use super::*;
use crate::reasoning::{
    apply_completed_reasoning, completed_reasoning_text, merge_provider_metadata,
};
use crate::types::deserialize_agent_history;
use rig::completion::Message;
use rig::message::{
    AssistantContent, AssistantMessage, CallId, Opaque, Origin, Reasoning, ToolCall, ToolFunction,
    ToolName,
};
use sprocket_transcript::{
    HiddenPromptKind, LiveAssistantParts, TranscriptAttachmentMeta, TranscriptCompletionBody,
    TranscriptPromptBody,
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

fn completion_with_invocation(number: u32, call_id: &str, invocation_id: &str) -> TranscriptPart {
    let mut part = completion_with_call(number, call_id);
    part.completion.as_mut().unwrap().items[0]["toolInvocationId"] =
        serde_json::json!(invocation_id);
    part
}

fn result_texts(history: &[AgentHistoryMessage]) -> Vec<(&str, &str)> {
    history
        .iter()
        .flat_map(|message| &message.contents)
        .filter_map(|content| {
            let AgentHistoryContent::ToolResult {
                call_id: Some(call_id),
                items,
                ..
            } = content
            else {
                return None;
            };
            let AgentHistoryToolResultItem::Text { text } = &items[0] else {
                panic!("expected text result");
            };
            Some((call_id.as_str(), text.as_str()))
        })
        .collect()
}

#[test]
fn replays_repeated_provider_call_ids_as_distinct_invocations() {
    let state = TranscriptState::default();
    let parts = [
        completion_with_invocation(0, "repeated", "inv-1"),
        tool_part(
            1,
            "tool:inv-1",
            "",
            "completed",
            Some(serde_json::json!("first")),
            Some("inv-1"),
            None,
        ),
        completion_with_invocation(2, "repeated", "inv-2"),
        tool_part(
            3,
            "tool:inv-2",
            "stale-copied-id",
            "failed",
            Some(serde_json::json!({"error": "second"})),
            Some("inv-2"),
            None,
        ),
    ];
    let history = agent_history_from_parts(&state, &parts, None);
    assert_eq!(
        result_texts(&history),
        [("repeated", "\"first\""), ("repeated", "second")]
    );
    let messages = deserialize_agent_history(history).unwrap();
    for (call, result, failed) in [
        (&messages[0], &messages[1], false),
        (&messages[2], &messages[3], true),
    ] {
        let Message::Assistant(call) = call else {
            panic!("expected call")
        };
        let AssistantContent::ToolCall(call) = &call.content[0] else {
            panic!("expected tool call")
        };
        let Message::User { content } = result else {
            panic!("expected result")
        };
        let rig::message::UserContent::ToolResult(result) = &content[0] else {
            panic!("expected tool result")
        };
        assert_eq!(result.call, call.id);
        assert_eq!(result.is_error, failed);
    }
}

#[test]
fn interrupted_invocations_do_not_consume_a_later_calls_result() {
    let state = TranscriptState::default();
    let parts = [
        completion_with_invocation(0, "repeated", "inv-1"),
        prompt(1, "next", "continue"),
        completion_with_invocation(2, "repeated", "inv-2"),
        tool_part(
            3,
            "tool:inv-1",
            "",
            "completed",
            Some(serde_json::json!("late first result")),
            Some("inv-1"),
            None,
        ),
        tool_part(
            4,
            "tool:inv-2",
            "",
            "cancelled",
            Some(serde_json::json!({"status": "cancelled"})),
            Some("inv-2"),
            None,
        ),
        completion_with_invocation(5, "repeated", "inv-3"),
    ];
    let history = agent_history_from_parts(&state, &parts, None);
    let results = result_texts(&history);
    assert_eq!(results.len(), 3);
    assert!(results[0].1.contains("interrupted"));
    assert_eq!(results[1], ("repeated", "{\"status\":\"cancelled\"}"));
    assert!(results[2].1.contains("interrupted"));
    deserialize_agent_history(history).unwrap();
}

#[test]
fn legacy_call_id_fallback_is_scoped_to_each_run() {
    let state = TranscriptState::default();
    let mut second_call = completion_with_call(2, "repeated");
    second_call.run_id = "next".into();
    let mut second_result = tool_part(
        3,
        "tool:second",
        "repeated",
        "completed",
        Some(serde_json::json!("second")),
        None,
        Some("job-2"),
    );
    second_result.run_id = "next".into();
    let parts = [
        tool_part(
            0,
            "tool:first",
            "repeated",
            "completed",
            Some(serde_json::json!("first")),
            None,
            Some("job-1"),
        ),
        completion_with_call(1, "repeated"),
        second_call,
        second_result,
    ];
    let history = agent_history_from_parts(&state, &parts, None);
    assert_eq!(
        result_texts(&history),
        [("repeated", "\"first\""), ("repeated", "\"second\"")]
    );
    deserialize_agent_history(history).unwrap();
}

#[test]
fn migrated_calls_match_results_without_an_invocation_id() {
    let state = TranscriptState::default();
    let parts = [
        tool_part(
            0,
            "tool:historical",
            "call",
            "completed",
            Some(serde_json::json!("historical output")),
            None,
            Some("legacy-job"),
        ),
        completion_with_invocation(1, "call", "migrated-invocation"),
    ];
    let history = agent_history_from_parts(&state, &parts, None);
    assert_eq!(result_texts(&history), [("call", "\"historical output\"")]);
    deserialize_agent_history(history).unwrap();
}

#[test]
fn unknown_invocation_ids_only_fall_back_to_calls_without_one() {
    let parts = [
        completion_with_invocation(0, "call", "modern-invocation"),
        tool_part(
            1,
            "tool:unknown",
            "call",
            "completed",
            None,
            Some("unknown"),
            None,
        ),
        completion_with_call(2, "call"),
        tool_part(
            3,
            "tool:legacy",
            "call",
            "completed",
            None,
            Some("legacy-invocation"),
            None,
        ),
    ];
    let modern_only = ToolCallIndex::new(&parts[..2]);
    assert!(modern_only.for_result(&parts[1]).is_none());
    let calls = ToolCallIndex::new(&parts);
    assert_eq!(calls.for_result(&parts[3]).unwrap().part_number, 2);
}

#[test]
fn skips_the_current_run_prompt_until_that_run_has_finished_turns() {
    let state = TranscriptState {
        history_from_number: 1,
        context_summary: Some("Prior work is done.".into()),
        ..Default::default()
    };
    let before_resume = agent_history_from_parts(
        &state,
        &[
            prompt(0, "old", "covered"),
            prompt(1, "keep", "continue"),
            prompt(2, "current", "this turn"),
        ],
        Some("current"),
    );
    let before = format!("{before_resume:?}");
    assert!(before.contains("Prior work is done."));
    assert!(before.contains("continue"));
    assert!(!before.contains("covered"));
    assert!(!before.contains("this turn"));

    let after_resume = agent_history_from_parts(
        &state,
        &[
            prompt(0, "old", "covered"),
            prompt(1, "keep", "continue"),
            prompt(2, "current", "this turn"),
            TranscriptPart {
                number: 3,
                source_key: "completion:current".into(),
                kind: TranscriptPartKind::Completion,
                run_id: "current".into(),
                created_at: None,
                prompt: None,
                completion: Some(TranscriptCompletionBody {
                    items: vec![serde_json::json!({ "type": "text", "text": "now" })],
                }),
                tool: None,
            },
        ],
        Some("current"),
    );
    let after = format!("{after_resume:?}");
    assert!(after.contains("this turn"));
    assert!(after.contains("now"));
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
fn set_cwd_result_uses_its_call_even_before_the_history_cutoff() {
    let state = TranscriptState {
        history_from_number: 1,
        ..Default::default()
    };
    let mut call = completion_with_invocation(0, "cwd", "inv-cwd");
    call.completion.as_mut().unwrap().items[0]["name"] = serde_json::json!("set_cwd");
    let parts = [
        call,
        hidden(1, "run", HiddenPromptKind::Instructions, "instructions"),
        hidden(2, "run", HiddenPromptKind::Environment, "old environment"),
        tool_part(3, "tool:cwd", "", "completed", None, Some("inv-cwd"), None),
        hidden(4, "run", HiddenPromptKind::Environment, "new environment"),
    ];
    let shown: Vec<_> = shown_workspace_context(&state, &parts)
        .into_iter()
        .map(|prompt| prompt.text)
        .collect();
    assert_eq!(shown, ["instructions", "new environment"]);
}

#[test]
fn reconstructs_parent_transcript_for_a_continuation_run_without_a_prompt() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            prompt(0, "parent", "original task"),
            TranscriptPart {
                number: 1,
                source_key: "completion:parent".into(),
                kind: TranscriptPartKind::Completion,
                run_id: "parent".into(),
                created_at: None,
                prompt: None,
                completion: Some(TranscriptCompletionBody {
                    items: vec![serde_json::json!({ "type": "text", "text": "partial work" })],
                }),
                tool: None,
            },
        ],
        Some("continuation"),
    );
    let serialized = format!("{history:?}");
    assert!(serialized.contains("original task"));
    assert!(serialized.contains("partial work"));
    assert!(!current_run_has_finished_turns(
        &[prompt(0, "parent", "original task")],
        "continuation"
    ));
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
fn skips_tool_parts_without_a_matching_completion_call() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            prompt(0, "run", "do it"),
            TranscriptPart {
                number: 1,
                source_key: "tool:orphan".into(),
                kind: TranscriptPartKind::Tool,
                run_id: "run".into(),
                created_at: None,
                prompt: None,
                completion: None,
                tool: Some(TranscriptToolBody {
                    job_id: None,
                    tool_invocation_id: None,
                    call_id: "orphan".into(),
                    name: "exec_command".into(),
                    input: None,
                    output: Some(serde_json::json!("orphan-output")),
                    status: "completed".into(),
                }),
            },
            TranscriptPart {
                number: 2,
                source_key: "completion:run".into(),
                kind: TranscriptPartKind::Completion,
                run_id: "run".into(),
                created_at: None,
                prompt: None,
                completion: Some(TranscriptCompletionBody {
                    items: vec![serde_json::json!({
                        "type": "tool-call",
                        "callId": "keep",
                        "name": "exec_command",
                        "input": {}
                    })],
                }),
                tool: None,
            },
            TranscriptPart {
                number: 3,
                source_key: "tool:keep".into(),
                kind: TranscriptPartKind::Tool,
                run_id: "run".into(),
                created_at: None,
                prompt: None,
                completion: None,
                tool: Some(TranscriptToolBody {
                    job_id: None,
                    tool_invocation_id: None,
                    call_id: "keep".into(),
                    name: "exec_command".into(),
                    input: None,
                    output: Some(serde_json::json!("keep-output")),
                    status: "completed".into(),
                }),
            },
        ],
        Some("run"),
    );
    let serialized = format!("{history:?}");
    assert!(serialized.contains("do it"));
    assert!(serialized.contains("keep-output"));
    assert!(!serialized.contains("orphan-output"));
}

#[test]
fn skips_started_tool_progress_and_emits_one_finished_result_after_the_call() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            prompt(0, "run", "do it"),
            tool_part(
                1,
                "tool:inv-1:started",
                "keep",
                "started",
                None,
                Some("inv-1"),
                None,
            ),
            tool_part(
                2,
                "tool:inv-1:finished",
                "keep",
                "completed",
                Some(serde_json::json!("keep-output")),
                Some("inv-1"),
                None,
            ),
            completion_with_call(3, "keep"),
        ],
        Some("run"),
    );
    let serialized = format!("{history:?}");
    assert!(serialized.contains("keep-output"));
    assert_eq!(serialized.matches("keep-output").count(), 1);
    assert!(!serialized.contains("started"));
    let keep_at = serialized.find("keep-output").expect("result");
    let call_at = serialized.find("ToolCall").expect("protocol call");
    assert!(call_at < keep_at);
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

#[test]
fn first_terminal_tool_event_wins() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            prompt(0, "run", "do it"),
            completion_with_call(1, "keep"),
            tool_part(
                2,
                "tool:inv-1:finished",
                "keep",
                "cancelled",
                Some(serde_json::json!({"error": "stopped", "status": "cancelled"})),
                Some("inv-1"),
                None,
            ),
            tool_part(
                3,
                "tool:inv-1:finished-dup",
                "keep",
                "completed",
                Some(serde_json::json!("should-not-win")),
                Some("inv-1"),
                None,
            ),
        ],
        Some("run"),
    );
    let serialized = format!("{history:?}");
    assert!(serialized.contains("stopped"));
    assert!(!serialized.contains("should-not-win"));
}

#[test]
fn reads_legacy_job_id_tool_parts() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            prompt(0, "run", "do it"),
            completion_with_call(1, "keep"),
            tool_part(
                2,
                "tool:legacy-job",
                "keep",
                "completed",
                Some(serde_json::json!("legacy-output")),
                None,
                Some("legacy-job"),
            ),
        ],
        Some("run"),
    );
    let serialized = format!("{history:?}");
    assert!(serialized.contains("legacy-output"));
    assert!(serialized.contains("call_id: Some(\"keep\")"));
}

#[test]
fn includes_attachment_paths_not_images_and_openai_reasoning_replay_fields() {
    let state = TranscriptState::default();
    let history = agent_history_from_parts(
        &state,
        &[
            TranscriptPart {
                number: 0,
                source_key: "prompt:0".into(),
                kind: TranscriptPartKind::Prompt,
                run_id: "run".into(),
                created_at: None,
                prompt: Some(TranscriptPromptBody {
                    text: "see this".into(),
                    image_uploads: vec![TranscriptAttachmentMeta {
                        name: "shot.png".into(),
                        media_type: "image/png".into(),
                        size: 12,
                        file_id: Some("file".into()),
                        local_path: Some("/cache/user/blobs/st".into()),
                    }],
                    hidden: None,
                }),
                completion: None,
                tool: None,
            },
            TranscriptPart {
                number: 1,
                source_key: "completion:1".into(),
                kind: TranscriptPartKind::Completion,
                run_id: "run".into(),
                created_at: None,
                prompt: None,
                completion: Some(TranscriptCompletionBody {
                    items: vec![serde_json::json!({
                        "type": "reasoning",
                        "text": "think",
                        "providerMetadata": {
                            "openai": {
                                "itemId": "rs_123",
                                "reasoningEncryptedContent": "enc"
                            }
                        }
                    })],
                }),
                tool: None,
            },
        ],
        None,
    );
    let serialized = format!("{history:?}");
    assert!(!serialized.contains("Image {"));
    assert!(serialized.contains("/cache/user/blobs/st"));
    assert!(serialized.contains("rs_123"));
    assert!(serialized.contains("encrypted"));
    assert!(serialized.contains("enc"));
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

#[test]
fn completed_reasoning_roundtrips_summary_and_one_envelope() {
    let encrypted = "e".repeat(600_000);
    let summary = " first\nsummary \n\nsecond";
    let native_item = serde_json::json!({
        "type": "reasoning",
        "id": "  item\nλ  ",
        "summary": [
            { "type": "summary_text", "text": " first\nsummary " },
            { "type": "summary_text", "text": "" },
            { "type": "summary_text", "text": "second" }
        ],
        "content": [{ "type": "reasoning_text", "text": "  raw\n\0λ  " }],
        "encrypted_content": encrypted,
        "status": "completed",
        "extra": { "data": "  redacted\n\0+/=  " }
    });
    for issuer in ["openai", "anthropic", "openrouter/anthropic"] {
        let AssistantContent::Reasoning(mut original) =
            AssistantContent::Reasoning(Reasoning::new(summary)).with_native(native_item.clone())
        else {
            unreachable!()
        };
        if let Some(native) = original.native.as_mut() {
            native.blob_slot = Some("/encrypted_content".into());
        }
        let mut parts = LiveAssistantParts::default();
        parts.apply_text_delta("reasoning", "s:r".into(), "partial", None, 10);
        let mut metadata = HashMap::new();
        apply_completed_reasoning(&mut parts, &mut metadata, "s", "r", &original);
        metadata.get_mut("reasoning:s:r").unwrap()["reasoningIssuer"] = serde_json::json!(issuer);
        let item = merge_provider_metadata(&parts.parts[0], metadata.get("reasoning:s:r"));
        assert_eq!(item["text"], summary);
        assert_eq!(
            item["providerMetadata"],
            serde_json::json!({
                "openai": {
                    "itemId": "  item\nλ  ",
                    "reasoningEncryptedContent": encrypted
                },
                "reasoningIssuer": issuer
            })
        );

        let stored = reasoning_completion(0, item);
        let stored_json = serde_json::to_string(&stored).unwrap();
        assert!(stored_json.len() < encrypted.len() + 1_000);
        let stored: TranscriptPart = serde_json::from_str(&stored_json).unwrap();
        let state = TranscriptState::default();
        let history = agent_history_from_parts(&state, &[stored], None);
        let reloaded = deserialize_agent_history(history).expect("reloaded durable history");
        let Message::Assistant(message) = &reloaded[0] else {
            panic!("expected assistant message");
        };
        let AssistantContent::Reasoning(restored) = &message.content[0] else {
            panic!("expected reasoning");
        };
        assert_eq!(restored.text, summary);
        if issuer == "openai" {
            assert_eq!(
                restored.native.as_ref().unwrap().item,
                serde_json::json!({
                    "type": "reasoning",
                    "id": "  item\nλ  ",
                    "summary": [{ "type": "summary_text", "text": summary }],
                    "encrypted_content": encrypted
                })
            );
        } else {
            assert!(restored.native.is_none());
        }
        assert_eq!(completed_reasoning_text(restored), summary);
    }
}

#[test]
fn carries_the_first_valid_origin_for_reasoning_only_and_mixed_completions() {
    let origin = Origin::new("openai.responses", "openai", "reasoning-model");
    let origin_json = serde_json::to_value(&origin).unwrap();
    let reasoning = serde_json::json!({
        "type": "reasoning",
        "text": "summary",
        "providerMetadata": {
            "origin": origin_json,
            "openai": { "itemId": "rs_origin", "reasoningEncryptedContent": "opaque" }
        }
    });
    for mixed in [false, true] {
        let mut part = reasoning_completion(0, reasoning.clone());
        if mixed {
            part.completion.as_mut().unwrap().items = vec![
                serde_json::json!({
                    "type": "text", "text": "answer",
                    "providerMetadata": { "origin": { "invalid": true }, "signature": "text-sig" }
                }),
                reasoning.clone(),
                serde_json::json!({
                    "type": "tool-call", "callId": "call_origin", "name": "exec_cmd", "input": {},
                    "providerMetadata": {
                        "origin": Origin::new("openai.responses", "openai", "other-model"),
                        "toolCallAdditionalParams": { "signature": "tool-sig" }
                    }
                }),
            ];
        }
        let state = TranscriptState::default();
        let history = agent_history_from_parts(&state, &[part], None);
        assert_eq!(history[0].contents.len(), if mixed { 3 } else { 1 });
        assert_eq!(history[0].origin.as_ref(), Some(&origin));
        let restored = deserialize_agent_history(history).unwrap();
        let Message::Assistant(message) = &restored[0] else {
            panic!("expected assistant message");
        };
        assert_eq!(message.origin.as_ref(), Some(&origin));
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

#[test]
fn released_text_extras_reload_as_a_native_message() {
    let message = reloaded_assistant(serde_json::json!({
        "type": "text", "text": "answer",
        "providerMetadata": { "openai_responses": {
            "message_id": "msg_item", "phase": "final_answer",
            "annotations": [{"type": "url_citation", "url": "https://example.com"}]
        } }
    }));
    let item = message.content[0].native_item().unwrap();
    assert_eq!(item["id"], "msg_item");
    assert_eq!(item["phase"], "final_answer");
    assert_eq!(item["content"][0]["text"], "answer");
    assert_eq!(
        item["content"][0]["annotations"][0]["url"],
        "https://example.com"
    );
}

#[test]
fn released_reasoning_reloads_verbatim_as_openai() {
    let mut item = serde_json::json!({
        "type": "reasoning",
        "text": "  summary\nλ  ",
        "providerMetadata": {
            "openai": {
                "itemId": "  rs_legacy  ",
                "reasoningEncryptedContent": "  opaque\n+/=  "
            }
        }
    });
    let message = reloaded_assistant(item.clone());
    let AssistantContent::Reasoning(reasoning) = &message.content[0] else {
        panic!("expected reasoning");
    };
    assert_eq!(reasoning.text, "  summary\nλ  ");
    assert_eq!(
        reasoning.native.as_ref().unwrap().item,
        serde_json::json!({
            "type": "reasoning",
            "id": "  rs_legacy  ",
            "summary": [{ "type": "summary_text", "text": "  summary\nλ  " }],
            "encrypted_content": "  opaque\n+/=  "
        })
    );

    item["providerMetadata"]["reasoningIssuer"] = serde_json::json!("anthropic");
    let message = reloaded_assistant(item);
    let AssistantContent::Reasoning(reasoning) = &message.content[0] else {
        panic!("expected reasoning");
    };
    assert_eq!(reasoning.text, "  summary\nλ  ");
    assert!(reasoning.native.is_none());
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
        "text": "visible answer\n\nSources:\n- [A](<https://a.example/>)",
        "providerMetadata": {
            "originalTextBytes": "visible answer".len(),
            "rigNative": { "thought_signature": "text-signature" }
        }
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
fn strips_reasoning_opaque_items_native_data_and_origin() {
    let origin = Origin::new("openai.responses", "openai", "old-model");
    let history = without_reasoning_traces(vec![
        Message::user("keep the request"),
        Message::Assistant(
            AssistantMessage::new(vec![
                AssistantContent::Opaque(Opaque {
                    item: serde_json::json!({ "type": "compaction", "data": "opaque-secret" }),
                    replay: true,
                }),
                AssistantContent::Reasoning(Reasoning::new("")).with_native(serde_json::json!({
                    "type": "reasoning",
                    "id": "rs_old",
                    "encrypted_content": "sgr1.secret"
                })),
            ])
            .with_origin(origin.clone()),
        ),
        Message::Assistant(
            AssistantMessage::new(vec![
                AssistantContent::Opaque(Opaque {
                    item: serde_json::json!({ "type": "compaction", "data": "opaque-secret" }),
                    replay: true,
                }),
                AssistantContent::text("visible answer").with_native(serde_json::json!({
                    "type": "text",
                    "thought_signature": "text-signature"
                })),
                AssistantContent::ToolCall(ToolCall::new(
                    CallId::from_wire("call_keep"),
                    ToolFunction::new(
                        ToolName::new("exec_cmd").expect("tool name"),
                        serde_json::json!({ "cmd": "pwd" }),
                    ),
                ))
                .with_native(serde_json::json!({
                    "signature": "thought-signature",
                    "thought_signature": "nested-signature"
                })),
            ])
            .with_origin(origin),
        ),
    ]);
    let serialized = format!("{history:?}");
    assert!(serialized.contains("keep the request"));
    assert!(serialized.contains("visible answer"));
    assert!(serialized.contains("call_keep"));
    assert!(!serialized.contains("sgr1.secret"));
    assert!(!serialized.contains("rs_old"));
    assert!(!serialized.contains("thought-signature"));
    assert!(!serialized.contains("text-signature"));
    assert!(!serialized.contains("nested-signature"));
    assert!(!serialized.contains("opaque-secret"));
    assert_eq!(history.len(), 2);
    let Message::Assistant(message) = &history[1] else {
        panic!("expected visible assistant message");
    };
    assert!(message.origin.is_none());
    assert_eq!(message.content.len(), 2);
    let AssistantContent::Text(text) = &message.content[0] else {
        panic!("expected visible text");
    };
    assert_eq!(text.text, "visible answer");
    assert!(text.native.is_none());
    let AssistantContent::ToolCall(call) = &message.content[1] else {
        panic!("expected tool call");
    };
    assert_eq!(call.function.arguments["cmd"], "pwd");
    assert!(call.native.is_none());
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
