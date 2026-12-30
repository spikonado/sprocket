use axum::Json;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;

use super::api_error::{ApiError, no_store};
use super::run_settings::gateway_url;
use crate::AppState;

pub(crate) fn routes() -> axum::Router<AppState> {
    axum::Router::new().route("/model-catalog", get(model_catalog))
}

async fn model_catalog() -> Result<Response, ApiError> {
    let gateway = gateway_url().map_err(ApiError::internal)?;
    let catalog = sprocket_agent::served_catalog(&gateway)
        .await
        .map_err(|error| {
            ApiError::with_status(
                StatusCode::BAD_GATEWAY,
                error.context("AI gateway catalog unavailable"),
            )
        })?;
    Ok(no_store(Json(catalog)))
}
