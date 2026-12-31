use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;

use super::api_error::{ApiError, no_store};
use crate::AppState;

pub(crate) fn routes() -> axum::Router<AppState> {
    axum::Router::new().route("/model-catalog", get(model_catalog))
}

async fn model_catalog(State(state): State<AppState>) -> Result<Response, ApiError> {
    let catalog = state.host.gateway.served_catalog().await.map_err(|error| {
        ApiError::with_status(
            StatusCode::BAD_GATEWAY,
            error.context("AI gateway catalog unavailable"),
        )
    })?;
    Ok(no_store(Json(catalog)))
}
