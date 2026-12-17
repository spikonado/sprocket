use std::sync::Mutex;

use rig::completion::{Effort, GenerationOptions, ToolDefinition};
use rig::message::ToolName;
use rig::wire::Body;

use super::*;
use crate::provider::native_web_search_params;
use crate::types::CompletionProvider;
use crate::usage::{ModelCallUsage, UsageSource};

#[test]
fn requests_carry_instructions_summarized_thinking_and_claude_safe_tool_schemas() {
    let wire = claude_messages(
        AnthropicConfig::new("key").completion("claude-opus-5-5"),
        "Be brief.",
        Some("1h"),
        None,
    );
    let mut request = CompletionRequest::new("next");
    request.options = GenerationOptions::default().reasoning(Effort::High);
    request.tools.push(Arc::new(ToolDefinition::new(
        ToolName::new("exec").unwrap(),
        "Run a command.",
        json!({
            "type": "object",
            "properties": {"cmd": {"type": "string"}},
            "anyOf": [{"required": ["cmd"]}],
        }),
    )));
    let (encoded, _) = wire.encode(request, Mode::Streaming).unwrap();
    assert_eq!(encoded.request.headers()["x-api-key"], "key");
    let Body::Bytes(bytes) = encoded.request.into_body() else {
        panic!("Messages uses JSON");
    };
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["system"][0]["text"], "Be brief.");
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert_eq!(body["thinking"]["display"], "summarized");
    assert_eq!(body["cache_control"]["ttl"], "1h");
    assert_eq!(body["max_tokens"], 128_000);
    assert_eq!(
        body["tools"][0]["input_schema"],
        json!({
            "type": "object",
            "properties": {"cmd": {"type": "string"}},
            "not": {"not": {"anyOf": [{"required": ["cmd"]}]}},
        })
    );
}

#[test]
fn effort_only_models_get_no_thinking_display() {
    let wire = claude_messages(
        AnthropicConfig::new("key").completion("claude-opus-4-5"),
        "Be brief.",
        None,
        None,
    );
    let mut request = CompletionRequest::new("next");
    request.options = GenerationOptions::default().reasoning(Effort::High);
    let (encoded, _) = wire.encode(request, Mode::Streaming).unwrap();
    let Body::Bytes(bytes) = encoded.request.into_body() else {
        panic!("Messages uses JSON");
    };
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body.get("thinking"), None);
    assert_eq!(body["output_config"]["effort"], "high");
}

#[test]
fn vertex_requests_name_the_model_and_version_where_vertex_reads_them() {
    let mut config = AnthropicConfig::new("").with_version(VERTEX_ANTHROPIC_VERSION);
    config.addressing = Addressing::Url;
    let models_url = "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/anthropic/models";
    let wire = claude_messages(
        config.completion("claude-opus-5-5"),
        "Be brief.",
        Some("1h"),
        Some(models_url.to_string()),
    );
    let (encoded, _) = wire
        .encode(CompletionRequest::new("next"), Mode::Streaming)
        .unwrap();
    assert_eq!(
        encoded.request.uri().to_string(),
        format!("{models_url}/claude-opus-5-5:streamRawPredict")
    );
    assert!(!encoded.request.headers().contains_key("x-api-key"));
    let Body::Bytes(bytes) = encoded.request.into_body() else {
        panic!("Messages uses JSON");
    };
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["anthropic_version"], VERTEX_ANTHROPIC_VERSION);
    assert_eq!(body.get("model"), None);
    assert_eq!(body["stream"], true);
    assert_eq!(body["cache_control"]["ttl"], "1h");
}

async fn search_model(responses: Vec<String>) -> (DynModel<Completion>, Arc<Mutex<Vec<Value>>>) {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let captured = requests.clone();
    let app = axum::Router::new().route(
        "/v1/messages",
        axum::routing::post(move |axum::Json(body): axum::Json<Value>| async move {
            let mut requests = captured.lock().unwrap();
            let response = responses[requests.len()].clone();
            let mime = if body["stream"] == true {
                "text/event-stream"
            } else {
                "application/json"
            };
            requests.push(body);
            ([(http::header::CONTENT_TYPE, mime)], response)
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let wire = AnthropicConfig::new("key")
        .with_base_url(url)
        .completion("claude-opus-5-5");
    (messages_model(wire, "Be brief.", Some("1h")), requests)
}

fn search_request() -> CompletionRequest {
    let mut request = CompletionRequest::new("Search for SPICE");
    request.additional_params =
        native_web_search_params(CompletionProvider::Anthropic, "anthropic").map(Value::Object);
    request
}

fn billable_usage(reply: &rig::completion::CompletionResponse) -> ModelCallUsage {
    UsageSource {
        provider: CompletionProvider::Anthropic,
        model: "claude-opus-5-5".into(),
        service_tier: "standard".into(),
        pricing: Default::default(),
    }
    .call_usage(reply.usage, &reply.raw)
    .unwrap()
}

fn segment(text: &str, extra: &[Value], reason: &str) -> String {
    let mut events = vec![
        json!({"type":"message_start", "message":{"role":"assistant", "content":[], "usage":{"input_tokens":text.len()}}}),
        json!({"type":"content_block_start", "index":0, "content_block":{"type":"text", "text":""}}),
        json!({"type":"content_block_delta", "index":0, "delta":{"type":"text_delta", "text":text}}),
        json!({"type":"content_block_stop", "index":0}),
    ];
    events.extend_from_slice(extra);
    events.push(json!({"type":"message_delta", "delta":{"stop_reason":reason}, "usage":{"output_tokens":1}}));
    events
        .into_iter()
        .map(|event| format!("data: {event}\n\n"))
        .collect()
}

#[tokio::test]
async fn paused_search_replays_raw_blocks_and_streams_through_the_real_stop() {
    let result = json!({
        "type":"web_search_tool_result", "tool_use_id":"srv_1",
        "content":[{"type":"web_search_result", "encrypted_content":"opaque", "title":"SPICE"}]
    });
    let search = [
        json!({"type":"content_block_start", "index":1, "content_block":{"type":"server_tool_use", "id":"srv_1", "name":"web_search", "input":{}}}),
        json!({"type":"content_block_delta", "index":1, "delta":{"type":"input_json_delta", "partial_json":"{\"query\":"}}),
        json!({"type":"content_block_delta", "index":1, "delta":{"type":"input_json_delta", "partial_json":"\"SPICE\"}"}}),
        json!({"type":"content_block_stop", "index":1}),
        json!({"type":"content_block_start", "index":2, "content_block":result}),
        json!({"type":"content_block_stop", "index":2}),
        json!({"type":"message_delta", "delta":{}, "usage":{
            "input_tokens":11, "cache_read_input_tokens":20, "cache_creation_input_tokens":4,
            "output_tokens":1, "output_tokens_details":{"thinking_tokens":1}
        }}),
    ];
    let (model, requests) = search_model(vec![
        segment("Searching. ", &search, "pause_turn"),
        segment("Checking. ", &[], "pause_turn"),
        segment("Found it.", &[], "end_turn"),
    ])
    .await;
    let stream = model.stream(search_request()).unwrap();
    let reply = stream.finish().await.unwrap();
    assert_eq!(reply.text(), "Searching. Checking. Found it.");
    assert_eq!(reply.raw["stop_reason"], "end_turn");
    assert_eq!(reply.usage.input_tokens, Some(9));
    assert_eq!(reply.usage.total_tokens, Some(10));
    let billed = billable_usage(&reply);
    assert_eq!(billed.input_tokens, 54);
    assert_eq!(billed.cache_read_tokens, 20);
    assert_eq!(billed.cache_write_tokens, 4);
    assert_eq!(billed.output_tokens, 3);
    assert_eq!(billed.reasoning_tokens, 1);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    let mut expected = requests[0].clone();
    assert_eq!(expected["messages"][0]["role"], "user");
    let blocks = [
        json!([
            {"type":"text", "text":"Searching. "},
            {"type":"server_tool_use", "id":"srv_1", "name":"web_search", "input":{"query":"SPICE"}},
            result
        ]),
        json!([{"type":"text", "text":"Checking. "}]),
    ];
    for (request, content) in requests[1..].iter().zip(blocks) {
        expected["messages"]
            .as_array_mut()
            .unwrap()
            .push(json!({"role":"assistant", "content":content}));
        assert_eq!(request, &expected);
    }
}

#[tokio::test]
async fn unary_pause_resumes_the_container_and_returns_the_final_document() {
    let content = json!([{"type":"thinking", "thinking":"Checking", "signature":"signed"}]);
    let paused = json!({
        "type":"message", "stop_reason":"pause_turn", "content":content,
        "container":{"id":"ctr_1"}, "usage":{"input_tokens":10, "output_tokens":2}
    });
    let done = json!({
        "type":"message", "stop_reason":"end_turn", "content":[{"type":"text", "text":"Done"}],
        "usage":{"input_tokens":12, "cache_read_input_tokens":8, "output_tokens":3}
    });
    let (model, requests) = search_model(vec![paused.to_string(), done.to_string()]).await;
    let reply = model.call(search_request()).await.unwrap();
    assert_eq!(reply.raw["content"], done["content"]);
    assert_eq!(reply.usage.total_tokens, Some(23));
    let billed = billable_usage(&reply);
    assert_eq!(billed.input_tokens, 30);
    assert_eq!(billed.output_tokens, 5);
    assert_eq!(billed.cache_read_tokens, 8);
    let requests = requests.lock().unwrap();
    assert_eq!(requests[1]["container"], "ctr_1");
    assert_eq!(requests[1]["messages"][1]["content"], content);
}

#[tokio::test]
async fn persistent_pause_fails_instead_of_completing_or_retrying_forever() {
    let attempts = 1 + continuation::MAX_CONTINUATIONS;
    let (model, requests) =
        search_model(vec![segment("Working", &[], "pause_turn"); attempts]).await;
    let stream = model.stream(search_request()).unwrap();
    let error = stream.finish().await.unwrap_err();
    assert!(error.to_string().contains("pause_turn"), "{error}");
    assert!(!error.is_retryable());
    assert_eq!(requests.lock().unwrap().len(), attempts);
}
