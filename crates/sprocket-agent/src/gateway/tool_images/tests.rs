use std::sync::atomic::AtomicUsize;

use axum::routing::post;
use http::HeaderMap;
use rig::completion::{CompletionRequest, Message, ToolDefinition};
use rig::message::{
    AssistantContent, AssistantMessage, CallId, ImageMediaType, ToolCall, ToolFunction, ToolName,
    ToolResult, ToolResultContent, UserContent,
};
use serde_json::json;
use tokio::net::TcpListener;

use super::*;
use crate::gateway::{BearerCredential, GatewayClient};

const IMAGE: &str = "data:image/png;base64,Ynl0ZXM=";

struct Server {
    base: String,
    uploads: Arc<AtomicUsize>,
    requests: Arc<Mutex<Vec<Value>>>,
}

impl Server {
    async fn start(upload_status: StatusCode, errors: Vec<(StatusCode, &'static str)>) -> Self {
        let uploads = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let count = uploads.clone();
        let upload = move |headers: HeaderMap, body: Bytes| async move {
            let index = count.fetch_add(1, Ordering::Relaxed);
            assert_eq!(headers["authorization"], "Bearer test");
            assert!(!headers.contains_key("content-encoding"));
            assert!(
                headers["content-type"]
                    .to_str()
                    .unwrap()
                    .starts_with("multipart/form-data; boundary=")
            );
            let text = std::str::from_utf8(&body).unwrap();
            assert!(text.contains("name=\"purpose\"\r\n\r\nuser_data\r\n"));
            assert!(text.contains("name=\"file\""));
            assert!(text.contains("Content-Type: image/png\r\n\r\nbytes\r\n"));
            let file = json!({"id": format!("file-{index}"), "expires_at": now_ms() / 1000 + 600});
            (upload_status, axum::Json(file))
        };
        let captured = requests.clone();
        let respond = move |headers: HeaderMap, body: Bytes| async move {
            assert_eq!(headers["authorization"], "Bearer test");
            assert_eq!(headers["content-encoding"], "zstd");
            let body = zstd::decode_all(&body[..]).unwrap();
            let mut requests = captured.lock().await;
            let error = errors.get(requests.len());
            requests.push(serde_json::from_slice(&body).unwrap());
            if let Some(&(status, code)) = error {
                return (status, axum::Json(json!({"error": {"code": code}})));
            }
            let response = json!({
                "id": "response-test", "object": "response", "created_at": 0,
                "status": "completed", "model": "test-model", "tools": [],
                "output": [{
                    "type": "message", "id": "message-test", "role": "assistant",
                    "status": "completed",
                    "content": [{"type": "output_text", "text": "ok", "annotations": []}]
                }]
            });
            (StatusCode::OK, axum::Json(response))
        };
        let app = axum::Router::new()
            .route("/api/v1/files", post(upload))
            .route("/api/v1/responses", post(respond));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            base,
            uploads,
            requests,
        }
    }

    fn client(&self) -> GatewayClient {
        GatewayClient::new(
            self.base.clone(),
            BearerCredential {
                token: "test".into(),
                expires_at: now_ms() + 600_000,
            },
            || async { unreachable!() },
        )
    }
}

fn request(tool: &str) -> CompletionRequest {
    let name = ToolName::new(tool.to_string()).unwrap();
    let call = CallId::from_wire("call");
    let ToolResultContent::Image(image) =
        ToolResultContent::image_base64(STANDARD.encode(b"bytes"), Some(ImageMediaType::PNG), None)
    else {
        unreachable!()
    };
    CompletionRequest::new(Message::User {
        content: vec![UserContent::ToolResult(ToolResult {
            call: call.clone(),
            name: name.clone(),
            is_error: false,
            content: vec![
                ToolResultContent::text("saved"),
                ToolResultContent::Image(image.clone()),
            ],
        })],
    })
    .tools(vec![ToolDefinition::new(
        name.clone(),
        "Read an image",
        json!({"type": "object"}),
    )])
    .messages([
        Message::User {
            content: vec![UserContent::Image(image)],
        },
        Message::Assistant(AssistantMessage::new(vec![AssistantContent::ToolCall(
            ToolCall {
                id: call,
                function: ToolFunction::new(name, json!({})),
                native: None,
            },
        )])),
    ])
}

#[tokio::test]
async fn concurrent_runs_share_uploads_only_for_the_same_user_until_expiry() {
    let server = Server::start(StatusCode::OK, vec![]).await;
    let model = |user| {
        server
            .client()
            .completion_model("test-model", "", Some(user))
    };
    let (a, b) = (model("a"), model("a"));
    tokio::try_join!(a.call(request("parse_file")), b.call(request("scrape_url"))).unwrap();
    model("b").call(request("parse_file")).await.unwrap();
    let images = ToolImages::new(server.client().http(), &server.base, "a");
    let (entry, _) = images.file_id(IMAGE).await.unwrap();
    entry.lock().await.as_mut().unwrap().expires_at = now_ms() / 1000;
    a.call(request("parse_file")).await.unwrap();
    assert_eq!(server.uploads.load(Ordering::Relaxed), 3);
    let requests = server.requests.lock().await;
    let ids = ["file-0", "file-0", "file-1", "file-2"];
    assert_eq!(requests.len(), ids.len());
    for (request, id) in requests.iter().zip(ids) {
        let input = &request["input"];
        assert_eq!(input[0]["content"][0]["image_url"], IMAGE);
        assert_eq!(input[2]["output"][0]["text"], "saved");
        assert_eq!(
            input[2]["output"][1],
            json!({"type": "input_image", "detail": "auto", "file_id": id})
        );
    }
}

#[tokio::test]
async fn old_gateway_keeps_images_inline_after_one_probe() {
    let server = Server::start(StatusCode::NOT_FOUND, vec![]).await;
    let model = server
        .client()
        .completion_model("test-model", "", Some("a"));
    for _ in 0..2 {
        model.call(request("parse_file")).await.unwrap();
    }
    assert_eq!(server.uploads.load(Ordering::Relaxed), 1);
    for request in server.requests.lock().await.iter() {
        assert_eq!(request["input"][2]["output"][1]["image_url"], IMAGE);
    }
}

#[tokio::test]
async fn stream_retries_inline_only_on_pre_inference_media_errors() {
    for (status, code, expected_requests) in [
        (StatusCode::NOT_FOUND, "file_not_found", 2),
        (StatusCode::SERVICE_UNAVAILABLE, "media_unavailable", 2),
        (StatusCode::SERVICE_UNAVAILABLE, "overloaded", 1),
        (StatusCode::OK, "file_not_found", 1),
    ] {
        let server = Server::start(StatusCode::OK, vec![(status, code); 2]).await;
        let images = ToolImages::new(server.client().http(), &server.base, "a");
        let body = json!({"input": [{
            "type": "function_call_output",
            "output": [{"type": "input_image", "image_url": IMAGE}]
        }]});
        let request = Request::post(format!("{}/responses", server.base))
            .body(Bytes::from(body.to_string()))
            .unwrap();
        let result = images.send_streaming(request).await;
        assert_eq!(result.is_ok(), status.is_success());
        let requests = server.requests.lock().await;
        assert_eq!(requests.len(), expected_requests);
        assert_eq!(requests[0]["input"][0]["output"][0]["file_id"], "file-0");
        if expected_requests == 2 {
            assert_eq!(requests[1]["input"][0]["output"][0]["image_url"], IMAGE);
        }
        drop(requests);
        let (_, id) = images.file_id(IMAGE).await.unwrap();
        let missing = status == StatusCode::NOT_FOUND;
        assert_eq!(id, if missing { "file-1" } else { "file-0" });
    }
}
