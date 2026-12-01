use std::collections::BTreeMap;
use std::time::Duration;

use anyhow::anyhow;
use axum::Json;
use axum::extract::State;
use axum::routing::post;
use convex::Value;
use futures::StreamExt;
use futures::stream::{BoxStream, unfold};
use serde::Deserialize;
use tokio::sync::broadcast;
use tokio::time::timeout;

use crate::AppState;
use crate::routes::api_error::ApiError;
use crate::routes::events::Authorized;
use crate::routes::session::{AuthorizedJson, UserScoped};
use sprocket_host::artifact_watch::{ArtifactWatchEvent, LocalArtifact, is_native_account_revoked};

const AUTHORIZE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ArtifactWatchRequest {
    user_id: String,
    repository_key: String,
    workspace_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ArtifactRequest {
    user_id: String,
    repository_key: String,
    workspace_path: Option<String>,
    artifact_id: String,
}

impl UserScoped for ArtifactWatchRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

impl UserScoped for ArtifactRequest {
    fn user_id(&self) -> &str {
        &self.user_id
    }
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/artifacts/open", post(open_handler))
        .route("/artifacts/delete", post(delete_handler))
}

async fn open_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<ArtifactRequest>,
) -> Result<Json<Option<LocalArtifact>>, ApiError> {
    let repository_key = payload.repository_key.trim();
    let artifact_id = payload.artifact_id.trim();
    if repository_key.is_empty() || artifact_id.is_empty() {
        return Err(ApiError::bad_request(anyhow!(
            "repositoryKey and artifactId are required"
        )));
    }
    let artifact = timeout(
        AUTHORIZE_TIMEOUT,
        state
            .host
            .artifact_watchers
            .open_artifact(&payload.user_id, repository_key, artifact_id),
    )
    .await
    .map_err(|_| ApiError::bad_request(anyhow!("artifact open timed out")))?
    .map_err(cloud_error)?;
    Ok(Json(artifact))
}

async fn delete_handler(
    State(state): State<AppState>,
    AuthorizedJson(payload): AuthorizedJson<ArtifactRequest>,
) -> Result<Json<()>, ApiError> {
    let repository_key = payload.repository_key.trim();
    let artifact_id = payload.artifact_id.trim();
    if repository_key.is_empty() || artifact_id.is_empty() {
        return Err(ApiError::bad_request(anyhow!(
            "repositoryKey and artifactId are required"
        )));
    }
    let workspace = std::path::Path::new(payload.workspace_path.as_deref().unwrap_or(""));
    let store = state
        .host
        .artifact_watchers
        .bindings(&payload.user_id, workspace);
    let mut bindings = store.lock().await.map_err(ApiError::internal)?;
    let args = BTreeMap::from([
        ("repositoryKey".into(), Value::String(repository_key.into())),
        ("artifactId".into(), Value::String(artifact_id.into())),
    ]);
    timeout(AUTHORIZE_TIMEOUT, async {
        let client = state.host.convex_client_for(&payload.user_id).await?;
        client
            .mutate::<serde_json::Value>("artifacts:deleteArtifact", args)
            .await
    })
    .await
    .map_err(|_| ApiError::bad_request(anyhow!("artifact deletion timed out")))?
    .map_err(cloud_error)?;
    bindings
        .mark_pending_deletion(artifact_id)
        .await
        .map_err(ApiError::internal)?;
    bindings
        .delete_artifact(workspace, artifact_id)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(()))
}

pub(crate) async fn watch_events(
    state: &AppState,
    request: Authorized<ArtifactWatchRequest>,
) -> Result<BoxStream<'static, ArtifactWatchEvent>, ApiError> {
    let payload = request.into_inner();
    let repository_key = payload.repository_key.trim();
    if repository_key.is_empty() {
        return Err(ApiError::bad_request(anyhow!("repositoryKey is required")));
    }
    state
        .host
        .native_auth
        .require_user(&payload.user_id)
        .await
        .map_err(cloud_error)?;
    let session = state
        .host
        .artifact_watchers
        .open(
            &payload.user_id,
            repository_key,
            payload.workspace_path.as_deref().unwrap_or(""),
        )
        .await;
    let stream = unfold(
        (true, session.latest_event(), session),
        |(first, last, mut session)| async move {
            if first && let Some(event) = last.clone() {
                return Some((event, (false, last, session)));
            }
            loop {
                match session.receiver().recv().await {
                    Ok(event) if last.as_ref() == Some(&event) => continue,
                    Ok(event) => {
                        return Some((event.clone(), (false, Some(event), session)));
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        if let Some(event) = session.latest_event() {
                            if last.as_ref() == Some(&event) {
                                continue;
                            }
                            return Some((event.clone(), (false, Some(event), session)));
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        },
    );
    Ok(stream.boxed())
}

fn cloud_error(error: anyhow::Error) -> ApiError {
    if is_native_account_revoked(&error) {
        ApiError::unauthorized(error)
    } else {
        ApiError::bad_request(error)
    }
}

#[cfg(test)]
mod tests;
