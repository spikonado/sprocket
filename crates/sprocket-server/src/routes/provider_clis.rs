use axum::Json;
use axum::extract::{Path, State};
use axum::routing::{get, post};
use serde::Deserialize;
use sprocket_host::cli_install::CliUpdate;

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
        .route("/provider-clis", get(list))
        .route("/provider-clis/{id}/update", post(update))
}

async fn list(
    State(state): State<AppState>,
    AuthorizedQuery(_): AuthorizedQuery<UserRequest>,
) -> Json<Vec<CliUpdate>> {
    Json(state.host.provider_cli_updates().await)
}

async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    AuthorizedJson(_): AuthorizedJson<UserRequest>,
) -> Result<Json<CliUpdate>, ApiError> {
    state
        .host
        .start_provider_cli_update(&id)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}
