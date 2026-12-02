#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, LazyLock};
use std::task::{Context as TaskContext, Poll};

use anyhow::Context;
use axum::body::Body;
use axum::extract::Query;
use axum::http::header;
use axum::response::Response;
use futures::Stream;
use serde::Deserialize;
use tokio::io::AsyncReadExt;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_util::io::ReaderStream;

use crate::routes::api_error::ApiError;
use crate::routes::session::MachineSession;

const MAX_LOCAL_MODEL_BYTES: u64 = 100 * 1024 * 1024;
const STREAM_CHUNK_BYTES: usize = 64 * 1024;
static LOCAL_MODEL_READS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(4)));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LocalModelRequest {
    workspace_path: Option<PathBuf>,
    path: String,
}

pub(super) async fn local_model(
    MachineSession: MachineSession,
    Query(LocalModelRequest {
        workspace_path,
        path,
    }): Query<LocalModelRequest>,
) -> Result<Response, ApiError> {
    let permit = LOCAL_MODEL_READS
        .clone()
        .acquire_owned()
        .await
        .map_err(|error| ApiError::internal(error.into()))?;
    let result = tokio::task::spawn_blocking(move || open_local_model(workspace_path, path))
        .await
        .map_err(|error| ApiError::internal(error.into()))?
        .map_err(ApiError::bad_request)?;

    let limited = tokio::fs::File::from_std(result.file).take(MAX_LOCAL_MODEL_BYTES);
    let stream = PermitStream {
        inner: ReaderStream::with_capacity(limited, STREAM_CHUNK_BYTES),
        _permit: permit,
    };

    let mut response = Response::new(Body::from_stream(stream));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static(result.media_type),
    );
    headers.insert(
        header::CONTENT_LENGTH,
        header::HeaderValue::from(result.len),
    );
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    Ok(response)
}

struct PermitStream<S> {
    inner: S,
    _permit: OwnedSemaphorePermit,
}

impl<S: Stream + Unpin> Stream for PermitStream<S> {
    type Item = S::Item;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<Option<Self::Item>> {
        Pin::new(&mut self.inner).poll_next(cx)
    }
}

struct OpenedLocalModel {
    file: std::fs::File,
    len: u64,
    media_type: &'static str,
}

fn open_local_model(
    workspace_path: Option<PathBuf>,
    model_path: String,
) -> anyhow::Result<OpenedLocalModel> {
    let model_path = Path::new(&model_path);
    let model_path = if model_path.is_absolute() {
        model_path.to_path_buf()
    } else {
        workspace_path
            .context("relative 3D model paths require a workspace directory")?
            .join(model_path)
    };
    if !model_path.is_absolute() {
        anyhow::bail!("3D model path must resolve to an absolute path");
    }

    let media_type = detect_model_media_type(&model_path)
        .ok_or_else(|| anyhow::anyhow!("local file is not a supported 3D model"))?;

    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options
        .open(&model_path)
        .with_context(|| "failed to open local 3D model")?;
    let metadata = file
        .metadata()
        .with_context(|| "failed to inspect local 3D model")?;
    if !metadata.is_file() {
        anyhow::bail!("local 3D model is not a regular file");
    }
    if metadata.len() > MAX_LOCAL_MODEL_BYTES {
        anyhow::bail!("local 3D model exceeds the 100 MiB limit");
    }

    Ok(OpenedLocalModel {
        file,
        len: metadata.len(),
        media_type,
    })
}

fn detect_model_media_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "step" | "stp" => Some("model/step"),
        "iges" | "igs" => Some("model/iges"),
        "brep" | "brp" => Some("application/octet-stream"),
        "stl" => Some("model/stl"),
        "obj" => Some("model/obj"),
        "3mf" => Some("model/3mf"),
        "glb" => Some("model/gltf-binary"),
        "gltf" => Some("model/gltf+json"),
        "ply" => Some("application/octet-stream"),
        // Sibling glTF buffers and textures resolved relative to a .gltf scene.
        "bin" => Some("application/octet-stream"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "ktx2" => Some("image/ktx2"),
        _ => None,
    }
}
