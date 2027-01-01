use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::thread;
use std::time::{Duration, Instant};

use futures::StreamExt;
use rig::completion::{CompletionRequest, Message};
use rig::message::{
    AssistantContent, AssistantMessage, CallId, Origin, Reasoning, ToolCall, ToolFunction,
    ToolName, ToolResult, ToolResultContent, UserContent,
};
use rig::providers::openai;
use rig::streaming::{Item, StreamEvent};
use rig::tool::{DynamicTool, ToolOutput};
use rig::wire::{Body, Mode, Operation, Wire};
use serde_json::{Value as JsonValue, json};

use crate::history::agent_history_from_parts;
use crate::openai::stateless_responses_model;
use crate::reasoning::apply_completed_reasoning;
use crate::types::deserialize_agent_history;
use sprocket_transcript::{LiveAssistantPart, LiveAssistantParts, TranscriptPart, TranscriptStore};

const STREAM_ID: &str = "stream";
const ITEM_ID: &str = "rs_gateway";
const ENVELOPE: &str = "gway-envelope-v1";
const DELTA_SUMMARY: &str = "partial";
const DONE_SUMMARY: &str = "full gateway summary";
const TOOL_CALL_ID: &str = "call_1";
const TOOL_NAME: &str = "exec_cmd";
const TEXT: &str = "done.";

fn sse(event: JsonValue) -> String {
    format!("data: {event}\n\n")
}

fn gateway_response(status: &str, output: Vec<JsonValue>) -> JsonValue {
    json!({
        "id": "resp_gateway",
        "object": "response",
        "created_at": 0,
        "status": status,
        "model": "gateway-model",
        "output": output,
        "tools": [],
        "usage": {
            "input_tokens": 1,
            "output_tokens": 1,
            "total_tokens": 2
        }
    })
}

fn responses_wire(request: CompletionRequest) -> JsonValue {
    let wire = openai::responses_api::wire::Responses::new(
        openai::OpenAIConfig::new("test-key"),
        "gateway-model",
    );
    let request = <rig::operation::Completion as Operation>::prepare(request, &wire.describe())
        .expect("prepare native responses request");
    let encoded = wire
        .encode(request, Mode::Unary)
        .expect("native responses request");
    let Body::Bytes(bytes) = encoded.request.into_body() else {
        panic!("Responses uses a JSON body");
    };
    serde_json::from_slice(&bytes).expect("deserialize responses request")
}

fn gateway_sse_body() -> String {
    let empty_reasoning = json!({
        "type": "reasoning",
        "id": ITEM_ID,
        "summary": [],
        "content": [],
        "encrypted_content": "",
        "status": "in_progress"
    });
    let completed_reasoning = json!({
        "type": "reasoning",
        "id": ITEM_ID,
        "summary": [{ "type": "summary_text", "text": DONE_SUMMARY }],
        "encrypted_content": ENVELOPE,
        "status": "completed"
    });
    let function_call = json!({
        "type": "function_call",
        "id": "fc_1",
        "call_id": TOOL_CALL_ID,
        "name": TOOL_NAME,
        "arguments": "{\"cmd\":\"pwd\"}",
        "status": "completed"
    });
    let message = json!({
        "type": "message",
        "id": "msg_1",
        "role": "assistant",
        "status": "completed",
        "content": [{ "type": "output_text", "text": TEXT }]
    });

    [
        sse(json!({
            "type": "response.created",
            "sequence_number": 0,
            "response": gateway_response("in_progress", vec![]),
        })),
        sse(json!({
            "type": "response.output_item.added",
            "item_id": ITEM_ID,
            "output_index": 0,
            "sequence_number": 1,
            "item": empty_reasoning,
        })),
        sse(json!({
            "type": "response.reasoning_summary_text.delta",
            "item_id": ITEM_ID,
            "output_index": 0,
            "summary_index": 0,
            "sequence_number": 2,
            "delta": DELTA_SUMMARY,
        })),
        sse(json!({
            "type": "response.output_item.done",
            "item_id": ITEM_ID,
            "output_index": 0,
            "sequence_number": 3,
            "item": completed_reasoning.clone(),
        })),
        sse(json!({
            "type": "response.output_item.added",
            "item_id": "fc_1",
            "output_index": 1,
            "sequence_number": 4,
            "item": function_call.clone(),
        })),
        sse(json!({
            "type": "response.output_item.done",
            "item_id": "fc_1",
            "output_index": 1,
            "sequence_number": 5,
            "item": function_call.clone(),
        })),
        sse(json!({
            "type": "response.output_text.delta",
            "item_id": "msg_1",
            "output_index": 2,
            "content_index": 0,
            "sequence_number": 6,
            "delta": TEXT,
        })),
        sse(json!({
            "type": "response.completed",
            "sequence_number": 7,
            "response": gateway_response(
                "completed",
                vec![completed_reasoning, function_call, message],
            ),
        })),
    ]
    .concat()
}

fn header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|window| window == b"\r\n\r\n")
}

fn content_length(headers: &str) -> usize {
    headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            (name.eq_ignore_ascii_case("content-length"))
                .then(|| value.trim().parse().ok())
                .flatten()
        })
        .unwrap_or(0)
}

fn read_http_request(stream: &mut TcpStream) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        let read = match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        buf.extend_from_slice(&chunk[..read]);
        let Some(end) = header_end(&buf) else {
            continue;
        };
        let headers = std::str::from_utf8(&buf[..end]).unwrap_or("");
        let body_start = end + 4;
        let needed = body_start + content_length(headers);
        while buf.len() < needed {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => return buf.get(body_start..).unwrap_or_default().to_vec(),
                Ok(read) => buf.extend_from_slice(&chunk[..read]),
            }
        }
        return buf[body_start..needed].to_vec();
    }
    Vec::new()
}

fn spawn_responses_sse(bodies: Vec<String>) -> (String, thread::JoinHandle<Vec<Vec<u8>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("ephemeral listener");
    listener.set_nonblocking(true).expect("nonblocking accept");
    let addr = listener.local_addr().expect("listener address");
    let handle = thread::spawn(move || {
        let mut bodies = bodies.into_iter();
        let mut captured = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut idle_since = None;
        while Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                    captured.push(read_http_request(&mut stream));
                    let sse_body = bodies.next().expect("unexpected completion request");
                    let response = format!(
                        "HTTP/1.1 200 OK\r\n\
                         Content-Type: text/event-stream\r\n\
                         Cache-Control: no-cache\r\n\
                         Connection: close\r\n\
                         Content-Length: {}\r\n\
                         \r\n\
                         {sse_body}",
                        sse_body.len()
                    );
                    let _ = stream.write_all(response.as_bytes());
                    let _ = stream.flush();
                    if bodies.len() == 0 {
                        idle_since = Some(Instant::now());
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if idle_since.is_some_and(|since| since.elapsed() > Duration::from_millis(250))
                    {
                        break;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break,
            }
        }
        captured
    });
    (format!("http://{addr}"), handle)
}

fn live_reasoning_text(parts: &[LiveAssistantPart]) -> Option<&str> {
    parts.iter().find_map(|part| match part {
        LiveAssistantPart::Reasoning { text, .. } => Some(text.as_str()),
        _ => None,
    })
}

#[tokio::test]
async fn post_handoff_reload_preserves_the_live_responses_input_prefix() {
    const SUMMARY: &str = "completed pre-handoff work";
    const CIPHERTEXT: &str = "  encrypted+state/=\n  ";
    let summary = crate::context_handoff::context_summary_text(SUMMARY);
    let native_assistant = Message::Assistant(
        AssistantMessage::new(vec![
            AssistantContent::Reasoning(Reasoning::new(DONE_SUMMARY)).with_native(json!({
                "type": "reasoning",
                "id": ITEM_ID,
                "summary": [{ "type": "summary_text", "text": DONE_SUMMARY }],
                "encrypted_content": CIPHERTEXT,
            })),
            AssistantContent::ToolCall(ToolCall {
                id: CallId::from_wire(TOOL_CALL_ID),
                function: ToolFunction::new(
                    ToolName::new(TOOL_NAME).expect("fixture tool name"),
                    json!({ "cmd": "pwd" }),
                ),
                native: None,
            }),
        ])
        .with_origin(Origin::new("openai.responses", "openai", "gateway-model")),
    );
    let native_tool_result = Message::User {
        content: vec![UserContent::ToolResult(ToolResult {
            call: CallId::from_wire(TOOL_CALL_ID),
            name: ToolName::new(TOOL_NAME).expect("fixture tool name"),
            content: vec![ToolResultContent::text(json!("/workspace").to_string())],
            is_error: false,
        })],
    };
    let live = vec![
        Message::user(summary),
        Message::user("continue after handoff"),
        native_assistant,
        native_tool_result,
    ];
    let parts: Vec<TranscriptPart> = serde_json::from_value(json!([
        {
            "number": 0, "sourceKey": "completion:covered", "kind": "completion",
            "runId": "run",
            "completion": { "items": [
                { "type": "reasoning", "text": "covered reasoning", "providerMetadata": {
                    "openai": { "itemId": "rs_covered", "reasoningEncryptedContent": "covered-ciphertext" }
                } },
                { "type": "tool-call", "callId": "covered-call", "name": TOOL_NAME, "input": {} }
            ] }
        },
        {
            "number": 1, "sourceKey": "tool:covered", "kind": "tool", "runId": "run",
            "tool": { "callId": "covered-call", "name": TOOL_NAME, "output": "covered output", "status": "completed" }
        },
        {
            "number": 2, "sourceKey": "prompt:retained", "kind": "prompt", "runId": "run",
            "prompt": { "text": "continue after handoff", "imageUploads": [] }
        },
        {
            "number": 3, "sourceKey": "completion:retained", "kind": "completion", "runId": "run",
            "completion": { "streamId": STREAM_ID, "items": [
                { "type": "reasoning", "text": DONE_SUMMARY, "providerMetadata": {
                    "openai": { "itemId": ITEM_ID, "reasoningEncryptedContent": CIPHERTEXT },
                    "origin": Origin::new("openai.responses", "openai", "gateway-model")
                } },
                { "type": "tool-call", "callId": TOOL_CALL_ID, "name": TOOL_NAME, "input": { "cmd": "pwd" } }
            ] }
        },
        {
            "number": 4, "sourceKey": "tool:retained", "kind": "tool", "runId": "run",
            "tool": { "callId": TOOL_CALL_ID, "name": TOOL_NAME, "output": "/workspace", "status": "completed" }
        }
    ])).expect("handoff transcript fixture");
    let dir = tempfile::tempdir().expect("handoff replay cache directory");
    let store = TranscriptStore::new(dir.path().to_path_buf());
    store.append_parts("user", "thread", &parts).await.unwrap();
    let reloaded_store = TranscriptStore::new(dir.path().to_path_buf());
    let state = sprocket_transcript::TranscriptState {
        remote_total_parts: 5,
        history_from_number: 2,
        context_summary: Some(SUMMARY.to_string()),
        ..Default::default()
    };
    let loaded = reloaded_store
        .read_parts("user", "thread", &[0, 1, 2, 3, 4])
        .await
        .unwrap();
    let reloaded = deserialize_agent_history(agent_history_from_parts(&state, &loaded, None))
        .expect("reconstructed history");
    let Message::Assistant(assistant) = &reloaded[2] else {
        panic!("retained completion is an assistant turn");
    };
    assert_eq!(
        assistant.origin,
        Some(Origin::new("openai.responses", "openai", "gateway-model"))
    );
    let wire = |history| {
        responses_wire(
            CompletionRequest::new("next request")
                .messages(history)
                .additional_params(json!({"reasoning": {"effort": "medium"}})),
        )
    };
    let live_wire = wire(live);
    let reloaded_wire = wire(reloaded);
    assert_eq!(reloaded_wire["input"], live_wire["input"]);
}

#[tokio::test]
async fn openai_compatible_lifecycle_stream_delivers_text_reasoning_and_tools() {
    for nullable_status in [None, Some(false), Some(true)] {
        assert_openai_compatible_lifecycle_stream(nullable_status).await;
    }
}

async fn assert_openai_compatible_lifecycle_stream(nullable_status: Option<bool>) {
    let fixture: JsonValue =
        serde_json::from_str(include_str!("test_fixtures/response_created_nullable.json")).unwrap();
    let body = gateway_sse_body()
        .lines()
        .map(|line| {
            let Some(data) = line.strip_prefix("data: ") else {
                return format!("{line}\n");
            };
            let mut event: JsonValue = serde_json::from_str(data).unwrap();
            if let Some(response) = event.get_mut("response") {
                response["created_at"] = json!(1791807140.125);
                if let Some(omit_nulls) = nullable_status {
                    let response = response.as_object_mut().unwrap();
                    for (key, value) in fixture["response"].as_object().unwrap() {
                        if value.is_null() {
                            if omit_nulls {
                                response.remove(key);
                            } else {
                                response.insert(key.clone(), JsonValue::Null);
                            }
                        }
                    }
                }
            }
            format!("data: {event}\n")
        })
        .collect::<String>();
    let (base_url, server) = spawn_responses_sse(vec![body]);
    let model = stateless_responses_model(
        openai::OpenAIConfig::new("test-key")
            .with_base_url(&base_url)
            .client(),
        "gateway-model",
    );
    let mut stream = model.stream(CompletionRequest::new("hello")).unwrap();
    let mut text = String::new();
    let mut reasoning = None;
    let mut tool = None;
    while let Some(item) = stream.next().await {
        match item.expect("compatible lifecycle stream item") {
            Item::Event(StreamEvent::Text { text: delta, .. }) => text.push_str(&delta),
            Item::Event(StreamEvent::End {
                content: AssistantContent::Reasoning(completed),
                ..
            }) => reasoning = Some(completed),
            Item::Event(StreamEvent::End {
                content: AssistantContent::ToolCall(completed),
                ..
            }) => tool = Some(completed),
            _ => {}
        }
    }
    assert_eq!(text, TEXT);
    let reasoning = reasoning.unwrap();
    let reasoning = AssistantContent::Reasoning(reasoning);
    assert_eq!(reasoning.native_item().unwrap()["id"], ITEM_ID);
    assert_eq!(tool.unwrap().id.wire(), TOOL_CALL_ID);
    assert_eq!(server.join().unwrap().len(), 1);
}

fn output_items_sse(output: Vec<JsonValue>) -> String {
    output_items_sse_with_status(output, "completed")
}

#[tokio::test]
async fn opus_thinking_keeps_its_raw_text_when_the_summary_is_empty() {
    const THINKING: &str = "391 factors as 17 times 23.";
    let done = json!({
        "type": "reasoning", "id": ITEM_ID, "summary": [],
        "content": [{ "type": "reasoning_text", "text": THINKING }],
        "encrypted_content": ENVELOPE,
    });
    let message = json!({
        "type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
        "content": [{ "type": "output_text", "text": TEXT }],
    });
    let body = [
        json!({ "type": "response.created", "response": gateway_response("in_progress", vec![]) }),
        json!({
            "type": "response.output_item.added", "output_index": 0,
            "item": { "type": "reasoning", "id": ITEM_ID, "summary": [] },
        }),
        json!({
            "type": "response.reasoning_text.delta", "item_id": ITEM_ID,
            "output_index": 0, "content_index": 0, "delta": THINKING,
        }),
        json!({ "type": "response.output_item.done", "output_index": 0, "item": done }),
        json!({ "type": "response.output_item.added", "output_index": 1, "item": message }),
        json!({ "type": "response.output_item.done", "output_index": 1, "item": message }),
        json!({ "type": "response.completed", "response": gateway_response("completed", vec![done.clone(), message.clone()]) }),
    ]
    .into_iter()
    .enumerate()
    .map(|(sequence, mut event)| {
        event["sequence_number"] = json!(sequence);
        sse(event)
    })
    .collect();
    let (base_url, server) = spawn_responses_sse(vec![body]);
    let mut stream = openai::OpenAIConfig::new("test-key")
        .with_base_url(&base_url)
        .client()
        .responses("gateway-model")
        .stream(CompletionRequest::new("hello"))
        .expect("mocked responses stream");

    let mut parts = LiveAssistantParts::default();
    let mut provider_metadata = HashMap::new();
    while let Some(item) = stream.next().await {
        if let Item::Event(StreamEvent::End {
            part,
            content: AssistantContent::Reasoning(reasoning),
        }) = item.expect("stream item")
        {
            apply_completed_reasoning(
                &mut parts,
                &mut provider_metadata,
                STREAM_ID,
                &format!("reasoning:{}", part.index()),
                &reasoning,
            );
        }
    }
    server.join().expect("gateway mock thread");

    assert_eq!(live_reasoning_text(&parts.parts), Some(THINKING));
}

fn output_items_sse_with_status(output: Vec<JsonValue>, status: &str) -> String {
    let mut events = vec![json!({
        "type": "response.created",
        "response": gateway_response("in_progress", vec![]),
    })];
    for (index, item) in output.iter().enumerate() {
        events.push(json!({
            "type": "response.output_item.added",
            "output_index": index,
            "item": item,
        }));
        if item["type"] == "message" {
            events.push(json!({
                "type": "response.output_text.delta",
                "item_id": item["id"],
                "output_index": index,
                "content_index": 0,
                "delta": item["content"][0]["text"],
            }));
        }
        events.push(json!({
            "type": "response.output_item.done",
            "output_index": index,
            "item": item,
        }));
    }
    let mut response = gateway_response(status, output);
    if status == "incomplete" {
        response["incomplete_details"] = json!({ "reason": "max_output_tokens" });
    }
    events.push(json!({
        "type": format!("response.{status}"),
        "response": response,
    }));
    events
        .into_iter()
        .enumerate()
        .map(|(sequence, mut event)| {
            event["sequence_number"] = json!(sequence);
            sse(event)
        })
        .collect()
}

#[tokio::test]
async fn openai_byok_replays_contents_after_a_tool_turn_with_empty_reasoning() {
    let message = |id, text| {
        json!({
            "type": "message",
            "id": id,
            "role": "assistant",
            "status": "completed",
            "content": [{ "type": "output_text", "text": text }],
        })
    };
    let (base_url, server) = spawn_responses_sse(vec![
        output_items_sse(vec![
            json!({
                "type": "reasoning", "id": "rs_empty", "summary": [],
                "status": "completed",
            }),
            message("msg_commentary", "Checking the workspace."),
            json!({
                "type": "reasoning", "id": ITEM_ID, "summary": [],
                "encrypted_content": ENVELOPE, "status": "completed",
            }),
            json!({
                "type": "function_call", "id": "fc_1", "call_id": TOOL_CALL_ID,
                "name": TOOL_NAME, "arguments": "{\"cmd\":\"pwd\"}",
                "status": "completed",
            }),
        ]),
        output_items_sse(vec![message("msg_final", "The workspace is /workspace.")]),
    ]);
    let model = stateless_responses_model(
        openai::OpenAIConfig::new("test-key")
            .with_base_url(&base_url)
            .client(),
        "gateway-model",
    );
    let agent = rig::AgentBuilder::new(model)
        .additional_params(json!({"reasoning": {"effort": "medium"}}))
        .dynamic_tool(DynamicTool::new(
            ToolName::new(TOOL_NAME).expect("fixture tool name"),
            "Read the workspace path",
            json!({ "type": "object", "properties": { "cmd": { "type": "string" } } }),
            |args| {
                Box::pin(async move {
                    assert_eq!(args, json!({ "cmd": "pwd" }));
                    Ok(ToolOutput::text("/workspace"))
                })
            },
        ))
        .build();
    let mut stream = agent
        .prompt("Where is the workspace?")
        .max_turns(2)
        .stream();
    let mut answer = None;
    while let Some(item) = stream.next().await {
        if let rig::agent::MultiTurnStreamItem::FinalResponse(response) = item.unwrap() {
            answer = Some(response.output().to_string());
        }
    }
    assert_eq!(answer.as_deref(), Some("The workspace is /workspace."));

    let requests = server.join().unwrap();
    assert_eq!(requests.len(), 2);
    let requests = requests
        .iter()
        .map(|body| serde_json::from_slice::<JsonValue>(body).unwrap())
        .collect::<Vec<_>>();
    for request in &requests {
        assert_eq!(request["store"], false);
        assert_eq!(request["include"], json!(["reasoning.encrypted_content"]));
    }
    let replay = &requests[1];
    let input = replay["input"].as_array().unwrap();
    assert_eq!(input.len(), 5);
    assert_eq!(input[0]["content"][0]["text"], "Where is the workspace?");
    assert_eq!(input[1]["type"], "message");
    assert_eq!(input[1]["role"], "assistant");
    assert_eq!(input[1]["content"][0]["type"], "output_text");
    assert_eq!(input[1]["content"][0]["text"], "Checking the workspace.");
    assert_eq!(input[2]["type"], "reasoning");
    assert_eq!(input[2]["id"], ITEM_ID);
    assert_eq!(input[2]["encrypted_content"], ENVELOPE);
    assert_eq!(
        input[3],
        json!({
            "type": "function_call", "id": "fc_1", "call_id": TOOL_CALL_ID,
            "name": TOOL_NAME, "arguments": "{\"cmd\":\"pwd\"}", "status": "completed",
        })
    );
    assert_eq!(input[4]["type"], "function_call_output");
    assert_eq!(input[4]["call_id"], TOOL_CALL_ID);
    assert_eq!(input[4]["output"], "/workspace");
}
