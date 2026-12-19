use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use bytes::Bytes;
use http::{Method, Request, Response, StatusCode};
use lru::LruCache;
use rig::http_client::{
    self, DynHttpClient, HttpClientExt, LazyBody, MultipartForm, StreamingResponse,
};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use tokio::time::timeout;

use crate::now_ms;

#[derive(Deserialize)]
struct GatewayFile {
    id: String,
    expires_at: u64,
}

impl GatewayFile {
    fn fresh(&self) -> bool {
        self.expires_at > now_ms() / 1000
    }
}

#[derive(Eq, Hash, PartialEq)]
struct CacheKey {
    files_url: Arc<str>,
    user_id: Arc<str>,
    digest: [u8; 32],
}

// Share uploads across runs, but never hold the cache lock during I/O.
type Entry = Arc<Mutex<Option<GatewayFile>>>;
static FILES: LazyLock<Mutex<LruCache<CacheKey, Entry>>> =
    LazyLock::new(|| Mutex::new(LruCache::new(NonZeroUsize::new(512).unwrap())));

#[derive(Clone)]
pub(super) struct ToolImages {
    http: DynHttpClient,
    files_url: Arc<str>,
    user_id: Arc<str>,
    unsupported: Arc<AtomicBool>,
}

impl ToolImages {
    pub(super) fn new(http: DynHttpClient, base_url: &str, user_id: &str) -> Self {
        Self {
            http,
            files_url: format!("{base_url}/files").into(),
            user_id: user_id.into(),
            unsupported: Arc::default(),
        }
    }

    async fn upload(&self, mime: &str, data: &str) -> Option<GatewayFile> {
        let extension = mime.strip_prefix("image/")?;
        if !matches!(extension, "png" | "jpeg" | "gif" | "webp") {
            return None;
        }
        let form = MultipartForm::new().text("purpose", "user_data").file(
            "file",
            format!("image.{extension}"),
            mime.parse().ok()?,
            STANDARD.decode(data).ok()?,
        );
        let request = Request::post(self.files_url.as_ref()).body(form).ok()?;
        let response = match self.http.send_multipart(request).await {
            Ok(response) => response,
            Err(error) => {
                if let Some(
                    StatusCode::NOT_FOUND
                    | StatusCode::METHOD_NOT_ALLOWED
                    | StatusCode::NOT_IMPLEMENTED,
                ) = error.non_success_status()
                {
                    self.unsupported.store(true, Ordering::Relaxed);
                }
                return None;
            }
        };
        let file: GatewayFile = serde_json::from_slice(&response.into_body().await.ok()?).ok()?;
        (file.fresh() && !file.id.trim().is_empty() && file.id.len() <= 256).then_some(file)
    }

    async fn file_id(&self, url: &str) -> Option<(Entry, String)> {
        let (mime, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
        let key = CacheKey {
            files_url: self.files_url.clone(),
            user_id: self.user_id.clone(),
            digest: Sha256::digest(url).into(),
        };
        let entry = FILES
            .lock()
            .await
            .get_or_insert(key, Entry::default)
            .clone();
        let id = {
            let mut cached = entry.lock().await;
            if !cached.as_ref().is_some_and(GatewayFile::fresh) {
                *cached = self.upload(mime, data).await;
            }
            cached.as_ref()?.id.clone()
        };
        Some((entry, id))
    }

    // Both live and replayed images reach this point after model resizing. Only
    // rewrite tool output on the wire, never user attachments or saved history.
    async fn referenced_body(&self, body: &[u8]) -> Option<(Bytes, Vec<(Entry, String)>)> {
        let mut request: Value = serde_json::from_slice(body).ok()?;
        let mut used = Vec::new();
        for item in request.get_mut("input")?.as_array_mut()? {
            if item["type"] != "function_call_output" {
                continue;
            }
            let Some(parts) = item.get_mut("output").and_then(Value::as_array_mut) else {
                continue;
            };
            for part in parts {
                if part["type"] != "input_image" {
                    continue;
                }
                let Some(url) = part["image_url"]
                    .as_str()
                    .filter(|s| s.starts_with("data:image/"))
                else {
                    continue;
                };
                let (entry, id) = self.file_id(url).await?;
                part.as_object_mut()?.remove("image_url");
                part["file_id"] = Value::String(id.clone());
                used.push((entry, id));
            }
        }
        if used.is_empty() {
            return None;
        }
        Some((serde_json::to_vec(&request).ok()?.into(), used))
    }

    async fn dispatch<T, F: Future<Output = http_client::Result<T>>>(
        &self,
        request: Request<Bytes>,
        send: impl Fn(Request<Bytes>) -> F,
    ) -> http_client::Result<T> {
        if request.method() != Method::POST
            || !request.uri().path().ends_with("/responses")
            || self.unsupported.load(Ordering::Relaxed)
            || !std::str::from_utf8(request.body()).is_ok_and(|s| s.contains("data:image/"))
        {
            return send(request).await;
        }
        // Bound added latency across the whole request, not per image.
        let prepare = self.referenced_body(request.body());
        let Ok(Some((body, used))) = timeout(Duration::from_secs(15), prepare).await else {
            return send(request).await;
        };
        // These exact HTTP errors precede inference. Never inspect or replay a
        // successful response, including a stream that fails after opening.
        let error = match send(request.clone().map(|_| body)).await {
            Ok(response) => return Ok(response),
            Err(error) => error,
        };
        let error_body = error
            .non_success_body()
            .and_then(|body| serde_json::from_str::<Value>(body).ok());
        let code = error_body
            .as_ref()
            .and_then(|body| body["error"]["code"].as_str());
        match (error.non_success_status(), code) {
            (Some(StatusCode::NOT_FOUND), Some("file_not_found")) => {
                for (entry, id) in used {
                    if let Ok(mut cached) = entry.try_lock()
                        && cached.as_ref().is_some_and(|file| file.id == id)
                    {
                        *cached = None;
                    }
                }
            }
            (Some(StatusCode::SERVICE_UNAVAILABLE), Some("media_unavailable")) => {}
            _ => return Err(error),
        }
        send(request).await
    }
}

impl HttpClientExt for ToolImages {
    fn send(
        &self,
        request: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<Response<LazyBody>>> + Send + 'static {
        let this = self.clone();
        async move { this.dispatch(request, |req| this.http.send(req)).await }
    }

    fn send_multipart(
        &self,
        request: Request<MultipartForm>,
    ) -> impl Future<Output = http_client::Result<Response<LazyBody>>> + Send + 'static {
        self.http.send_multipart(request)
    }

    async fn send_streaming(
        &self,
        request: Request<Bytes>,
    ) -> http_client::Result<StreamingResponse> {
        self.dispatch(request, |req| self.http.send_streaming(req))
            .await
    }
}

#[cfg(test)]
mod tests;
