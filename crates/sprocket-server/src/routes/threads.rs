use std::collections::BTreeMap;

use axum::Json;
use axum::extract::State;
use axum::routing::post;
use convex::Value;
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::routes::api_error::ApiError;
use crate::routes::session::{AuthorizedJson, UserScoped};
use crate::routes::transcript::deserialize_path_safe_id;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UserRequest {
    user_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CancelRequest {
    user_id: String,
    run_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LifecycleRequest {
    user_id: String,
    thread_id: String,
}

impl UserScoped for UserRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

impl UserScoped for CancelRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

impl UserScoped for LifecycleRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocalCopyRequest {
    user_id: String,
    #[serde(deserialize_with = "deserialize_path_safe_id")]
    thread_id: String,
}

impl UserScoped for LocalCopyRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

#[derive(Serialize)]
struct LocalCopiesResponse {
    threads: Vec<LocalOnlyThread>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalOnlyThread {
    thread_id: String,
    title: Option<String>,
    repository_key: String,
    last_message_at: u64,
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/threads/lifecycle", post(lifecycle_handler))
        .route("/threads/cancel", post(cancel_handler))
        .route("/threads/title/regenerate", post(regenerate_title_handler))
        .route("/threads/local-copies", post(local_copies_handler))
        .route(
            "/threads/local-copies/delete",
            post(delete_local_copy_handler),
        )
        .route(
            "/threads/account-session/start",
            post(start_account_session_handler),
        )
        .route(
            "/threads/account-session/end",
            post(end_account_session_handler),
        )
}

fn thread_args(thread_id: String) -> BTreeMap<String, Value> {
    BTreeMap::from([("threadId".into(), Value::String(thread_id))])
}

async fn lifecycle_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<LifecycleRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let result = state
        .host
        .convex_client_for(&payload.user_id)
        .await
        .map_err(ApiError::bad_request)?
        .query(
            "chat:selectedThreadLifecycle",
            thread_args(payload.thread_id),
        )
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(result))
}
async fn cancel_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<CancelRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let args = BTreeMap::from([("runId".into(), Value::String(payload.run_id))]);
    let result = state
        .host
        .convex_client_for(&payload.user_id)
        .await
        .map_err(ApiError::bad_request)?
        .mutate("agentRuntime:requestCancellation", args)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(result))
}

async fn regenerate_title_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<LifecycleRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    sprocket_host::thread_titles::regenerate(&state.host, &payload.user_id, &payload.thread_id)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(serde_json::Value::Null))
}

async fn local_copies_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<UserRequest>,
) -> Result<Json<LocalCopiesResponse>, ApiError> {
    let threads = state
        .host
        .transcript
        .local_only_threads(&payload.user_id)
        .await
        .map_err(|error| ApiError::internal_with("failed to list local threads", error))?
        .into_iter()
        .map(|(thread_id, copy)| LocalOnlyThread {
            thread_id,
            title: copy.title,
            repository_key: copy.repository_key,
            last_message_at: copy.last_message_at,
        })
        .collect();
    Ok(Json(LocalCopiesResponse { threads }))
}

async fn delete_local_copy_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<LocalCopyRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    state
        .host
        .transcript
        .remove_thread(&payload.user_id, &payload.thread_id)
        .await
        .map_err(|error| ApiError::internal_with("failed to delete the local thread", error))?;
    state
        .thread_rows
        .forget(&payload.user_id, &payload.thread_id);
    Ok(Json(serde_json::Value::Null))
}

async fn start_account_session_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<UserRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    state
        .host
        .machines
        .register(&payload.user_id)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(serde_json::Value::Null))
}

async fn end_account_session_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<UserRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    state
        .host
        .machines
        .end(&payload.user_id)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(serde_json::Value::Null))
}
