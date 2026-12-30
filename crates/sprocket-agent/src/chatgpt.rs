use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use bytes::Bytes;
use futures::StreamExt;
use rig::http_client::{self, HeaderValue, HttpClientExt, Request, Response};
use rig::operation::Completion;
use rig::providers::openai;
use rig::wasm_compat::WasmCompatSend;
use rig::{DynModel, Model};

use crate::now_ms;
use crate::openai::{stateless, transport_auth_config};
use crate::request_compression::zstd_compress;
use crate::types::{ChatGptConnectionUnavailable, ChatGptCredentials, ChatGptSessionDisconnected};

const CONNECTION_CHANGED: &str =
    "ChatGPT connection changed or became unavailable. Start a new run.";
const STREAM_REQUIRED: &str =
    "ChatGPT inference requires streaming; non-streaming completion is not supported.";
const SIWC_TOOL_NAMESPACE: &str = "sprocket";
const OPENAI_RESPONSES_URL: &str = "https://api.openai.com/v1/responses";
const STREAM_FRAME_LIMIT: usize = 4 * 1024 * 1024;
const ERROR_BODY_LIMIT: usize = 64 * 1024;
const ERROR_BODY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const SUBSCRIPTION_USAGE_LIMIT_CODE: &str = "subscription_sharing_usage_limit_exceeded";
// Undocumented; ChatGPT Business returns it when a workspace admin's per-user limit is hit.
const WORKSPACE_USAGE_LIMIT_CODE: &str =
    "subscription_sharing_workplace_individual_usage_limit_exceeded";

const NOT_CONNECTED: &str = "ChatGPT is not connected. Connect in Settings.";
/// Classified as an authentication failure the user resolves, never as a bug.
pub(crate) const CONNECTION_UNAVAILABLE_CODE: &str = "chatgpt_connection_unavailable";
/// Classified as an authentication failure, but reported: the session ended on an unsafe refresh.
pub(crate) const SESSION_DISCONNECTED_CODE: &str = "chatgpt_session_disconnected";

fn unavailable(message: impl Into<String>) -> anyhow::Error {
    ChatGptConnectionUnavailable(message.into()).into()
}

/// Rig keeps only a provider's reply through its error reports, so the connection state travels
/// as one, with a code the classifier knows.
fn connection_unavailable(message: &str) -> http_client::Error {
    coded_unauthorized(CONNECTION_UNAVAILABLE_CODE, message)
}

fn coded_unauthorized(code: &str, message: &str) -> http_client::Error {
    http_client::Error::non_success_with_details(
        http::StatusCode::UNAUTHORIZED,
        http::HeaderMap::new(),
        serde_json::json!({"error": {"code": code, "message": message}}).to_string(),
    )
}

/// Anything the host did not mark as a connection state is a transport failure worth retrying.
fn credential_error(error: anyhow::Error) -> http_client::Error {
    for cause in error.chain() {
        if let Some(unavailable) = cause.downcast_ref::<ChatGptConnectionUnavailable>() {
            return connection_unavailable(&unavailable.0);
        }
        if let Some(disconnected) = cause.downcast_ref::<ChatGptSessionDisconnected>() {
            return coded_unauthorized(SESSION_DISCONNECTED_CODE, &disconnected.to_string());
        }
    }
    http_client::Error::transient(error)
}

pub(crate) fn usage_limit_message(code: &str) -> Option<&'static str> {
    match code {
        SUBSCRIPTION_USAGE_LIMIT_CODE => Some(
            "Your ChatGPT subscription's usage limit for connected apps has been reached. Review your limits at https://chatgpt.com/settings/usage, or switch to another provider.",
        ),
        WORKSPACE_USAGE_LIMIT_CODE => Some(
            "Your ChatGPT workspace's usage limit has been reached. Ask your workspace admin to raise it, or switch to another provider.",
        ),
        _ => None,
    }
}

const UNSUPPORTED_FIELDS: &[&str] = &[
    "background",
    "conversation",
    "max_output_tokens",
    "max_tool_calls",
    "metadata",
    "moderation",
    "multi_agent",
    "prompt",
    "prompt_cache_key",
    "prompt_cache_options",
    "prompt_cache_retention",
    "previous_response_id",
    "safety_identifier",
    "temperature",
    "top_logprobs",
    "top_p",
    "truncation",
    "user",
];

struct PinnedConnection {
    receiver: tokio::sync::watch::Receiver<Option<String>>,
    pinned: String,
    valid: bool,
}

impl PinnedConnection {
    fn pin(credentials: &dyn ChatGptCredentials) -> anyhow::Result<Self> {
        let mut receiver = credentials.connection();
        let pinned = receiver
            .borrow_and_update()
            .clone()
            .ok_or_else(|| unavailable(NOT_CONNECTED))?;
        let mut connection = Self {
            receiver,
            pinned,
            valid: true,
        };
        connection.check()?;
        Ok(connection)
    }

    fn check(&mut self) -> anyhow::Result<()> {
        if !self.valid {
            return Err(unavailable(CONNECTION_CHANGED));
        }
        loop {
            match self.receiver.has_changed() {
                Ok(true) => {
                    let current = self.receiver.borrow_and_update().clone();
                    if current.as_deref() == Some(self.pinned.as_str()) {
                        continue;
                    }
                    self.valid = false;
                    return Err(unavailable(CONNECTION_CHANGED));
                }
                Ok(false) => return Ok(()),
                Err(_) => {
                    self.valid = false;
                    return Err(unavailable(CONNECTION_CHANGED));
                }
            }
        }
    }
}

type SharedConnection = Arc<Mutex<PinnedConnection>>;

fn lock_connection(connection: &SharedConnection) -> MutexGuard<'_, PinnedConnection> {
    connection.lock().unwrap_or_else(PoisonError::into_inner)
}

fn check_connection(connection: &SharedConnection) -> http_client::Result<()> {
    lock_connection(connection)
        .check()
        .map_err(credential_error)
}

async fn access_token(
    credentials: &Arc<dyn ChatGptCredentials>,
    connection: &SharedConnection,
) -> anyhow::Result<String> {
    lock_connection(connection).check()?;
    let access = credentials.credential().await?;
    let mut connection = lock_connection(connection);
    connection.check()?;
    if access.connection_id != connection.pinned {
        return Err(unavailable(CONNECTION_CHANGED));
    }
    if access.expires_at <= now_ms() {
        return Err(unavailable(
            "ChatGPT returned an already-expired access token. Reconnect in Settings.",
        ));
    }
    Ok(access.access_token)
}

#[derive(Clone)]
pub(crate) struct ChatGptClient {
    credentials: Arc<dyn ChatGptCredentials>,
    connection: SharedConnection,
    attempted: Vec<String>,
    http: reqwest::Client,
}

impl ChatGptClient {
    pub(crate) async fn connect(credentials: Arc<dyn ChatGptCredentials>) -> anyhow::Result<Self> {
        let credentials = credentials
            .fallback(Vec::new())
            .await?
            .unwrap_or(credentials);
        Self::new(credentials)
    }

    fn new(credentials: Arc<dyn ChatGptCredentials>) -> anyhow::Result<Self> {
        let connection = PinnedConnection::pin(&*credentials)?;
        Ok(Self {
            credentials,
            attempted: vec![connection.pinned.clone()],
            connection: Arc::new(Mutex::new(connection)),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(std::time::Duration::from_secs(10))
                .read_timeout(std::time::Duration::from_secs(120))
                .build()?,
        })
    }

    pub(crate) async fn fall_back(&self) -> anyhow::Result<Option<Self>> {
        let Some(credentials) = self.credentials.fallback(self.attempted.clone()).await? else {
            return Ok(None);
        };
        let mut next = Self::new(credentials)?;
        anyhow::ensure!(
            !self.attempted.contains(&next.attempted[0]),
            "ChatGPT fallback returned an account already attempted."
        );
        next.attempted.splice(0..0, self.attempted.clone());
        Ok(Some(next))
    }

    pub(crate) fn reset_attempts(&mut self) {
        self.attempted = vec![lock_connection(&self.connection).pinned.clone()];
    }
}

#[derive(Clone, Default)]
struct SiwcHttpClient {
    inner: reqwest::Client,
    authorization: Option<(Arc<dyn ChatGptCredentials>, SharedConnection)>,
    responses_url: String,
    // Without it, the SIWC route spreads requests across cache machines and most prompt cache reads miss.
    session_id: String,
}

impl std::fmt::Debug for SiwcHttpClient {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SiwcHttpClient")
    }
}

impl HttpClientExt for SiwcHttpClient {
    fn send(
        &self,
        _req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<Response<http_client::LazyBody>>>
    + WasmCompatSend
    + 'static {
        std::future::ready(Err(http_client::Error::permanent(STREAM_REQUIRED)))
    }

    fn send_multipart(
        &self,
        _req: Request<rig::http_client::MultipartForm>,
    ) -> impl Future<Output = http_client::Result<Response<http_client::LazyBody>>>
    + WasmCompatSend
    + 'static {
        std::future::ready(Err(http_client::Error::permanent(STREAM_REQUIRED)))
    }

    fn send_streaming(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<http_client::StreamingResponse>> + WasmCompatSend
    {
        let this = self.clone();
        async move {
            let (credentials, connection) = this
                .authorization
                .as_ref()
                .ok_or_else(|| connection_unavailable(CONNECTION_CHANGED))?;
            check_connection(connection)?;
            let (parts, body) = req.into_parts();
            let endpoint = parts.uri.to_string();
            if endpoint != this.responses_url {
                return Err(http_client::Error::permanent(
                    "ChatGPT inference requires the public Responses endpoint.",
                ));
            }
            let body = rewrite_request_body(&body)?;
            // The SIWC route's gateway resets uncompressed bodies over 1 MiB with a 503.
            let body = zstd_compress(&body).map_err(http_client::Error::permanent)?;
            let request = this
                .inner
                .request(parts.method, endpoint)
                .headers(parts.headers)
                .header(http::header::CONTENT_ENCODING, "zstd")
                .body(body)
                .build()
                .map_err(http_client::Error::permanent)?;
            let token = access_token(credentials, connection)
                .await
                .map_err(credential_error)?;
            let mut request = request;
            request.headers_mut().insert(
                http::header::AUTHORIZATION,
                HeaderValue::from_str(&format!("Bearer {token}"))
                    .map_err(http_client::Error::permanent)?,
            );
            request.headers_mut().insert(
                "session_id",
                HeaderValue::from_str(&this.session_id).map_err(http_client::Error::permanent)?,
            );
            check_connection(connection)?;
            let response = this
                .inner
                .execute(request)
                .await
                .map_err(rig::rig_reqwest::from_reqwest)?;
            if !response.status().is_success() {
                return Err(inference_error(response, &token).await);
            }
            streaming_response(response, Arc::clone(connection))
        }
    }
}

fn streaming_response(
    response: reqwest::Response,
    connection: SharedConnection,
) -> http_client::Result<http_client::StreamingResponse> {
    let mut res = Response::builder()
        .status(response.status())
        .version(response.version());
    if let Some(headers) = res.headers_mut() {
        *headers = response.headers().clone();
        // The SIWC route can omit the SSE content type.
        headers
            .entry(http::header::CONTENT_TYPE)
            .or_insert(HeaderValue::from_static("text/event-stream"));
    }
    let stream: rig::http_client::BoxedStream =
        Box::pin(SiwcStreamGuard::new(response.bytes_stream(), connection));
    res.body(stream).map_err(http_client::Error::Protocol)
}

async fn read_error_body(
    mut response: reqwest::Response,
) -> Result<serde_json::Value, &'static str> {
    if response
        .content_length()
        .is_some_and(|length| length > ERROR_BODY_LIMIT as u64)
    {
        return Err("Provider error response was too large.");
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read provider error response.")?
    {
        if bytes.len().saturating_add(chunk.len()) > ERROR_BODY_LIMIT {
            return Err("Provider error response was too large.");
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Provider error response was not valid JSON.")
}

fn diagnostic_text(value: &str, access_token: &str) -> String {
    serde_json::to_string(&redacted_diagnostic(value, access_token))
        .expect("diagnostic text serializes")
}

fn redacted_diagnostic(value: &str, access_token: &str) -> String {
    let redacted = if access_token.is_empty() {
        value.to_string()
    } else {
        value.replace(access_token, "[redacted]")
    };
    let mut chars = redacted.chars();
    let mut text: String = chars.by_ref().take(1024).collect();
    if chars.next().is_some() {
        text.push_str("...");
    }
    text
}

async fn inference_error(response: reqwest::Response, access_token: &str) -> http_client::Error {
    let status = response.status();
    let mut headers = response.headers().clone();
    if !access_token.is_empty() {
        for value in headers.values_mut() {
            if let Ok(text) = value.to_str()
                && text.contains(access_token)
            {
                *value = HeaderValue::from_str(&text.replace(access_token, "[redacted]"))
                    .expect("redacting a valid header leaves it valid");
            }
        }
    }
    let request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .map(|value| diagnostic_text(value, access_token));
    let mut message = format!("ChatGPT inference returned HTTP {status}.");
    let mut error_code = None;
    let mut provider_message = None;
    match tokio::time::timeout(ERROR_BODY_TIMEOUT, read_error_body(response)).await {
        Ok(Ok(body)) => {
            error_code = body["error"]["code"]
                .as_str()
                .map(|code| redacted_diagnostic(code, access_token));
            provider_message = body["error"]["message"]
                .as_str()
                .or_else(|| body["detail"].as_str())
                .map(|message| redacted_diagnostic(message, access_token));
            let recognized = [
                ("error.message", body["error"]["message"].as_str()),
                ("error.code", body["error"]["code"].as_str()),
                ("error.param", body["error"]["param"].as_str()),
                ("detail", body["detail"].as_str()),
            ];
            let mut found = false;
            for (name, value) in recognized {
                if let Some(value) = value {
                    message.push_str(&format!(" {name}={}", diagnostic_text(value, access_token)));
                    found = true;
                }
            }
            if !found {
                message.push_str(" Provider returned an unrecognized error response.");
            }
        }
        Ok(Err(reason)) => {
            message.push(' ');
            message.push_str(reason);
        }
        Err(_) => message.push_str(" Reading provider error response timed out."),
    }
    if let Some(request_id) = request_id {
        message.push_str(&format!(" request_id={request_id}"));
    }
    if let Some(code) = error_code {
        // Rig must retain a structured code when it wraps this HTTP failure.
        message = serde_json::json!({
            "error": {
                "code": code,
                "message": provider_message,
            },
            "diagnostic": message,
        })
        .to_string();
    }
    http_client::Error::non_success_with_details(status, headers, message)
}

struct SiwcStreamGuard<S> {
    inner: S,
    connection: SharedConnection,
    framing: rig::http_client::framing::SseFramer,
    ended: bool,
    connection_changed: futures::future::BoxFuture<'static, ()>,
}

impl<S> SiwcStreamGuard<S> {
    fn new(inner: S, connection: SharedConnection) -> Self {
        let (mut receiver, pinned) = {
            let connection = lock_connection(&connection);
            (connection.receiver.clone(), connection.pinned.clone())
        };
        let connection_changed = Box::pin(async move {
            loop {
                if receiver.borrow_and_update().as_deref() != Some(pinned.as_str()) {
                    return;
                }
                if receiver.changed().await.is_err() {
                    return;
                }
            }
        });
        Self {
            inner,
            connection,
            framing: rig::http_client::framing::SseFramer::with_limit(STREAM_FRAME_LIMIT),
            ended: false,
            connection_changed,
        }
    }
}

impl<S, E> futures::Stream for SiwcStreamGuard<S>
where
    S: futures::Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::error::Error + Send + Sync + 'static,
{
    type Item = Result<Bytes, http_client::Error>;

    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        if self.ended {
            return std::task::Poll::Ready(None);
        }
        if self.connection_changed.as_mut().poll(cx).is_ready() {
            self.ended = true;
            return std::task::Poll::Ready(Some(Err(connection_unavailable(CONNECTION_CHANGED))));
        }
        if let Err(error) = check_connection(&self.connection) {
            self.ended = true;
            return std::task::Poll::Ready(Some(Err(error)));
        }
        match self.inner.poll_next_unpin(cx) {
            std::task::Poll::Ready(Some(Ok(chunk))) => {
                if self.framing.push(&chunk).any(|event| event.is_err()) {
                    self.ended = true;
                    return std::task::Poll::Ready(Some(Err(http_client::Error::permanent(
                        "ChatGPT returned an oversized stream frame.",
                    ))));
                }
                std::task::Poll::Ready(Some(Ok(chunk)))
            }
            std::task::Poll::Ready(Some(Err(error))) => {
                self.ended = true;
                std::task::Poll::Ready(Some(Err(http_client::Error::transient(error))))
            }
            std::task::Poll::Ready(None) => {
                self.ended = true;
                std::task::Poll::Ready(None)
            }
            std::task::Poll::Pending => std::task::Poll::Pending,
        }
    }
}

fn rewrite_request_body(body: &Bytes) -> http_client::Result<Bytes> {
    let mut body: serde_json::Value = serde_json::from_slice(body).map_err(|error| {
        http_client::Error::permanent(format!("invalid Responses request body: {error}"))
    })?;
    shape_siwc_body(&mut body)?;
    serde_json::to_vec(&body)
        .map(Bytes::from)
        .map_err(http_client::Error::permanent)
}

fn shape_siwc_body(body: &mut serde_json::Value) -> http_client::Result<()> {
    let object = body.as_object_mut().ok_or_else(|| {
        http_client::Error::permanent("Responses request body is not a JSON object")
    })?;
    for field in UNSUPPORTED_FIELDS {
        object.remove(*field);
    }
    object.insert("store".to_string(), serde_json::json!(false));
    object.insert("stream".to_string(), serde_json::json!(true));
    let include = object
        .entry("include")
        .or_insert_with(|| serde_json::json!([]));
    let include = include.as_array_mut().ok_or_else(|| {
        http_client::Error::permanent("ChatGPT response include fields must be an array.")
    })?;
    if !include
        .iter()
        .any(|item| item == "reasoning.encrypted_content")
    {
        include.push(serde_json::json!("reasoning.encrypted_content"));
    }
    namespace_function_tools(object)
}

fn namespace_function_tools(
    object: &mut serde_json::Map<String, serde_json::Value>,
) -> http_client::Result<()> {
    let Some(tools) = object.remove("tools") else {
        return Ok(());
    };
    let serde_json::Value::Array(tools) = tools else {
        return Err(http_client::Error::permanent(
            "ChatGPT tool definitions must be an array.",
        ));
    };
    let mut functions = Vec::new();
    let mut top_level = Vec::new();
    for mut tool in tools {
        if tool["type"] == "function" {
            functions.push(tool);
        } else if tool["type"] == "web_search" {
            top_level.push(tool);
        } else if tool["type"] == "namespace" && tool["name"] == SIWC_TOOL_NAMESPACE {
            let nested = tool["tools"]
                .as_array_mut()
                .ok_or_else(|| http_client::Error::permanent("Invalid ChatGPT tool namespace."))?;
            if nested.iter().any(|tool| tool["type"] != "function") {
                return Err(http_client::Error::permanent(
                    "ChatGPT namespaces only support function tools.",
                ));
            }
            functions.append(nested);
        } else {
            return Err(http_client::Error::permanent(format!(
                "ChatGPT inference does not support the hosted {:?} tool.",
                tool["type"].as_str().unwrap_or("unknown")
            )));
        }
    }
    // Replayed calls can arrive unqualified, which OpenAI rejects for namespaced tools.
    if let Some(input) = object
        .get_mut("input")
        .and_then(serde_json::Value::as_array_mut)
    {
        for item in input {
            if item["type"] == "function_call"
                && item["namespace"].is_null()
                && functions.iter().any(|tool| tool["name"] == item["name"])
            {
                item["namespace"] = SIWC_TOOL_NAMESPACE.into();
            }
        }
    }
    if !functions.is_empty() {
        top_level.push(serde_json::json!({
            "type": "namespace",
            "name": SIWC_TOOL_NAMESPACE,
            "description": "Tools for working on the user's project in Sprocket.",
            "tools": functions,
        }));
    }
    if !top_level.is_empty() {
        object.insert("tools".to_string(), serde_json::Value::Array(top_level));
    }
    Ok(())
}

fn siwc_wire(
    config: openai::OpenAIConfig,
    model: impl Into<String>,
) -> openai::responses_api::wire::Responses {
    stateless(openai::responses_api::wire::Responses::new(config, model))
}

impl ChatGptClient {
    pub(crate) fn completion_model(
        &self,
        model: impl Into<String>,
        instructions: &str,
        session_id: &str,
    ) -> DynModel<Completion> {
        Model::new(
            siwc_wire(
                transport_auth_config().with_instructions(instructions),
                model,
            ),
            SiwcHttpClient {
                inner: self.http.clone(),
                authorization: Some((Arc::clone(&self.credentials), Arc::clone(&self.connection))),
                responses_url: OPENAI_RESPONSES_URL.to_string(),
                session_id: session_id.to_string(),
            },
        )
        .erase()
    }
}

#[cfg(test)]
mod tests;
