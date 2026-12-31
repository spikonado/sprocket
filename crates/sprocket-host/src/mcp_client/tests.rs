use super::*;

use std::sync::Mutex;

use serde_json::json;
use sprocket_agent::services::ServicePrompt;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};

use crate::integration::Software;

struct NoUi;

impl ServiceApproval for NoUi {
    fn choose<'a>(&'a self, _: ServicePrompt) -> BoxFuture<'a, anyhow::Result<Option<String>>> {
        Box::pin(async { anyhow::bail!("No approval UI") })
    }
}

struct Wire {
    stream: BufReader<DuplexStream>,
    subscription_id: Option<Value>,
}

#[tokio::test]
async fn uninstall_stops_all_local_mcp_processes_before_removing_software() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let installed = directory
        .path()
        .join("tools/convex/1.0.0/node_modules/convex/bin/main.js");
    std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
    std::fs::write(&installed, "installed CLI").unwrap();
    let mut processes = Vec::new();
    for _ in 0..2 {
        #[cfg(unix)]
        let mut command = tokio::process::Command::new("sh");
        #[cfg(unix)]
        command.args(["-c", "exec sleep 300"]);
        #[cfg(windows)]
        let mut command = tokio::process::Command::new("cmd.exe");
        #[cfg(windows)]
        command.args(["/C", "ping -n 300 127.0.0.1 > nul"]);
        let (process, _transport) = spawn_process(command).unwrap();
        let process = Arc::new(tokio::sync::Mutex::new(process));
        host.local_mcp_processes
            .lock("built-in:local:convex")
            .await
            .register(&process);
        processes.push(process);
    }

    host.uninstall_integration("convex").await.unwrap();

    for process in processes {
        assert!(process.lock().await.child.try_wait().unwrap().is_some());
    }
    assert!(!installed.exists());
    assert!(!host.convex_integration.ready().await);
}

#[tokio::test(start_paused = true)]
async fn stdio_connect_times_out_waiting_for_the_process_gate() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let server = host.mcp.get("built-in:local:solidcraft").unwrap();
    let _gate = host.local_mcp_processes.lock(&server.connector.id).await;
    let connect = McpClient::connect(&host, &server);
    tokio::pin!(connect);
    assert!(matches!(
        futures::poll!(&mut connect),
        std::task::Poll::Pending
    ));
    tokio::time::advance(REQUEST_TIMEOUT).await;
    let error = match connect.await {
        Ok(_) => panic!("connect succeeded while the process gate was held"),
        Err(error) => error,
    };
    let message = error.to_string();
    assert!(
        message.contains("process gate"),
        "expected a process-gate timeout, got {message}"
    );
    assert!(
        !message.contains("did not connect"),
        "handshake timeout should not start until the process gate is free: {message}"
    );
}

impl Wire {
    async fn read(&mut self) -> Value {
        let mut line = String::new();
        tokio::time::timeout(Duration::from_secs(5), self.stream.read_line(&mut line))
            .await
            .unwrap()
            .unwrap();
        serde_json::from_str(&line).unwrap()
    }

    async fn send(&mut self, message: Value) {
        let mut bytes = serde_json::to_vec(&message).unwrap();
        bytes.push(b'\n');
        self.stream.get_mut().write_all(&bytes).await.unwrap();
    }

    async fn reply(&mut self, request: &Value, result: Value) {
        self.send(json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }))
            .await;
    }

    async fn handshake(stream: DuplexStream, legacy: bool) -> Self {
        let mut wire = Self {
            stream: BufReader::new(stream),
            subscription_id: None,
        };
        let request = wire.read().await;
        assert_eq!(request["method"], "server/discover");
        if legacy {
            wire.send(json!({
                "jsonrpc": "2.0", "id": request["id"],
                "error": { "code": -32601, "message": "Method not found" }
            }))
            .await;
            let request = wire.read().await;
            assert_eq!(request["method"], "initialize");
            assert_eq!(request["params"]["protocolVersion"], "2025-11-25");
            wire.reply(&request, json!({
                "protocolVersion": "2025-11-25", "capabilities": { "tools": { "listChanged": true } },
                "serverInfo": { "name": "fixture", "version": "1" }
            })).await;
            assert_eq!(wire.read().await["method"], "notifications/initialized");
        } else {
            wire.reply(
                &request,
                json!({
                    "resultType": "complete", "supportedVersions": ["2026-07-28"],
                    "capabilities": { "tools": { "listChanged": true } }, "ttlMs": 0, "cacheScope": "private"
                }),
            )
            .await;
            let request = wire.read().await;
            assert_eq!(request["method"], "subscriptions/listen");
            assert_eq!(request["params"]["notifications"]["toolsListChanged"], true);
            wire.subscription_id = Some(request["id"].clone());
            wire.send(json!({
                "jsonrpc": "2.0", "method": "notifications/subscriptions/acknowledged",
                "params": {
                    "_meta": { "io.modelcontextprotocol/subscriptionId": request["id"] },
                    "notifications": request["params"]["notifications"]
                }
            }))
            .await;
        }
        wire
    }
}

#[tokio::test]
async fn tools_are_paginated_cached_and_refreshed_after_list_changed() {
    for legacy in [true, false] {
        tools_cache_case(legacy).await;
    }
}

async fn tools_cache_case(legacy: bool) {
    let (transport, stream) = tokio::io::duplex(8192);
    let server = tokio::spawn(async move {
        let mut wire = Wire::handshake(stream, legacy).await;
        for (name, cursor) in [("first", Some("page2")), ("second", None)] {
            let request = wire.read().await;
            assert_eq!(request["method"], "tools/list");
            if name == "second" {
                assert_eq!(request["params"]["cursor"], "page2");
            }
            wire.reply(
                &request,
                json!({
                    "tools": [{ "name": name, "inputSchema": { "type": "object" } }],
                    "nextCursor": cursor
                }),
            )
            .await;
        }
        let request = wire.read().await;
        assert_eq!(request["method"], "tools/call");
        let mut notification =
            json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed" });
        if let Some(id) = &wire.subscription_id {
            notification["params"] =
                json!({ "_meta": { "io.modelcontextprotocol/subscriptionId": id } });
        }
        wire.send(notification).await;
        wire.send(json!({ "jsonrpc": "2.0", "id": "barrier", "method": "ping" }))
            .await;
        assert_eq!(wire.read().await["id"], "barrier");
        wire.reply(&request, json!({ "content": [] })).await;
        let request = wire.read().await;
        assert_eq!(request["method"], "tools/list");
        wire.reply(
            &request,
            json!({
                "tools": [{ "name": "updated", "inputSchema": { "type": "object" } }]
            }),
        )
        .await;
    });
    let client = McpClient::serve(transport, None, Handler::Standard)
        .await
        .unwrap();
    assert!(!client.is_closed());
    assert_eq!(client.tools().await.unwrap().len(), 2);
    assert_eq!(client.tools().await.unwrap().len(), 2);
    client
        .call("refresh", JsonObject::new(), &NoUi)
        .await
        .unwrap();
    assert_eq!(client.tools().await.unwrap()[0].name, "updated");
    server.await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !client.is_closed() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn call_returns_the_result_without_server_meta() {
    let (transport, stream) = tokio::io::duplex(8192);
    let server = tokio::spawn(async move {
        let mut wire = Wire::handshake(stream, false).await;
        let request = wire.read().await;
        assert_eq!(request["method"], "tools/call");
        assert_eq!(request["params"]["arguments"], json!({ "value": 42 }));
        assert_eq!(
            request["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"],
            "2026-07-28"
        );
        wire.reply(
            &request,
            json!({
                "content": [{ "type": "text", "text": "Saved" }],
                "structuredContent": { "saved": true }, "isError": false,
                "_meta": { "private": "must not reach the agent" }
            }),
        )
        .await;
    });
    let client = McpClient::serve(transport, None, Handler::Standard)
        .await
        .unwrap();
    let result = client
        .call(
            "save",
            json!({ "value": 42 }).as_object().unwrap().clone(),
            &NoUi,
        )
        .await
        .unwrap();
    assert_eq!(
        result,
        json!({
            "content": [{ "type": "text", "text": "Saved" }],
            "structuredContent": { "saved": true }, "isError": false
        })
    );
    server.await.unwrap();
}

fn approval_form() -> Value {
    json!({
        "resultType": "input_required", "requestState": "{ \"binding\": 1 }",
        "inputRequests": {"review": {"method": "elicitation/create", "params": {
            "mode": "form", "message": "**To:** sam@example.com",
            "requestedSchema": {
                "type": "object", "required": ["approval_choice"],
                "properties": {"approval_choice": {
                    "type": "string", "title": "Send?",
                    "enum": ["ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "DENY_ONCE"],
                    "enumNames": ["Once", "Always for Sam", "No"]
                }}
            }
        }}}
    })
}

struct Answer(Option<&'static str>);

impl ServiceApproval for Answer {
    fn choose<'a>(
        &'a self,
        prompt: ServicePrompt,
    ) -> BoxFuture<'a, anyhow::Result<Option<String>>> {
        assert_eq!(prompt.title, "Send?");
        assert_eq!(prompt.message, "**To:** sam@example.com");
        assert_eq!(
            prompt.choices,
            [
                ("ALLOW_ONCE".into(), "Once".into()),
                ("ALLOW_AUDIENCE_ALWAYS".into(), "Always for Sam".into()),
                ("DENY_ONCE".into(), "No".into()),
            ]
        );
        Box::pin(async { Ok(self.0.map(str::to_owned)) })
    }
}

#[test]
fn form_capability_requires_the_matching_builtin_and_exact_endpoint() {
    let gmail = "https://gmailmcp.googleapis.com/mcp/v1";
    let calendar = "https://calendarmcp.googleapis.com/mcp/v1";
    let chat = "https://chatmcp.googleapis.com/mcp/v1";
    let people = "https://people.googleapis.com/mcp/v1";
    let docs = "https://docsmcp.googleapis.com/mcp/v1";
    let drive = "https://drivemcp.googleapis.com/mcp/v1";
    let sheets = "https://sheetsmcp.googleapis.com/mcp/v1";
    let slides = "https://slidesmcp.googleapis.com/mcp/v1";
    let tasks = "https://tasksmcp.googleapis.com/mcp/v1";
    for (id, url, enabled) in [
        ("built-in:gmail", gmail, true),
        ("built-in:google-calendar", calendar, true),
        ("built-in:google-chat", chat, true),
        ("built-in:google-contacts", people, false),
        ("built-in:google-docs", docs, true),
        ("built-in:google-drive", drive, true),
        ("built-in:google-sheets", sheets, true),
        ("built-in:google-slides", slides, true),
        ("built-in:google-tasks", tasks, true),
        ("built-in:google-docs", drive, false),
        ("custom:gmail", gmail, false),
        ("built-in:gmail", calendar, false),
        (
            "built-in:gmail",
            "https://gmailmcp.googleapis.com/mcp/v1self",
            false,
        ),
        (
            "built-in:google-calendar",
            "https://calendarmcp.googleapis.com/mcp/v1?x",
            false,
        ),
    ] {
        assert_eq!(
            Handler::remote(id, url)
                .get_info()
                .capabilities
                .elicitation
                .is_some(),
            enabled
        );
    }
}

async fn workspace_client() -> (McpClient, Wire) {
    let (transport, stream) = tokio::io::duplex(8192);
    let mut wire = Wire {
        stream: BufReader::new(stream),
        subscription_id: None,
    };
    let (client, ()) = tokio::join!(
        McpClient::serve(transport, None, Handler::Workspace),
        async {
            let request = wire.read().await;
            assert_eq!(request["method"], "server/discover");
            wire.reply(
                &request,
                json!({
                    "resultType": "complete", "supportedVersions": ["2026-07-28"],
                    "capabilities": {"tools": {}}, "ttlMs": 0, "cacheScope": "private"
                }),
            )
            .await;
        }
    );
    (client.unwrap(), wire)
}

#[tokio::test]
async fn workspace_replays_the_bound_call_with_only_the_users_choice() {
    let (client, mut wire) = workspace_client().await;
    for choice in [Some("ALLOW_AUDIENCE_ALWAYS"), Some("DENY_ONCE"), None] {
        let denied = choice != Some("ALLOW_AUDIENCE_ALWAYS");
        let answer = Answer(choice);
        let (result, ()) = tokio::join!(
            client.call(
                "send_message",
                rmcp::object!({"to":"sam@example.com"}),
                &answer
            ),
            async {
                let first = wire.read().await;
                assert_eq!(first["method"], "tools/call");
                assert!(first["params"].get("inputResponses").is_none());
                wire.reply(&first, approval_form()).await;
                let retry = wire.read().await;
                for request in [&first, &retry] {
                    let meta = &request["params"]["_meta"];
                    assert_eq!(
                        meta["io.modelcontextprotocol/clientCapabilities"]["elicitation"],
                        json!({"form":{}})
                    );
                    assert_eq!(
                        meta["io.modelcontextprotocol/protocolVersion"],
                        "2026-07-28"
                    );
                    assert_eq!(
                        meta["io.modelcontextprotocol/clientInfo"]["name"],
                        "sprocket"
                    );
                }
                assert_eq!(retry["params"]["name"], "send_message");
                assert_eq!(retry["params"]["arguments"], first["params"]["arguments"]);
                assert_eq!(
                    retry["params"]["requestState"],
                    approval_form()["requestState"]
                );
                let response = match choice {
                    Some(code) => json!({"action":"accept", "content":{"approval_choice":code}}),
                    None => json!({"action":"decline"}),
                };
                assert_eq!(
                    retry["params"]["inputResponses"],
                    json!({"review":response})
                );
                wire.reply(
                    &retry,
                    json!({"resultType":"complete", "content":[], "isError":denied}),
                )
                .await;
            }
        );
        assert_eq!(result.unwrap()["isError"], denied);
    }
}

#[tokio::test]
async fn workspace_rejects_missing_ui_unoffered_choices_and_unsupported_input() {
    let (client, mut wire) = workspace_client().await;
    let mut malformed = approval_form();
    malformed["inputRequests"]["review"]["params"]["requestedSchema"]["properties"]["approval_choice"]
        ["enumNames"] = json!(["Allow"]);
    let mut roots = approval_form();
    roots["inputRequests"]["review"] = json!({"method":"roots/list"});
    for (input, approval, error) in [
        (
            approval_form(),
            &NoUi as &dyn ServiceApproval,
            "No approval UI",
        ),
        (
            approval_form(),
            &Answer(Some("ALLOW_TOOL_ALWAYS")),
            "Invalid Google Workspace approval choice",
        ),
        (
            malformed,
            &NoUi,
            "Unsupported Google Workspace approval form",
        ),
        (roots, &NoUi, "Unsupported Google Workspace input request"),
    ] {
        let (result, ()) = tokio::join!(
            tokio::time::timeout(
                Duration::from_secs(5),
                client.call("send_message", JsonObject::new(), approval)
            ),
            async {
                let request = wire.read().await;
                wire.reply(&request, input).await;
            }
        );
        assert_eq!(result.unwrap().unwrap_err().to_string(), error);
    }
}

#[tokio::test(start_paused = true)]
async fn tools_returns_an_error_when_the_connected_server_stops_responding() {
    let (transport, stream) = tokio::io::duplex(8192);
    let (requested_tx, requested_rx) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let mut wire = Wire::handshake(stream, true).await;
        assert_eq!(wire.read().await["method"], "tools/list");
        requested_tx.send(()).unwrap();
        std::future::pending::<()>().await;
        drop(wire);
    });
    let client = McpClient::serve(transport, None, Handler::Standard)
        .await
        .unwrap();
    let tools = tokio::spawn(async move { client.tools().await });
    requested_rx.await.unwrap();
    tokio::time::advance(REQUEST_TIMEOUT).await;
    let error = tools.await.unwrap().unwrap_err();
    assert!(error.to_string().contains("did not list its tools"));
    server.abort();
}

#[tokio::test]
async fn http_client_returns_redirects_instead_of_forwarding_secret_headers() {
    use axum::http::StatusCode;
    use axum::response::Redirect;
    use axum::routing::get;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            axum::Router::new().route(
                "/",
                get(|| async { Redirect::temporary("https://example.com/mcp") }),
            ),
        )
        .await
        .unwrap();
    });
    let (issue, issued) = credential_issuer(vec![("token", None)]);
    let client = RemoteHttpClient::new(issue).await.unwrap();
    let response = client
        .send(client.client.get(format!("http://{address}/")))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(*issued.lock().unwrap(), [false]);
    server.abort();
}

fn credential_issuer(
    credentials: Vec<(&str, Option<f64>)>,
) -> (IssueCredential, Arc<Mutex<Vec<bool>>>) {
    let credentials: Vec<_> = credentials
        .into_iter()
        .map(|(token, expires_at)| IssuedCredential {
            headers: HashMap::from([("authorization".into(), format!("Bearer {token}"))]),
            expires_at,
        })
        .collect();
    let credentials = Arc::new(Mutex::new(std::collections::VecDeque::from(credentials)));
    let issued = Arc::new(Mutex::new(Vec::new()));
    let issue: IssueCredential = Arc::new({
        let issued = issued.clone();
        move |force_refresh| {
            issued.lock().unwrap().push(force_refresh);
            let credential = credentials
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected credential refresh");
            Box::pin(std::future::ready(Ok(credential)))
        }
    });
    (issue, issued)
}

async fn http_fixture(app: axum::Router) -> (Arc<str>, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap()).into();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    (url, server)
}

fn ping_message() -> ClientJsonRpcMessage {
    serde_json::from_value(json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" })).unwrap()
}

#[tokio::test]
async fn remote_servers_list_tools_over_sse_without_optional_subscriptions() {
    for legacy in [true, false] {
        remote_sse_tools_case(legacy).await;
    }
}

async fn remote_sse_tools_case(legacy: bool) {
    use axum::{Json, body::Body, http::StatusCode, response::Response, routing::post};

    let methods = Arc::new(Mutex::new(Vec::new()));
    let app = axum::Router::new().route(
        "/",
        post({
            let methods = methods.clone();
            move |Json(request): Json<Value>| {
                let methods = methods.clone();
                async move {
                    let method = request["method"].as_str().unwrap();
                    methods.lock().unwrap().push(method.to_owned());
                    let response = match method {
                        "server/discover" if legacy => json!({
                            "jsonrpc": "2.0", "id": request["id"],
                            "error": { "code": -32601, "message": "Method not found" }
                        }),
                        "server/discover" => json!({
                            "jsonrpc": "2.0", "id": request["id"], "result": {
                                "resultType": "complete", "supportedVersions": ["2026-07-28"],
                                "capabilities": { "tools": { "listChanged": true } },
                                "ttlMs": 0, "cacheScope": "private"
                            }
                        }),
                        "initialize" => json!({
                            "jsonrpc": "2.0", "id": request["id"], "result": {
                                "protocolVersion": "2025-11-25", "capabilities": { "tools": { "listChanged": true } },
                                "serverInfo": { "name": "legacy-sse", "version": "1" }
                            }
                        }),
                        "notifications/initialized" => {
                            return Response::builder()
                                .status(StatusCode::ACCEPTED)
                                .body(Body::empty())
                                .unwrap();
                        }
                        "subscriptions/listen" => json!({
                            "jsonrpc": "2.0", "id": request["id"],
                            "error": { "code": -32601, "message": "Method not found" }
                        }),
                        "tools/list" => {
                            if !legacy {
                                assert_eq!(
                                    request["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"],
                                    "2026-07-28"
                                );
                            }
                            json!({
                                "jsonrpc": "2.0", "id": request["id"], "result": {
                                    "tools": [{ "name": "read_wiki", "inputSchema": { "type": "object" } }]
                                }
                            })
                        }
                        _ => panic!("unexpected MCP request: {request}"),
                    };
                    Response::builder()
                        .header("content-type", "text/event-stream")
                        .body(Body::from(format!("event: message\ndata: {response}\n\n")))
                        .unwrap()
                }
            }
        }),
    );
    let (url, server) = http_fixture(app).await;
    let (issue, _) = credential_issuer(vec![("token", None)]);
    let transport = StreamableHttpClientTransport::with_client(
        RemoteHttpClient::new(issue).await.unwrap(),
        StreamableHttpClientTransportConfig::with_uri(url),
    );
    tokio::time::timeout(Duration::from_secs(5), async {
        let client = McpClient::serve(transport, None, Handler::Standard)
            .await
            .unwrap();
        let tools = client.tools().await.unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "read_wiki");
        assert_eq!(
            *methods.lock().unwrap(),
            if legacy {
                vec![
                    "server/discover",
                    "initialize",
                    "notifications/initialized",
                    "tools/list",
                ]
            } else {
                vec!["server/discover", "subscriptions/listen", "tools/list"]
            }
        );
    })
    .await
    .unwrap();
    server.abort();
}

#[tokio::test]
async fn remote_requests_force_refresh_once_on_401_and_replay_the_original_request() {
    use axum::{body::Body, http::StatusCode, response::Response, routing::any};

    for method in [
        reqwest::Method::POST,
        reqwest::Method::GET,
        reqwest::Method::DELETE,
    ] {
        for accept_refreshed in [true, false] {
            let captured = Arc::new(Mutex::new(Vec::new()));
            let app = axum::Router::new().route(
                "/",
                any({
                    let captured = captured.clone();
                    move |request: axum::extract::Request| {
                        let captured = captured.clone();
                        async move {
                            let (parts, body) = request.into_parts();
                            let body = axum::body::to_bytes(body, 4096).await.unwrap();
                            let authorized = accept_refreshed
                                && parts.headers["authorization"] == "Bearer fresh";
                            let method = parts.method.clone();
                            captured.lock().unwrap().push((parts, body));
                            if !authorized {
                                let mut response = Response::new(Body::empty());
                                *response.status_mut() = StatusCode::UNAUTHORIZED;
                                if method == reqwest::Method::GET {
                                    response.headers_mut().insert(
                                        "www-authenticate",
                                        HeaderValue::from_bytes(b"\xff").unwrap(),
                                    );
                                }
                                return response;
                            }
                            match method {
                                reqwest::Method::GET => Response::builder()
                                    .header("content-type", "text/event-stream")
                                    .body(Body::from(
                                        "data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\n",
                                    ))
                                    .unwrap(),
                                reqwest::Method::POST => Response::builder()
                                    .header("content-type", "application/json")
                                    .body(Body::from(
                                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
                                    ))
                                    .unwrap(),
                                _ => Response::builder()
                                    .status(StatusCode::NO_CONTENT)
                                    .body(Body::empty())
                                    .unwrap(),
                            }
                        }
                    }
                }),
            );
            let (url, server) = http_fixture(app).await;
            let (issue, issued) = credential_issuer(vec![("old", None), ("fresh", None)]);
            let client = RemoteHttpClient::new(issue).await.unwrap();
            let headers = HashMap::from([
                (
                    HeaderName::from_static("mcp-protocol-version"),
                    HeaderValue::from_static("2025-11-25"),
                ),
                (
                    HeaderName::from_static("x-api-key"),
                    HeaderValue::from_static("additional-secret"),
                ),
            ]);
            let result = match method {
                reqwest::Method::POST => client
                    .post_message(url, ping_message(), Some("session".into()), None, headers)
                    .await
                    .map(|response| {
                        assert!(matches!(response, StreamableHttpPostResponse::Json(..)));
                    }),
                reqwest::Method::GET => match client
                    .get_stream(
                        url,
                        Some("session".into()),
                        Some("resume".into()),
                        None,
                        headers,
                    )
                    .await
                {
                    Ok(mut stream) => {
                        assert!(stream.next().await.unwrap().unwrap().data.is_some());
                        Ok(())
                    }
                    Err(error) => Err(error),
                },
                _ => {
                    client
                        .delete_session(url, "session".into(), None, headers)
                        .await
                }
            };
            if accept_refreshed {
                result.unwrap();
            } else {
                assert!(matches!(result, Err(HttpError::AuthRequired(_))));
            }
            assert_eq!(*issued.lock().unwrap(), [false, true]);
            let captured = captured.lock().unwrap();
            assert_eq!(captured.len(), 2);
            assert_eq!(captured[0].1, captured[1].1);
            for (index, (parts, _)) in captured.iter().enumerate() {
                assert_eq!(parts.method, method);
                assert_eq!(
                    parts.headers["authorization"],
                    if index == 0 {
                        "Bearer old"
                    } else {
                        "Bearer fresh"
                    }
                );
                assert_eq!(parts.headers["mcp-session-id"], "session");
                assert_eq!(parts.headers["mcp-protocol-version"], "2025-11-25");
                assert_eq!(parts.headers["x-api-key"], "additional-secret");
                if method == reqwest::Method::GET {
                    assert_eq!(parts.headers["last-event-id"], "resume");
                }
            }
            server.abort();
        }
    }
}

#[tokio::test(start_paused = true)]
async fn remote_requests_renew_expired_credentials_before_sending() {
    use axum::{http::StatusCode, routing::post};

    let captured = Arc::new(Mutex::new(Vec::new()));
    let app = axum::Router::new().route(
        "/",
        post({
            let captured = captured.clone();
            move |headers: HeaderMap| {
                captured
                    .lock()
                    .unwrap()
                    .push(headers["authorization"].clone());
                async { StatusCode::ACCEPTED }
            }
        }),
    );
    let (url, server) = http_fixture(app).await;
    let expires_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs_f64()
        * 1000.0
        + 60_000.0;
    let (issue, issued) = credential_issuer(vec![("old", Some(expires_at)), ("fresh", None)]);
    let client = RemoteHttpClient::new(issue).await.unwrap();
    client
        .post_message(url.clone(), ping_message(), None, None, HashMap::new())
        .await
        .unwrap();
    tokio::time::advance(Duration::from_secs(61)).await;
    client
        .post_message(url.clone(), ping_message(), None, None, HashMap::new())
        .await
        .unwrap();
    client
        .post_message(url, ping_message(), None, None, HashMap::new())
        .await
        .unwrap();
    assert_eq!(*issued.lock().unwrap(), [false, false]);
    assert_eq!(
        *captured.lock().unwrap(),
        ["Bearer old", "Bearer fresh", "Bearer fresh"]
    );
    server.abort();
}

#[tokio::test]
async fn concurrent_401_responses_share_the_forced_refresh() {
    use axum::{http::StatusCode, routing::post};

    let barrier = Arc::new(tokio::sync::Barrier::new(2));
    let app = axum::Router::new().route(
        "/",
        post(move |headers: HeaderMap| {
            let barrier = barrier.clone();
            async move {
                if headers["authorization"] == "Bearer old" {
                    barrier.wait().await;
                    StatusCode::UNAUTHORIZED
                } else {
                    assert_eq!(headers["authorization"], "Bearer fresh");
                    StatusCode::ACCEPTED
                }
            }
        }),
    );
    let (url, server) = http_fixture(app).await;
    let (issue, issued) = credential_issuer(vec![("old", None), ("fresh", None)]);
    let client = RemoteHttpClient::new(issue).await.unwrap();
    let (first, second) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            client.post_message(url.clone(), ping_message(), None, None, HashMap::new()),
            client.post_message(url, ping_message(), None, None, HashMap::new()),
        )
    })
    .await
    .unwrap();
    first.unwrap();
    second.unwrap();
    assert_eq!(*issued.lock().unwrap(), [false, true]);
    server.abort();
}

#[cfg(unix)]
#[tokio::test]
async fn dropping_a_stdio_process_kills_descendants_that_hold_stdout_open() {
    let mut command = tokio::process::Command::new(resolve_command("sh", &[]).unwrap());
    command.args(["-c", "sleep 60 & echo ready; wait"]);
    let (process, (stdout, _stdin)) = spawn_process(command).unwrap();
    let mut stdout = BufReader::new(stdout);
    let mut line = String::new();
    stdout.read_line(&mut line).await.unwrap();
    assert_eq!(line.trim(), "ready");
    drop(process);
    line.clear();
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), stdout.read_line(&mut line))
            .await
            .unwrap()
            .unwrap(),
        0
    );
}

#[test]
fn command_resolution_uses_the_tool_environment_path() {
    let directory = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    let command = "sh";
    #[cfg(windows)]
    let command = "cmd.exe";
    let original = resolve_command(command, &[]).unwrap();
    let path = directory.path().join(command);
    std::fs::copy(original, &path).unwrap();
    let environment = vec![("PATH".into(), directory.path().into())];
    assert_eq!(resolve_command(command, &environment).unwrap(), path);
    #[cfg(windows)]
    {
        let environment = vec![
            ("Path".into(), directory.path().into()),
            ("PATHEXT".into(), ".EXE".into()),
        ];
        assert_eq!(
            resolve_command("cmd", &environment).unwrap(),
            path.with_extension("EXE")
        );
        // A POSIX launcher beside the `.cmd` one can't be started on Windows.
        std::fs::write(directory.path().join("cf"), "#!/bin/sh\n").unwrap();
        std::fs::write(directory.path().join("cf.cmd"), "@echo off\r\n").unwrap();
        let environment = vec![
            ("PATH".into(), directory.path().into()),
            ("PATHEXT".into(), ".cmd".into()),
        ];
        assert_eq!(
            resolve_command("cf", &environment).unwrap(),
            directory.path().join("cf.cmd")
        );
    }
}

#[tokio::test]
async fn managed_stdio_command_does_not_fall_back_to_unmanaged_path() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let mut server = host.mcp.get("built-in:local:solidcraft").unwrap();
    let McpTransport::Stdio { command, .. } = &server.connector.transport else {
        panic!("expected stdio transport");
    };
    let command = command.clone();
    let executable = format!("{command}{}", std::env::consts::EXE_SUFFIX);
    let unmanaged = directory.path().join("unmanaged");
    std::fs::create_dir(&unmanaged).unwrap();
    #[cfg(unix)]
    let original = resolve_command("sh", &[]).unwrap();
    #[cfg(windows)]
    let original = resolve_command("cmd.exe", &[]).unwrap();
    std::fs::copy(original, unmanaged.join(&executable)).unwrap();
    let environment = vec![("PATH".into(), unmanaged.clone().into_os_string())];
    let managed = host.solidcraft.bin_dir().join(&executable);
    assert_eq!(
        stdio_command(&host, &server, &command, &environment)
            .unwrap()
            .as_std()
            .get_program(),
        managed.as_os_str()
    );
    assert!(!managed.exists());
    server.connector.id = "custom:local:solidcraft".into();
    assert_eq!(
        stdio_command(&host, &server, &command, &environment)
            .unwrap()
            .as_std()
            .get_program(),
        unmanaged.join(executable).as_os_str()
    );
}
