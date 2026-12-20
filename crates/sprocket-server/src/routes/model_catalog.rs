use std::time::Duration;

use anyhow::ensure;
use axum::body::{Body, Bytes, to_bytes};
use axum::http::{StatusCode, header};
use axum::response::Response;
use axum::routing::get;

use super::api_error::{ApiError, no_store};
use super::run_settings::gateway_url;
use crate::AppState;

const MAX_CATALOG_BYTES: usize = 2 * 1024 * 1024;

pub(crate) fn routes() -> axum::Router<AppState> {
    axum::Router::new().route("/model-catalog", get(model_catalog))
}

async fn model_catalog() -> Result<Response, ApiError> {
    let gateway = gateway_url().map_err(ApiError::internal)?;
    let body = fetch_catalog(&gateway).await.map_err(|error| {
        ApiError::with_status(
            StatusCode::BAD_GATEWAY,
            error.context("AI gateway catalog unavailable"),
        )
    })?;
    Ok(no_store((
        [(header::CONTENT_TYPE, "application/json")],
        body,
    )))
}

async fn fetch_catalog(gateway: &str) -> anyhow::Result<Bytes> {
    let url = reqwest::Url::parse(&format!("{gateway}/api/v1/models"))?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "invalid gateway URL"
    );
    // The browser retries this route and allows five seconds per attempt.
    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .get(url)
        .header(header::ACCEPT, "application/json")
        .send()
        .await?;
    ensure!(
        response.status().is_success(),
        "gateway returned {}",
        response.status()
    );
    let body = to_bytes(
        Body::from_stream(response.bytes_stream()),
        MAX_CATALOG_BYTES,
    )
    .await?;
    // Keep the original JSON, including fields the agent's typed catalog doesn't use.
    serde_json::from_slice::<serde::de::IgnoredAny>(&body)?;
    Ok(body)
}

#[cfg(test)]
mod tests;
