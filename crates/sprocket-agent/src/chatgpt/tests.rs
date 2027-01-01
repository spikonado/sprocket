use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures::future::BoxFuture;
use rig::ProviderError;
use rig::completion::{CompletionRequest, Message};
use rig::message::ToolName;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::types::ChatGptAccess;

struct StubCredentials {
    connection: tokio::sync::watch::Sender<Option<String>>,
    calls: AtomicUsize,
    issued_connection: Mutex<String>,
    next: Mutex<Option<Arc<StubCredentials>>>,
}

impl StubCredentials {
    fn connected(connection: &str) -> Arc<Self> {
        let (sender, _) = tokio::sync::watch::channel(Some(connection.to_string()));
        Arc::new(Self {
            connection: sender,
            calls: AtomicUsize::new(0),
            issued_connection: Mutex::new(connection.to_string()),
            next: Mutex::new(None),
        })
    }
}

impl ChatGptCredentials for StubCredentials {
    fn connection(&self) -> tokio::sync::watch::Receiver<Option<String>> {
        self.connection.subscribe()
    }

    fn credential(&self) -> BoxFuture<'_, anyhow::Result<ChatGptAccess>> {
        Box::pin(async move {
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            Ok(ChatGptAccess {
                connection_id: self.issued_connection.lock().unwrap().clone(),
                access_token: format!("token-{call}"),
                expires_at: now_ms() + 60_000,
            })
        })
    }

    fn fallback(
        &self,
        attempted: Vec<String>,
    ) -> BoxFuture<'_, anyhow::Result<Option<Arc<dyn ChatGptCredentials>>>> {
        Box::pin(async move {
            Ok(self.next.lock().unwrap().clone().map(|next| {
                assert!(
                    attempted.is_empty()
                        || attempted.contains(self.connection.borrow().as_ref().unwrap())
                );
                next as Arc<dyn ChatGptCredentials>
            }))
        })
    }
}

#[tokio::test]
async fn connects_to_an_available_account_without_a_selected_session() {
    let credentials = StubCredentials::connected("router");
    credentials.connection.send_replace(None);
    let account = StubCredentials::connected("available");
    *credentials.next.lock().unwrap() = Some(account.clone());

    let client = ChatGptClient::connect(credentials.clone()).await.unwrap();
    credentials
        .connection
        .send_replace(Some("another-account".into()));
    assert_eq!(
        access_token(&client.credentials, &client.connection)
            .await
            .unwrap(),
        "token-0"
    );
    assert_eq!(credentials.calls.load(Ordering::SeqCst), 0);
    assert_eq!(account.calls.load(Ordering::SeqCst), 1);
}

fn stub_client(connection: &str) -> (Arc<StubCredentials>, ChatGptClient) {
    let credentials = StubCredentials::connected(connection);
    let client = ChatGptClient::new(credentials.clone()).unwrap();
    (credentials, client)
}

fn error_response(status: http::StatusCode, body: impl Into<reqwest::Body>) -> reqwest::Response {
    http::Response::builder()
        .status(status)
        .header("x-request-id", "req-test")
        .body(body.into())
        .unwrap()
        .into()
}

#[derive(Clone, Debug, Default)]
struct StubResponseClient {
    http: SiwcHttpClient,
    body: String,
    status: http::StatusCode,
}

impl HttpClientExt for StubResponseClient {
    fn send(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<Response<http_client::LazyBody>>>
    + WasmCompatSend
    + 'static {
        self.http.send(req)
    }

    fn send_multipart(
        &self,
        req: Request<rig::http_client::MultipartForm>,
    ) -> impl Future<Output = http_client::Result<Response<http_client::LazyBody>>>
    + WasmCompatSend
    + 'static {
        self.http.send_multipart(req)
    }

    fn send_streaming(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<http_client::StreamingResponse>> + WasmCompatSend
    {
        let connection = self.http.authorization.as_ref().unwrap().1.clone();
        let response_body = self.body.clone();
        let status = self.status;
        async move {
            assert_eq!(req.uri(), "https://api.openai.com/v1/responses");
            let body: serde_json::Value =
                serde_json::from_slice(&rewrite_request_body(req.body())?).unwrap();
            assert_eq!(body["tools"][0]["type"], "namespace");
            let response = http::Response::builder()
                .status(status)
                .header("x-request-id", "req-stream")
                .body(response_body)
                .unwrap()
                .into();
            if status.is_success() {
                streaming_response(response, connection)
            } else {
                Err(inference_error(response, "test-token").await)
            }
        }
    }
}

fn stub_model(
    status: http::StatusCode,
    body: String,
) -> Model<openai::responses_api::wire::Responses, StubResponseClient> {
    let (credentials, client) = stub_client("connection-1");
    let http = StubResponseClient {
        http: SiwcHttpClient {
            authorization: Some((credentials, Arc::clone(&client.connection))),
            ..Default::default()
        },
        status,
        body,
    };
    Model::new(
        siwc_wire(
            openai::OpenAIConfig::new("test-token").with_instructions("Base instructions."),
            "gpt-6.1-sol",
        ),
        http,
    )
}

async fn first_stream_error(
    model: Model<openai::responses_api::wire::Responses, StubResponseClient>,
) -> ProviderError {
    model
        .stream(test_request(vec![Message::user("hello")]))
        .unwrap()
        .finish()
        .await
        .expect_err("provider error must fail the stream")
}

struct CapturedSiwcRequest {
    body: serde_json::Value,
}

async fn spawn_siwc_sse(
    bodies: Vec<String>,
) -> (String, tokio::task::JoinHandle<Vec<CapturedSiwcRequest>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/v1/responses", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        tokio::time::timeout(Duration::from_secs(10), async move {
            let mut captured = Vec::new();
            for (turn, body) in bodies.into_iter().enumerate() {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut chunk = [0u8; 2048];
                let header_end = loop {
                    let read = stream.read(&mut chunk).await.unwrap();
                    assert!(read > 0, "request ended before its headers");
                    request.extend_from_slice(&chunk[..read]);
                    if let Some(end) = request.windows(4).position(|w| w == b"\r\n\r\n") {
                        break end;
                    }
                    assert!(request.len() < 64 * 1024, "oversized request headers");
                };
                let headers = String::from_utf8(request[..header_end].to_vec()).unwrap();
                let length: usize = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse().expect("request content length"))
                    })
                    .expect("request must have a content length");
                assert!(length < 1024 * 1024, "oversized request body");
                let body_start = header_end + 4;
                while request.len() < body_start + length {
                    let read = stream.read(&mut chunk).await.unwrap();
                    assert!(read > 0, "request ended before its body");
                    request.extend_from_slice(&chunk[..read]);
                }
                captured.push(CapturedSiwcRequest {
                    body: serde_json::from_slice(
                        &zstd::decode_all(&request[body_start..body_start + length]).unwrap(),
                    )
                    .unwrap(),
                });
                let response = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\nx-request-id: req-siwc-{turn}\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
            captured
        })
        .await
        .expect("SIWC test server timed out")
    });
    (endpoint, server)
}

fn siwc_output_sse(response_id: &str, output: Vec<serde_json::Value>) -> String {
    let response = |status, output| {
        json!({
            "id": response_id, "object": "response", "created_at": 0,
            "status": status, "model": "gpt-5.3-codex", "output": output,
            "tools": [],
            "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
        })
    };
    let mut events = vec![json!({
        "type": "response.created", "response": response("in_progress", vec![]),
    })];
    for (index, item) in output.iter().enumerate() {
        events.push(json!({
            "type": "response.output_item.added", "output_index": index, "item": item,
        }));
        if item["type"] == "message" {
            events.push(json!({
                "type": "response.output_text.delta", "output_index": index,
                "item_id": item["id"], "content_index": 0,
                "delta": item["content"][0]["text"],
            }));
        }
        events.push(json!({
            "type": "response.output_item.done", "output_index": index, "item": item,
        }));
    }
    events.push(json!({
        "type": "response.completed", "response": response("completed", output),
    }));
    events
        .into_iter()
        .enumerate()
        .map(|(sequence, mut event)| {
            event["sequence_number"] = json!(sequence);
            format!("data: {event}\n\n")
        })
        .collect()
}

#[tokio::test]
async fn siwc_recovers_a_truncated_turn_without_repeating_committed_tools() {
    let tool = |id: &str| {
        json!({
            "type": "function_call", "id": format!("fc_{id}"), "call_id": id,
            "name": "exec_command", "arguments": "{\"cmd\":\"pwd\"}",
            "status": "completed",
        })
    };
    let partial = siwc_output_sse("resp-partial", vec![tool("call_partial")]);
    let partial = partial
        .lines()
        .filter(|line| !line.contains("response.completed"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n\n";
    let (endpoint, server) = spawn_siwc_sse(vec![
        siwc_output_sse("resp-tool", vec![tool("call_committed")]),
        partial,
        siwc_output_sse(
            "resp-final",
            vec![json!({
                "type": "message", "id": "msg_final", "role": "assistant",
                "status": "completed",
                "content": [{"type": "output_text", "text": "The workspace is /workspace."}],
            })],
        ),
    ])
    .await;
    let (credentials, client) = stub_client("connection-1");
    let model = Model::new(
        siwc_wire(
            transport_auth_config().with_base_url(endpoint.trim_end_matches("/responses")),
            "gpt-6.1-sol",
        ),
        SiwcHttpClient {
            inner: reqwest::Client::builder().no_proxy().build().unwrap(),
            authorization: Some((credentials, Arc::clone(&client.connection))),
            responses_url: endpoint,
            ..Default::default()
        },
    );
    let calls = Arc::new(AtomicUsize::new(0));
    let tool_calls = Arc::clone(&calls);
    let agent = rig::AgentBuilder::new(model)
        .dynamic_tool(rig::tool::DynamicTool::new(
            ToolName::new("exec_command").unwrap(),
            "Read the workspace path",
            json!({"type": "object", "properties": {"cmd": {"type": "string"}}}),
            move |_| {
                let calls = Arc::clone(&tool_calls);
                Box::pin(async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    Ok(rig::tool::ToolOutput::text("/workspace"))
                })
            },
        ))
        .build();
    let mut recovery = crate::stream_recovery::StreamRecovery::default();
    let mut history = vec![];
    let mut prompt = Message::user("Where is the workspace?");
    let answer = 'attempts: loop {
        let mut stream = agent
            .prompt(prompt)
            .history(history)
            .max_turns(3)
            .add_hook(recovery.hook())
            .stream();
        while let Some(item) = stream.next().await {
            match item {
                Ok(rig::agent::MultiTurnStreamItem::FinalResponse(response)) => {
                    break 'attempts response.output().to_string();
                }
                Err(error) => {
                    let (next_history, next_prompt, _) = recovery
                        .resume(&error, crate::types::CompletionProvider::Chatgpt)
                        .unwrap_or_else(|| panic!("truncated turn is recoverable: {error:?}"));
                    drop(stream);
                    history = next_history;
                    prompt = next_prompt;
                    continue 'attempts;
                }
                _ => {}
            }
        }
        panic!("stream ended without a final response");
    };
    assert_eq!(answer, "The workspace is /workspace.");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let requests = server.await.unwrap();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[1].body["input"], requests[2].body["input"]);
    assert!(
        requests[2].body["input"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| {
                item["type"] == "function_call_output" && item["call_id"] == "call_committed"
            })
    );
}

#[tokio::test]
async fn usage_limits_have_actionable_messages_and_preserve_diagnostics() {
    for (code, expected) in [
        (
            "subscription_sharing_usage_limit_exceeded",
            "Your ChatGPT subscription's usage limit for connected apps has been reached. Review your limits at https://chatgpt.com/settings/usage, or switch to another provider.",
        ),
        (
            "subscription_sharing_workplace_individual_usage_limit_exceeded",
            "Your ChatGPT workspace's usage limit has been reached. Ask your workspace admin to raise it, or switch to another provider.",
        ),
    ] {
        assert_usage_limit_message(code, expected).await;
    }
}

async fn assert_usage_limit_message(code: &str, expected: &str) {
    let error = json!({
        "type": "invalid_request_error",
        "code": code,
        "message": "The ChatGPT user has reached their Subscription Sharing usage limit.",
        "param": null,
    });
    for (status, body) in [
        (
            http::StatusCode::BAD_REQUEST,
            json!({"error": error}).to_string(),
        ),
        (
            http::StatusCode::TOO_MANY_REQUESTS,
            json!({"error": error}).to_string(),
        ),
        (
            http::StatusCode::OK,
            format!(
                "data: {}\n\n",
                json!({"type": "error", "error": error, "sequence_number": 2})
            ),
        ),
        (
            http::StatusCode::OK,
            format!(
                "event: response.failed\ndata: {}\n\n",
                json!({
                    "type": "response.failed",
                    "response": {
                        "id": "resp-test",
                        "object": "response",
                        "created_at": 0,
                        "status": "failed",
                        "model": "gpt-6.1-sol",
                        "error": error,
                        "output": [],
                        "tools": [],
                    },
                    "sequence_number": 2,
                })
            ),
        ),
    ] {
        let raw_error = first_stream_error(stub_model(status, body)).await;
        let raw_diagnostic = raw_error.to_string();
        for error in [
            anyhow::Error::new(raw_error.clone()),
            anyhow::Error::new(raw_error.report()),
            anyhow::Error::new(rig::completion::PromptError::from(raw_error.clone())),
            anyhow::Error::new(rig::completion::PromptError::from(raw_error.report())),
        ] {
            let error = crate::provider::user_facing_error(
                error.context("Context handoff failed. Retry to continue the conversation."),
            );
            assert_eq!(error.to_string(), expected);
            assert!(
                error
                    .chain()
                    .any(|cause| cause.to_string() == raw_diagnostic)
            );
        }
    }
}

#[test]
fn other_provider_errors_keep_their_diagnostics() {
    let invalid_key = ProviderError::from_provider_body(
        json!({"error": {"code": "invalid_api_key", "message": "subscription_sharing_usage_limit_exceeded"}})
            .to_string(),
    );
    for error in [
        anyhow::Error::new(invalid_key.clone()),
        anyhow::Error::new(rig::completion::PromptError::from(invalid_key)),
    ] {
        let diagnostic = error.to_string();
        let formatted = crate::provider::user_facing_error(error);
        assert_ne!(
            formatted.to_string(),
            usage_limit_message(SUBSCRIPTION_USAGE_LIMIT_CODE).unwrap()
        );
        assert!(
            formatted
                .chain()
                .any(|cause| cause.to_string() == diagnostic)
        );
    }

    let non_json = ProviderError::from_provider_body("not JSON");
    for error in [
        anyhow::Error::new(non_json.clone()),
        anyhow::Error::new(rig::completion::PromptError::from(non_json)),
    ] {
        let diagnostic = format!("{error:#}");
        assert_eq!(
            format!("{:#}", crate::provider::user_facing_error(error)),
            diagnostic
        );
    }
}

#[tokio::test]
async fn inference_errors_preserve_structured_diagnostics() {
    let response = error_response(
        http::StatusCode::BAD_REQUEST,
        json!({"error": {
            "message": "Missing required parameter: 'tools[0].description'.",
            "code": "missing_required_parameter",
            "param": "tools[0].description"
        }})
        .to_string(),
    );
    let http_client::Error::InvalidStatusCodeWithDetails {
        status,
        body: message,
        ..
    } = inference_error(response, "test-token").await
    else {
        panic!("expected HTTP status and diagnostics");
    };
    assert_eq!(status, http::StatusCode::BAD_REQUEST);
    let error: serde_json::Value = serde_json::from_str(&message).unwrap();
    assert_eq!(error["error"]["code"], "missing_required_parameter");
    assert_eq!(
        error["error"]["message"],
        "Missing required parameter: 'tools[0].description'."
    );
    assert_eq!(
        error["diagnostic"],
        "ChatGPT inference returned HTTP 400 Bad Request. error.message=\"Missing required parameter: 'tools[0].description'.\" error.code=\"missing_required_parameter\" error.param=\"tools[0].description\" request_id=\"req-test\""
    );
}

#[tokio::test]
async fn inference_errors_preserve_direct_admission_details() {
    let response = error_response(
        http::StatusCode::SERVICE_UNAVAILABLE,
        json!({"detail": "Direct routing is unavailable."}).to_string(),
    );
    let http_client::Error::InvalidStatusCodeWithDetails {
        status,
        body: message,
        ..
    } = inference_error(response, "test-token").await
    else {
        panic!("expected HTTP status and diagnostics");
    };
    assert_eq!(status, http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        message,
        "ChatGPT inference returned HTTP 503 Service Unavailable. detail=\"Direct routing is unavailable.\" request_id=\"req-test\""
    );
}

#[tokio::test]
async fn inference_errors_distinguish_transient_failures_from_account_limits() {
    use crate::stream_recovery::is_retryable_failure;
    use crate::types::CompletionProvider;
    use rig::completion::PromptError;

    for (status, body, retryable) in [
        (
            http::StatusCode::SERVICE_UNAVAILABLE,
            json!({"detail": "Direct routing is unavailable."}),
            true,
        ),
        (http::StatusCode::BAD_GATEWAY, json!({}), true),
        (http::StatusCode::REQUEST_TIMEOUT, json!({}), true),
        (
            http::StatusCode::TOO_MANY_REQUESTS,
            json!({"error": {"code": "rate_limit_exceeded"}}),
            true,
        ),
        (
            http::StatusCode::TOO_MANY_REQUESTS,
            json!({"error": {"code": SUBSCRIPTION_USAGE_LIMIT_CODE}}),
            false,
        ),
        (
            http::StatusCode::TOO_MANY_REQUESTS,
            json!({"error": {"code": WORKSPACE_USAGE_LIMIT_CODE}}),
            false,
        ),
        (
            http::StatusCode::TOO_MANY_REQUESTS,
            json!({"error": {"code": "insufficient_quota"}}),
            false,
        ),
        (
            http::StatusCode::PAYMENT_REQUIRED,
            json!({"error": {"code": "insufficient_quota"}}),
            false,
        ),
        (http::StatusCode::UNAUTHORIZED, json!({}), false),
        (http::StatusCode::BAD_REQUEST, json!({}), false),
        (
            http::StatusCode::BAD_REQUEST,
            json!({"error": {"message": "Bad Request"}}),
            true,
        ),
    ] {
        let error = first_stream_error(stub_model(status, body.to_string())).await;
        for error in [
            PromptError::Provider(error.clone()),
            PromptError::Report(error.report()),
        ] {
            assert_eq!(
                is_retryable_failure(&error, CompletionProvider::Chatgpt),
                retryable
            );
        }
    }
}

#[tokio::test]
async fn inference_errors_bound_and_redact_diagnostic_text() {
    let response = http::Response::builder()
        .status(http::StatusCode::UNAUTHORIZED)
        .header("x-request-id", "test-token")
        .body(json!({"detail": format!("Bearer test-token\n{}", "é".repeat(2048))}).to_string())
        .unwrap()
        .into();
    let http_client::Error::InvalidStatusCodeWithDetails {
        body: message,
        headers,
        ..
    } = inference_error(response, "test-token").await
    else {
        panic!("expected HTTP status and diagnostics");
    };
    assert_eq!(headers["x-request-id"], "[redacted]");
    assert!(message.contains("Bearer [redacted]\\n"));
    assert!(message.ends_with("...\" request_id=\"[redacted]\""));
    assert!(message.len() < 2300);
}

#[tokio::test]
async fn inference_errors_keep_status_and_request_id_for_unusable_bodies() {
    let unreadable = reqwest::Body::wrap_stream(futures::stream::iter([Err::<Bytes, _>(
        std::io::Error::other("read failed"),
    )]));
    for (body, reason) in [
        (
            reqwest::Body::from("{not json"),
            "Provider error response was not valid JSON.",
        ),
        (
            reqwest::Body::from(r#"{"unexpected":"private data"}"#),
            "Provider returned an unrecognized error response.",
        ),
        (
            reqwest::Body::from(vec![b' '; ERROR_BODY_LIMIT + 1]),
            "Provider error response was too large.",
        ),
        (unreadable, "Could not read provider error response."),
    ] {
        let response = error_response(http::StatusCode::BAD_GATEWAY, body);
        let http_client::Error::InvalidStatusCodeWithDetails {
            status,
            body: message,
            ..
        } = inference_error(response, "test-token").await
        else {
            panic!("expected HTTP status and diagnostics");
        };
        assert_eq!(status, http::StatusCode::BAD_GATEWAY);
        assert_eq!(
            message,
            format!(
                "ChatGPT inference returned HTTP 502 Bad Gateway. {reason} request_id=\"req-test\""
            )
        );
    }
}

#[tokio::test(start_paused = true)]
async fn inference_errors_keep_diagnostics_when_the_body_stalls() {
    let body =
        reqwest::Body::wrap_stream(futures::stream::pending::<Result<Bytes, std::io::Error>>());
    let response = error_response(http::StatusCode::BAD_GATEWAY, body);
    let http_client::Error::InvalidStatusCodeWithDetails {
        status,
        body: message,
        ..
    } = inference_error(response, "test-token").await
    else {
        panic!("expected HTTP status and diagnostics");
    };
    assert_eq!(status, http::StatusCode::BAD_GATEWAY);
    assert_eq!(
        message,
        "ChatGPT inference returned HTTP 502 Bad Gateway. Reading provider error response timed out. request_id=\"req-test\""
    );
}

#[tokio::test]
async fn requires_a_connected_account_at_run_start() {
    let (sender, _) = tokio::sync::watch::channel::<Option<String>>(None);
    struct Unconnected(tokio::sync::watch::Sender<Option<String>>);
    impl ChatGptCredentials for Unconnected {
        fn connection(&self) -> tokio::sync::watch::Receiver<Option<String>> {
            self.0.subscribe()
        }
        fn credential(&self) -> BoxFuture<'_, anyhow::Result<ChatGptAccess>> {
            Box::pin(async { anyhow::bail!("unreachable") })
        }
    }
    assert!(
        ChatGptClient::connect(Arc::new(Unconnected(sender)))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn connects_single_account_credentials_and_checks_token_expiry() {
    struct SingleAccount {
        credentials: Arc<StubCredentials>,
        expires_at: u64,
    }
    impl ChatGptCredentials for SingleAccount {
        fn connection(&self) -> tokio::sync::watch::Receiver<Option<String>> {
            self.credentials.connection()
        }
        fn credential(&self) -> BoxFuture<'_, anyhow::Result<ChatGptAccess>> {
            Box::pin(async {
                Ok(ChatGptAccess {
                    connection_id: "connection-1".to_string(),
                    access_token: "single-account-token".to_string(),
                    expires_at: self.expires_at,
                })
            })
        }
    }
    for (expires_at, connected) in [(now_ms() + 60_000, true), (now_ms(), false)] {
        let client = ChatGptClient::connect(Arc::new(SingleAccount {
            credentials: StubCredentials::connected("connection-1"),
            expires_at,
        }))
        .await
        .unwrap();
        let token = access_token(&client.credentials, &client.connection).await;
        if connected {
            assert_eq!(token.unwrap(), "single-account-token");
        } else {
            assert!(token.is_err());
        }
    }
}

fn completion_request(
    chat_history: Vec<Message>,
    additional_params: serde_json::Value,
) -> CompletionRequest {
    let mut request = CompletionRequest::new("unused");
    request.chat_history = chat_history.into_iter().map(Arc::new).collect();
    request
        .tools([rig::completion::ToolDefinition::new(
            ToolName::new("exec_command").unwrap(),
            "Run a command",
            json!({
                "type": "object",
                "properties": {"cmd": {"type": "string"}}
            }),
        )])
        .max_tokens(1024)
        .additional_params(additional_params)
}

fn test_request(chat_history: Vec<Message>) -> CompletionRequest {
    completion_request(chat_history, json!({})).reasoning(rig::completion::Effort::High)
}
