use std::time::Duration;

use anyhow::ensure;
use axum::body::{Body, to_bytes};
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
    let body = public_catalog(&gateway).await.map_err(|error| {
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

async fn public_catalog(gateway: &str) -> anyhow::Result<Vec<u8>> {
    let mut catalog = fetch_catalog(gateway).await?;
    sprocket_agent::add_served_by(&mut catalog).await?;
    Ok(serde_json::to_vec(&catalog)?)
}

async fn fetch_catalog(gateway: &str) -> anyhow::Result<serde_json::Value> {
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
    // Untyped, so the UI keeps fields the agent's typed catalog doesn't use.
    Ok(serde_json::from_slice(&body)?)
}

#[cfg(test)]
mod tests;
