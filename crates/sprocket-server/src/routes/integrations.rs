use axum::Json;
use axum::extract::{Path, State};
use axum::routing::{get, post};
use serde::Deserialize;
use sprocket_host::integration::{BundleStatus, SetupState};
use sprocket_host::integration_setup::IntegrationSetup;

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
struct SetupRequest {
    user_id: String,
    setup_id: String,
}

impl UserScoped for SetupRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetupInput {
    user_id: String,
    setup_id: String,
    value: String,
}

impl UserScoped for SetupInput {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/integrations/bundles", get(list))
        .route("/integrations/{id}/install", post(install))
        .route("/integrations/{id}/uninstall", post(uninstall))
        .route(
            "/integrations/{id}/setup",
            get(setup_status).post(start_setup),
        )
        .route("/integrations/{id}/setup/complete", post(complete_setup))
        .route("/integrations/{id}/setup/cancel", post(cancel_setup))
        .route("/integrations/{id}/setup/input", post(submit_setup_input))
}

async fn setup_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedQuery(_): AuthorizedQuery<UserRequest>,
) -> Json<Option<IntegrationSetup>> {
    Json(state.host.integration_setup(&id).await)
}

async fn start_setup(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<IntegrationSetup>, ApiError> {
    state
        .host
        .start_integration_setup(&id)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn complete_setup(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(request): AuthorizedJson<SetupRequest>,
) -> Result<Json<IntegrationSetup>, ApiError> {
    state
        .host
        .complete_integration_setup(&id, &request.setup_id)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn cancel_setup(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(request): AuthorizedJson<SetupRequest>,
) -> Result<Json<IntegrationSetup>, ApiError> {
    tokio::spawn(async move {
        state
            .host
            .cancel_integration_setup(&id, &request.setup_id)
            .await
            .map(Json)
            .map_err(ApiError::bad_request)
    })
    .await
    .map_err(|error| ApiError::internal(error.into()))?
}

async fn submit_setup_input(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(request): AuthorizedJson<SetupInput>,
) -> Result<Json<IntegrationSetup>, ApiError> {
    state
        .host
        .submit_integration_setup_input(&id, &request.setup_id, &request.value)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn list(
    State(state): State<AppState>,
    AuthorizedQuery(_): AuthorizedQuery<UserRequest>,
) -> Json<Vec<BundleStatus>> {
    Json(state.host.integration_bundle_statuses().await)
}

async fn install(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    let mut status = state
        .host
        .integration_software_status(&id)
        .await
        .map_err(ApiError::bad_request)?;
    tokio::spawn(async move {
        if let Err(error) = state.host.install_integration(&id).await {
            tracing::warn!("Integration {id} setup failed: {error:#}");
        }
    });
    status.state = SetupState::Installing;
    status.error = None;
    Ok(Json(status))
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
        state
            .host
            .integration_bundle_status(&id)
            .await
            .map(Json)
            .map_err(ApiError::internal)
    })
    .await
    .map_err(|error| ApiError::internal(error.into()))?
}
