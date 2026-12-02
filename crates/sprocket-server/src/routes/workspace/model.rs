#[cfg(test)]
mod tests;

use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::Context;
use axum::body::Body;
use axum::extract::Query;
use axum::http::header;
use axum::response::Response;
use serde::Deserialize;

use crate::routes::api_error::ApiError;
use crate::routes::session::MachineSession;

const MAX_LOCAL_MODEL_BYTES: u64 = 100 * 1024 * 1024;
static LOCAL_MODEL_READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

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
        .acquire()
        .await
        .map_err(|error| ApiError::internal(error.into()))?;
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        read_local_model(workspace_path, path)
    })
    .await
    .map_err(|error| ApiError::internal(error.into()))?
    .map_err(ApiError::bad_request)?;

    let mut response = Response::new(Body::from(result.contents));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static(result.media_type),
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

struct LocalModel {
    contents: Vec<u8>,
    media_type: &'static str,
}

fn read_local_model(
    workspace_path: Option<PathBuf>,
    model_path: String,
) -> anyhow::Result<LocalModel> {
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

    let mut contents = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_LOCAL_MODEL_BYTES + 1)
        .read_to_end(&mut contents)
        .with_context(|| "failed to read local 3D model")?;
    if contents.len() as u64 > MAX_LOCAL_MODEL_BYTES {
        anyhow::bail!("local 3D model exceeds the 100 MiB limit");
    }

    Ok(LocalModel {
        contents,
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
