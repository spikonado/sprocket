#[cfg(test)]
mod tests;

use axum::extract::{Query, Request};
use axum::http::{HeaderMap, header};
use axum::response::Response;

use super::LocalFileRequest;
use crate::routes::api_error::ApiError;
use crate::routes::session::MachineSession;
use crate::static_files::serve_file;

/// Answers byte ranges, which browsers need to seek and Safari needs to play at all.
pub(super) async fn local_media(
    MachineSession: MachineSession,
    Query(file): Query<LocalFileRequest>,
    request: Request,
) -> Result<Response, ApiError> {
    let file = tokio::task::spawn_blocking(move || file.open())
        .await
        .map_err(|error| ApiError::internal(error.into()))?
        .map_err(ApiError::bad_request)?;
    let mut response = serve_file(&file.path, request).await;
    if response.status().is_success() && !is_media(response.headers()) {
        return Err(ApiError::bad_request(anyhow::anyhow!(
            "local file is not a supported video, audio or PDF file"
        )));
    }
    let headers = response.headers_mut();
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

fn is_media(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value.starts_with("video/") || value.starts_with("audio/") || value == "application/pdf"
        })
}
