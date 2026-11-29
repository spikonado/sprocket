use axum::Json;
use axum::extract::{Path, State};
use axum::routing::{get, post};
use serde::Deserialize;
use sprocket_host::integration::{BundleStatus, SetupState, bundle};
use sprocket_host::integration_preferences::IntegrationPreference;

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

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/integrations", get(preferences))
        .route("/integrations/enabled", post(set_enabled))
        .route("/integrations/bundles", get(list))
        .route("/integrations/{id}/install", post(install))
        .route("/integrations/{id}/uninstall", post(uninstall))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnableRequest {
    user_id: String,
    id: String,
    enabled: bool,
}

impl UserScoped for EnableRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

async fn preferences(
    State(state): State<AppState>,
    AuthorizedQuery(request): AuthorizedQuery<UserRequest>,
) -> Result<Json<Vec<IntegrationPreference>>, ApiError> {
    state
        .host
        .integration_preferences(&request.user_id)
        .await
        .map(Json)
        .map_err(ApiError::internal)
}

async fn set_enabled(
    State(state): State<AppState>,
    AuthorizedJson(request): AuthorizedJson<EnableRequest>,
) -> Result<Json<Vec<IntegrationPreference>>, ApiError> {
    state
        .host
        .set_integration_enabled(&request.user_id, &request.id, request.enabled)
        .await
        .map(Json)
        .map_err(ApiError::internal)
}

async fn list(
    State(state): State<AppState>,
    AuthorizedQuery(request): AuthorizedQuery<UserRequest>,
) -> Result<Json<Vec<BundleStatus>>, ApiError> {
    state
        .host
        .integration_bundle_statuses(&request.user_id)
        .await
        .map(Json)
        .map_err(ApiError::internal)
}

async fn install(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(request): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    if !bundle(&id).is_some_and(|bundle| bundle.installer.is_some()) {
        return Err(ApiError::bad_request(anyhow::anyhow!(
            "Integration '{id}' has no local installer."
        )));
    }
    let mut status = state
        .host
        .integration_bundle_status(&request.user_id, &id)
        .await
        .map_err(ApiError::internal)?;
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
    AuthorizedJson(request): AuthorizedJson<UserRequest>,
) -> Result<Json<BundleStatus>, ApiError> {
    state
        .host
        .uninstall_integration(&id)
        .await
        .map_err(ApiError::bad_request)?;
    state
        .host
        .integration_bundle_status(&request.user_id, &id)
        .await
        .map(Json)
        .map_err(ApiError::internal)
}
