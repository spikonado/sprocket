use axum::Json;
use axum::extract::{Path, State};
use axum::routing::{get, post};
use serde::Deserialize;
use sprocket_host::integration::BundleStatus;

use crate::AppState;
use crate::routes::api_error::ApiError;
use crate::routes::session::{AuthorizedJson, AuthorizedQuery, UserScoped};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UserRequest {
    user_id: String,
}

impl UserScoped for UserRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CodeRequest {
    user_id: String,
    code: String,
}

impl UserScoped for CodeRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/integrations/bundles", get(list))
        .route("/integrations/{id}", get(status))
        .route("/integrations/{id}/install", post(install))
        .route("/integrations/{id}/update", post(update))
        .route("/integrations/{id}/sign-in/code", post(submit_code))
        .route("/integrations/{id}/sign-in/cancel", post(cancel_sign_in))
        .route("/integrations/{id}/uninstall", post(uninstall))
}

async fn list(
    State(state): State<AppState>,
    AuthorizedQuery(_): AuthorizedQuery<UserRequest>,
) -> Json<Vec<BundleStatus>> {
    Json(state.host.integration_bundle_statuses().await)
}

async fn status(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedQuery(_): AuthorizedQuery<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    current(&state, &id).await
}

async fn install(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    state
        .host
        .start_integration_setup(&id)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    state
        .host
        .start_integration_update(&id)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn submit_code(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(request): AuthorizedJson<CodeRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    state
        .host
        .submit_integration_code(&id, &request.code)
        .await
        .map_err(ApiError::bad_request)?;
    current(&state, &id).await
}

async fn cancel_sign_in(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    state.host.cancel_integration_sign_in(&id);
    current(&state, &id).await
}

async fn uninstall(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    // A spawned uninstall still finishes and resets its activity if the client disconnects.
    tokio::spawn(async move {
        state
            .host
            .uninstall_integration(&id)
            .await
            .map_err(ApiError::bad_request)?;
        current(&state, &id).await
    })
    .await
    .map_err(|error| ApiError::internal(error.into()))?
}

async fn current(state: &AppState, id: &str) -> Result<Json<BundleStatus>, ApiError> {
    state
        .host
        .integration_bundle_status(id)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}
