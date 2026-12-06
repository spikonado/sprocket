use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use sprocket_host::grok_credentials::{LoginStart, ServiceStatus};

use crate::AppState;
use crate::routes::api_error::ApiError;
use crate::routes::session::{AuthorizedJson, AuthorizedQuery, UserScoped};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UserRequest {
    user_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CancelLoginRequest {
    user_id: String,
    login_id: String,
}

#[derive(Serialize)]
struct Disconnected {
    warning: Option<String>,
}

impl UserScoped for UserRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

impl UserScoped for CancelLoginRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/grok", get(status))
        .route("/grok/login/start", post(start_login))
        .route("/grok/login/cancel", post(cancel_login))
        .route("/grok/disconnect", post(disconnect))
        .layer(axum::middleware::map_response(
            |mut response: axum::response::Response| async move {
                response.headers_mut().insert(
                    header::CACHE_CONTROL,
                    axum::http::HeaderValue::from_static("no-store"),
                );
                response
            },
        ))
}

async fn status(
    State(state): State<AppState>,
    AuthorizedQuery(request): AuthorizedQuery<UserRequest>,
) -> Result<Json<ServiceStatus>, ApiError> {
    Ok(Json(
        state
            .host
            .grok_credentials
            .status(&request.user_id)
            .await
            .map_err(ApiError::bad_request)?,
    ))
}

async fn start_login(
    State(state): State<AppState>,
    AuthorizedJson(request): AuthorizedJson<UserRequest>,
) -> Result<Json<LoginStart>, ApiError> {
    let login = state
        .host
        .grok_credentials
        .start_login(&request.user_id)
        .await
        .map_err(|error| ApiError::bad_request(anyhow::anyhow!("{error:#}")))?;
    Ok(Json(login))
}

async fn cancel_login(
    State(state): State<AppState>,
    AuthorizedJson(request): AuthorizedJson<CancelLoginRequest>,
) -> StatusCode {
    state
        .host
        .grok_credentials
        .cancel_login(&request.user_id, &request.login_id)
        .await;
    StatusCode::NO_CONTENT
}

async fn disconnect(
    State(state): State<AppState>,
    AuthorizedJson(request): AuthorizedJson<UserRequest>,
) -> Result<Json<Disconnected>, ApiError> {
    let service = Arc::clone(&state.host.grok_credentials);
    let warning = tokio::spawn(async move { service.disconnect(&request.user_id).await })
        .await
        .map_err(|_| ApiError::internal(anyhow::anyhow!("Sign-out task stopped.")))?
        .map_err(ApiError::bad_request)?;
    Ok(Json(Disconnected { warning }))
}

#[cfg(test)]
mod tests;
