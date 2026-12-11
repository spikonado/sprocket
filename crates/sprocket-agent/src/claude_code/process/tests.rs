use super::*;
use rmcp::model::ContentBlock;
use tokio::io::{AsyncWriteExt, DuplexStream};

use crate::types::{CompletionProvider, DirectApiPricing, LongContextPricing, UsagePricing};
use crate::usage::UsageSource;

#[test]
fn the_users_claude_settings_stay_out() {
    for key in [
        "ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_USE_BEDROCK",
        "claude_config_dir",
        "MCP_TOOL_TIMEOUT",
    ] {
        assert!(is_inherited_claude_setting(OsStr::new(key)), "{key}");
    }
    assert!(!is_inherited_claude_setting(OsStr::new("PATH")));
}

async fn relay(stdout: &mut DuplexStream, request_id: &str, message: Value) {
    let request = json!({
        "type": "control_request",
        "request_id": request_id,
        "request": { "subtype": "mcp_message", "server_name": MCP_SERVER, "message": message },
    });
    let line = format!("{request}\n");
    stdout.write_all(line.as_bytes()).await.unwrap();
}

async fn response(written: &mut mpsc::UnboundedReceiver<String>) -> Value {
    let line = written.recv().await.expect("a control response");
    let message: Value = serde_json::from_str(&line).unwrap();
    message["response"].clone()
}

#[tokio::test]
async fn sprocket_tools_answer_over_the_control_protocol() {
    let (input, mut written) = mpsc::unbounded_channel();
    let (events, _events) = mpsc::unbounded_channel();
    let calls = Arc::<Mutex<ToolCalls>>::default();
    let tool = Tool::new("exec_cmd", "Run a command", serde_json::Map::new());
    let (mut output, from_server) =
        Output::new(input.downgrade(), events, Arc::clone(&calls), vec![tool]);
    let (mut stdout, claude_stdout) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move { output.run(claude_stdout, from_server).await });

    let initialize = json!({
        "jsonrpc": "2.0",
        "id": 0,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "claude-code", "version": "2.1.0" },
        },
    });
    relay(&mut stdout, "init", initialize).await;
    let reply = response(&mut written).await;
    assert_eq!(reply["request_id"], "init");
    assert_eq!(
        reply["response"]["mcp_response"]["result"]["protocolVersion"],
        "2025-06-18"
    );

    let initialized = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    relay(&mut stdout, "initialized", initialized).await;
    assert_eq!(response(&mut written).await["request_id"], "initialized");

    let call = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "exec_cmd",
            "arguments": { "cmd": "ls" },
            "_meta": { TOOL_USE_ID: "toolu_1" },
        },
    });
    relay(&mut stdout, "call", call).await;
    calls.lock().unwrap().answer(
        "toolu_1",
        CallToolResult::success(vec![ContentBlock::text("Cargo.toml")]),
    );
    let reply = response(&mut written).await;
    assert_eq!(reply["request_id"], "call");
    let result = &reply["response"]["mcp_response"];
    assert_eq!(result["id"], 1);
    assert_eq!(result["result"]["content"][0]["text"], "Cargo.toml");
}

fn test_output() -> (Output, FromServer, mpsc::UnboundedReceiver<Event>) {
    let (input, _) = mpsc::unbounded_channel();
    let (events, receiver) = mpsc::unbounded_channel();
    let tools = vec![Tool::new(
        "lookup_weather",
        "Look up weather",
        serde_json::Map::new(),
    )];
    let (output, from_server) = Output::new(input.downgrade(), events, Arc::default(), tools);
    (output, from_server, receiver)
}

fn send_stream(output: &mut Output, events: impl IntoIterator<Item = Value>) {
    for event in events {
        output
            .handle(json!({ "type": "stream_event", "parent_tool_use_id": null, "event": event }));
    }
}

fn start(id: &str, usage: Value) -> Value {
    json!({ "type": "message_start", "message": { "id": id, "usage": usage, "content": [] } })
}

fn stop(reason: &str, usage: Value) -> Value {
    json!({ "type": "message_delta", "delta": { "stop_reason": reason }, "usage": usage })
}

fn tool(index: usize, id: &str, name: &str) -> [Value; 3] {
    [
        json!({ "type": "content_block_start", "index": index, "content_block": {
            "type": "tool_use", "name": name, "id": id, "input": {}
        } }),
        json!({ "type": "content_block_delta", "index": index, "delta": {
            "type": "input_json_delta", "partial_json": "{\"city\":\"Oslo\"}"
        } }),
        json!({ "type": "content_block_stop", "index": index }),
    ]
}

fn stream_events(events: &mut mpsc::UnboundedReceiver<Event>) -> Vec<Value> {
    std::iter::from_fn(|| events.try_recv().ok())
        .map(|event| match event {
            Event::Stream(event) => event,
            event => panic!("expected a stream event, got {event:?}"),
        })
        .collect()
}

fn usage_source() -> UsageSource {
    UsageSource {
        provider: CompletionProvider::Claude,
        model: "claude-opus-5-5".into(),
        service_tier: "standard".into(),
        pricing: UsagePricing::default(),
    }
}

#[tokio::test]
async fn cli_owned_tools_retry_without_reaching_rig_or_double_counting_usage() {
    let (mut output, _, mut events) = test_output();
    send_stream(
        &mut output,
        [
            start(
                "msg_first",
                json!({"input_tokens": 2, "cache_read_input_tokens": 13, "output_tokens": 1}),
            ),
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": "Checking."}}),
            json!({"type": "content_block_stop", "index": 0}),
        ],
    );
    send_stream(&mut output, tool(1, "unprefixed", "lookup_weather"));
    // Claude emits a per-block assistant record too. It isn't a new API request.
    output.handle(
        json!({"type": "assistant", "message": {"id": "msg_first", "usage": {"output_tokens": 1}}}),
    );
    send_stream(
        &mut output,
        [
            stop(
                "tool_use",
                json!({"input_tokens": 0, "cache_read_input_tokens": null, "output_tokens": 7}),
            ),
            json!({"type": "message_stop"}),
        ],
    );
    assert_eq!(
        stream_events(&mut events)
            .iter()
            .map(|e| e["type"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "message_start",
            "content_block_start",
            "content_block_stop",
            "message_stop"
        ],
    );

    send_stream(
        &mut output,
        [start(
            "msg_retry",
            json!({"input_tokens": 3, "cache_read_input_tokens": 11, "cache_creation_input_tokens": 17}),
        )],
    );
    send_stream(&mut output, tool(0, "missing", "mcp__sprocket__missing"));
    send_stream(
        &mut output,
        tool(1, "external", "mcp__sprocket__lookup_weather"),
    );
    assert!(stream_events(&mut events).is_empty());
    send_stream(
        &mut output,
        [stop(
            "tool_use",
            json!({"input_tokens": 0, "cache_read_input_tokens": 0, "cache_creation_input_tokens": null, "output_tokens": 5}),
        )],
    );
    let frames = stream_events(&mut events);
    let [start, delta, stop, terminal] = frames.as_slice() else {
        panic!("expected one external tool block and its terminal delta: {frames:?}");
    };
    assert_eq!(start["content_block"]["name"], "lookup_weather");
    assert_eq!(start["content_block"]["id"], "external");
    assert_eq!(start["index"], 1);
    assert_eq!(delta["index"], start["index"]);
    assert_eq!(stop["index"], start["index"]);
    assert_eq!(terminal["delta"]["stop_reason"], "tool_use");
    assert_eq!(terminal["usage"]["input_tokens"], 3);
    assert_eq!(terminal["usage"]["cache_read_input_tokens"], 0);
    assert_eq!(terminal["usage"]["cache_creation_input_tokens"], 17);
    assert_eq!(terminal["usage"]["output_tokens"], 5);

    let usage = rig::completion::Usage::new()
        .input_tokens(20)
        .cache_creation_input_tokens(17)
        .output_tokens(5);
    let call = usage_source()
        .call_usage(usage, &terminal["delta"])
        .unwrap();
    assert_eq!(
        (
            call.input_tokens,
            call.cache_read_tokens,
            call.cache_write_tokens,
            call.output_tokens
        ),
        (35, 13, 17, 12)
    );
}

#[tokio::test]
async fn output_limit_continuations_count_once_and_leave_the_next_completion_clean() {
    let (mut output, _, mut events) = test_output();
    send_stream(
        &mut output,
        [start(
            "msg_cut",
            json!({"input_tokens": 10, "output_tokens": 1}),
        )],
    );
    send_stream(
        &mut output,
        tool(0, "abandoned", "mcp__sprocket__lookup_weather"),
    );
    send_stream(
        &mut output,
        [
            stop("max_tokens", json!({"output_tokens": 7})),
            start(
                "msg_continue",
                json!({"input_tokens": 15, "output_tokens": 1}),
            ),
            stop("end_turn", json!({"output_tokens": 4})),
        ],
    );
    let before_result = stream_events(&mut events);
    assert_eq!(before_result.len(), 1);
    assert_eq!(before_result[0]["type"], "message_start");
    output.handle(json!({"type": "result", "is_error": false, "usage": {"input_tokens": 25, "output_tokens": 11}}));
    let Event::Stream(terminal) = events.try_recv().unwrap() else {
        panic!("missing terminal delta")
    };
    assert_eq!(terminal["delta"]["stop_reason"], "end_turn");
    assert_eq!(terminal["usage"]["input_tokens"], 15);
    assert_eq!(terminal["usage"]["output_tokens"], 4);
    assert_eq!(
        terminal["delta"][crate::usage::CLAUDE_INTERNAL_USAGE]["output_tokens"],
        7
    );
    assert!(matches!(events.try_recv().unwrap(), Event::TurnEnd { .. }));

    send_stream(
        &mut output,
        [
            start("msg_next", json!({"input_tokens": 20})),
            stop("end_turn", json!({"output_tokens": 9})),
        ],
    );
    output.handle(json!({"type": "result", "is_error": false}));
    assert!(matches!(events.try_recv().unwrap(), Event::Stream(_)));
    let Event::Stream(terminal) = events.try_recv().unwrap() else {
        panic!("missing terminal delta")
    };
    assert_eq!(terminal["usage"]["output_tokens"], 9);
    assert!(
        terminal["delta"]
            .get(crate::usage::CLAUDE_INTERNAL_USAGE)
            .is_none()
    );
}

#[tokio::test]
async fn a_cli_failure_carries_usage_without_turning_a_cut_short_reply_into_success() {
    for eof in [false, true] {
        let (mut output, from_server, mut events) = test_output();
        send_stream(
            &mut output,
            [
                start(
                    "msg_cut",
                    json!({"input_tokens": 10, "cache_read_input_tokens": 75}),
                ),
                stop("max_tokens", json!({"output_tokens": 7})),
                start(
                    "msg_continue",
                    json!({"input_tokens": 15, "cache_read_input_tokens": 80}),
                ),
                stop("max_tokens", json!({"output_tokens": 4})),
            ],
        );
        assert_eq!(stream_events(&mut events).len(), 1);
        let expected_message = if eof {
            output.run(tokio::io::empty(), from_server).await;
            output.exited("test EOF".to_string());
            "Claude Code stopped unexpectedly: test EOF"
        } else {
            output.handle(json!({"type": "result", "is_error": true, "subtype": "success", "result": "The output limit was reached."}));
            "The output limit was reached."
        };
        let Event::TurnEnd { error } = events.try_recv().unwrap() else {
            panic!("expected the CLI error")
        };
        assert_eq!(error["error"]["message"], expected_message);
        let error = rig::completion::PromptError::Provider(rig::ProviderError::from_provider_body(
            error.to_string(),
        ));
        // Only the final request (95 input tokens) crosses this threshold.
        let source = UsageSource {
            pricing: UsagePricing {
                cache_write_ttl: None,
                direct_api: Some(DirectApiPricing {
                    input: 1.0,
                    cache_read: 0.1,
                    cache_write: Default::default(),
                    output: 1.0,
                    service_tier_multipliers: Default::default(),
                    long_context: Some(LongContextPricing {
                        threshold_input_tokens: 90,
                        input_multiplier: 2.0,
                        output_multiplier: 1.5,
                    }),
                }),
            },
            ..usage_source()
        };
        let call = source.failed_claude_call(&error).unwrap();
        assert_eq!(
            (
                call.input_tokens,
                call.cache_read_tokens,
                call.output_tokens
            ),
            (180, 155, 11)
        );
        assert_eq!(serde_json::to_value(&call).unwrap()["longContext"], true);
    }
}
