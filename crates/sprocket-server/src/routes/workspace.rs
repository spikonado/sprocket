mod image;
mod media;
mod model;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use axum::Json;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use futures::StreamExt;
use futures::stream::BoxStream;
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::routes::api_error::ApiError;
use crate::routes::session::MachineSession;
use sprocket_host::project_attachments::{
    AttachProjectRequest, ProjectAttachmentRecord, WorkspacePathResolution, resolve_workspace_path,
};
use sprocket_host::workspace_search::{PathListing, SearchOutcome};
use sprocket_workspace::{
    BUILTIN_SKILLS, FilesystemBrowseResult, LocalFolders, MAX_EDITABLE_FILE_BYTES,
    WorkspaceEntryKind, WorkspaceFileContent, WorkspaceFileWrite, browse_filesystem,
    create_workspace_entry, default_user_skills_dirs, delete_workspace_entry, find_local_folders,
    load_workspace_skills, read_workspace_bytes, read_workspace_file, rename_workspace_entry,
    workspace_entry_kind, write_workspace_file,
};

/// JSON escaping can grow content up to 6x (`\u0000`), plus room for the other fields.
const WRITE_BODY_LIMIT: usize = MAX_EDITABLE_FILE_BYTES as usize * 6 + 64 * 1024;
const DISK_CHECK_INTERVAL: Duration = Duration::from_secs(1);
const SCANNING_CHECK_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspacePathResolutionRequest {
    workspace_path: String,
    #[serde(default)]
    create_if_missing: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilesystemBrowseRequest {
    path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSkillsRequest {
    workspace_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveProjectRequest {
    workspace_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSearchRequest {
    workspace_path: String,
    query: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceFilesWatchRequest {
    workspace_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceEntryRequest {
    workspace_path: String,
    path: String,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum DiskEvent<T> {
    Snapshot(T),
    Error { message: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceFileWriteRequest {
    workspace_path: String,
    path: String,
    content: String,
    expected_version: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceEntryCreateRequest {
    workspace_path: String,
    path: String,
    directory: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceEntryRenameRequest {
    workspace_path: String,
    from: String,
    to: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkillSummary {
    name: String,
    description: String,
    disable_model_invocation: bool,
}

#[derive(Debug, Serialize)]
struct WorkspaceEntryResponse {
    kind: WorkspaceEntryKind,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceSkillsResponse {
    skills: Vec<SkillSummary>,
    warnings: Vec<String>,
}

pub fn routes() -> axum::Router<AppState> {
    axum::Router::new()
        .route(
            "/workspace/projects",
            get(list_projects)
                .post(attach_project)
                .delete(remove_project),
        )
        .route("/workspace/resolve", post(resolve_path))
        .route("/workspace/browse", post(browse_path))
        .route("/workspace/folders", get(list_local_folders))
        .route("/workspace/skills", post(list_skills))
        .route("/workspace/search", post(search_workspace))
        .route("/workspace/entry", post(entry_kind))
        .route(
            "/workspace/file/write",
            post(write_file).layer(DefaultBodyLimit::max(WRITE_BODY_LIMIT)),
        )
        .route("/workspace/file/create", post(create_entry))
        .route("/workspace/file/rename", post(rename_entry))
        .route("/workspace/file/delete", post(delete_entry))
        .route("/workspace/file/kicad-models", post(kicad_models))
        .route("/workspace/file/kicad-scene", post(kicad_scene))
        .route("/workspace/file/kicad-schematic", post(kicad_schematic))
        .route(
            "/workspace/file/kicad-schematic-nets",
            post(kicad_schematic_nets),
        )
        .route("/workspace/image", get(image::local_image))
        .route("/workspace/media", get(media::local_media))
        .route("/workspace/model", get(model::local_model))
}

/// A file a viewer shows. The path may point outside the workspace.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalFileRequest {
    workspace_path: Option<PathBuf>,
    path: PathBuf,
}

struct LocalFile {
    path: PathBuf,
    file: std::fs::File,
    len: u64,
}

impl LocalFileRequest {
    fn open(self) -> anyhow::Result<LocalFile> {
        let path = match self.workspace_path {
            Some(workspace_path) => workspace_path.join(self.path),
            None => self.path,
        };
        anyhow::ensure!(
            path.is_absolute(),
            "local file path must resolve to an absolute path"
        );

        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NONBLOCK);
        }
        let file = options.open(&path).context("failed to open local file")?;
        let metadata = file.metadata().context("failed to inspect local file")?;
        anyhow::ensure!(metadata.is_file(), "local file is not a regular file");
        Ok(LocalFile {
            path,
            file,
            len: metadata.len(),
        })
    }
}

async fn in_workspace<T: Send + 'static>(
    workspace_path: String,
    operation: impl FnOnce(&std::path::Path) -> anyhow::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(move || {
        let resolution = resolve_workspace_path(&workspace_path, false)?;
        operation(std::path::Path::new(&resolution.workspace_path))
    })
    .await
    .map_err(|error| ApiError::internal(error.into()))?
    .map_err(ApiError::bad_request)
}

async fn workspace_root(workspace_path: String) -> Result<std::path::PathBuf, ApiError> {
    in_workspace(workspace_path, |root| Ok(root.to_path_buf())).await
}

async fn entry_kind(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceEntryRequest>,
) -> Result<Json<WorkspaceEntryResponse>, ApiError> {
    in_workspace(payload.workspace_path, move |root| {
        workspace_entry_kind(root, &payload.path)
    })
    .await
    .map(|kind| Json(WorkspaceEntryResponse { kind }))
}

pub(crate) fn file_events(
    request: WorkspaceEntryRequest,
) -> BoxStream<'static, DiskEvent<WorkspaceFileContent>> {
    disk_changes(
        move || {
            let WorkspaceEntryRequest {
                workspace_path,
                path,
            } = request.clone();
            in_workspace(workspace_path, move |root| read_workspace_file(root, &path))
        },
        |content| (content.version.clone(), DISK_CHECK_INTERVAL),
    )
}

pub(crate) fn file_list_events(
    state: &AppState,
    request: WorkspaceFilesWatchRequest,
) -> BoxStream<'static, DiskEvent<PathListing>> {
    let search = Arc::clone(&state.host.workspace_search);
    disk_changes(
        move || {
            let search = Arc::clone(&search);
            let workspace_path = request.workspace_path.clone();
            async move {
                let root = workspace_root(workspace_path).await?;
                search.list_paths(root).await.map_err(ApiError::bad_request)
            }
        },
        |listing| {
            let fingerprint = format!("{}:{}", listing.content_hash(), listing.scanning);
            let wait = if listing.scanning {
                SCANNING_CHECK_INTERVAL
            } else {
                DISK_CHECK_INTERVAL
            };
            (fingerprint, wait)
        },
    )
}

/// Re-reads on a timer and sends only changes. The file list comes from fff's
/// in-memory index, which its watcher keeps current. Its watch callbacks skip
/// git-status-only changes and stop silently when the picker is evicted, so a
/// cheap re-read is more reliable than subscribing to them.
fn disk_changes<T, Read, Reading>(
    read: Read,
    fingerprint: fn(&T) -> (String, Duration),
) -> BoxStream<'static, DiskEvent<T>>
where
    T: Send + 'static,
    Read: Fn() -> Reading + Send + 'static,
    Reading: std::future::Future<Output = Result<T, ApiError>> + Send,
{
    futures::stream::unfold(
        (read, None::<Result<String, String>>, Duration::ZERO),
        move |(read, last, mut wait)| async move {
            loop {
                tokio::time::sleep(wait).await;
                let (event, key) = match read().await {
                    Ok(value) => {
                        let (key, next_wait) = fingerprint(&value);
                        wait = next_wait;
                        (DiskEvent::Snapshot(value), Ok(key))
                    }
                    Err(error) => {
                        wait = DISK_CHECK_INTERVAL;
                        let message = error.to_string();
                        (
                            DiskEvent::Error {
                                message: message.clone(),
                            },
                            Err(message),
                        )
                    }
                };
                if last.as_ref() != Some(&key) {
                    return Some((event, (read, Some(key), wait)));
                }
            }
        },
    )
    .boxed()
}

async fn kicad_models(
    MachineSession: MachineSession,
    State(state): State<AppState>,
    Json(payload): Json<WorkspaceEntryRequest>,
) -> Result<Response, ApiError> {
    let board = in_workspace(payload.workspace_path, move |root| {
        read_workspace_bytes(root, &payload.path)
    })
    .await?;
    let models = state
        .host
        .kicad
        .export_models(board)
        .await
        .map_err(ApiError::bad_request)?;
    let Some(models) = models else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    Ok((
        [(header::CONTENT_TYPE, "model/gltf-binary")],
        Bytes::from_owner(models),
    )
        .into_response())
}

async fn kicad_scene(
    MachineSession: MachineSession,
    State(state): State<AppState>,
    Json(payload): Json<WorkspaceEntryRequest>,
) -> Result<([(header::HeaderName, String); 2], Bytes), ApiError> {
    let board = in_workspace(payload.workspace_path, move |root| {
        read_workspace_bytes(root, &payload.path)
    })
    .await?;
    let version = board.version.clone();
    let scene = state
        .host
        .kicad_scenes
        .scene(board)
        .await
        .map_err(ApiError::bad_request)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
            (header::HeaderName::from_static("x-file-version"), version),
        ],
        Bytes::from_owner(scene),
    ))
}

async fn kicad_schematic(
    MachineSession: MachineSession,
    State(state): State<AppState>,
    Json(payload): Json<WorkspaceEntryRequest>,
) -> Result<([(header::HeaderName, String); 2], Bytes), ApiError> {
    let scene = schematic_scene(&state, payload).await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
            (
                header::HeaderName::from_static("x-file-version"),
                scene.version.clone(),
            ),
        ],
        Bytes::from_owner(Arc::clone(&scene.bytes)),
    ))
}

async fn kicad_schematic_nets(
    MachineSession: MachineSession,
    State(state): State<AppState>,
    Json(payload): Json<WorkspaceEntryRequest>,
) -> Result<([(header::HeaderName, &'static str); 1], Bytes), ApiError> {
    let workspace = workspace_root(payload.workspace_path.clone()).await?;
    let scene = schematic_scene(&state, payload).await?;
    let nets = state
        .host
        .kicad
        .schematic_nets(&workspace, scene)
        .await
        .map_err(ApiError::bad_request)?;
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        Bytes::from_owner(nets),
    ))
}

async fn schematic_scene(
    state: &AppState,
    request: WorkspaceEntryRequest,
) -> Result<Arc<sprocket_host::kicad_scenes::SchematicScene>, ApiError> {
    let workspace = workspace_root(request.workspace_path).await?;
    // A project opens the root sheet named after it.
    let root = match request.path.strip_suffix(".kicad_pro") {
        Some(stem) => format!("{stem}.kicad_sch"),
        None => request.path,
    };
    state
        .host
        .kicad_scenes
        .schematic(workspace, root)
        .await
        .map_err(ApiError::bad_request)
}

#[derive(Serialize)]
pub(crate) struct SchematicVersion {
    version: String,
}

/// Sends the schematic's combined version whenever one of its files changes. Checking
/// re-encodes a changed schematic, so the viewer's next fetch is a cache hit.
pub(crate) fn schematic_events(
    state: &AppState,
    request: WorkspaceEntryRequest,
) -> BoxStream<'static, DiskEvent<SchematicVersion>> {
    let state = state.clone();
    disk_changes(
        move || {
            let state = state.clone();
            let request = request.clone();
            async move {
                let scene = schematic_scene(&state, request).await?;
                Ok(SchematicVersion {
                    version: scene.version.clone(),
                })
            }
        },
        |scene| (scene.version.clone(), DISK_CHECK_INTERVAL),
    )
}

async fn write_file(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceFileWriteRequest>,
) -> Result<Json<WorkspaceFileWrite>, ApiError> {
    let root = in_workspace(payload.workspace_path, |root| Ok(root.to_owned())).await?;
    write_workspace_file(
        root,
        payload.path,
        payload.content,
        payload.expected_version,
    )
    .await
    .map(Json)
    .map_err(ApiError::bad_request)
}

async fn create_entry(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceEntryCreateRequest>,
) -> Result<Json<()>, ApiError> {
    in_workspace(payload.workspace_path, move |root| {
        create_workspace_entry(root, &payload.path, payload.directory)
    })
    .await
    .map(Json)
}

async fn rename_entry(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceEntryRenameRequest>,
) -> Result<Json<()>, ApiError> {
    in_workspace(payload.workspace_path, move |root| {
        rename_workspace_entry(root, &payload.from, &payload.to)
    })
    .await
    .map(Json)
}

async fn delete_entry(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceEntryRequest>,
) -> Result<Json<()>, ApiError> {
    in_workspace(payload.workspace_path, move |root| {
        delete_workspace_entry(root, &payload.path)
    })
    .await
    .map(Json)
}

async fn search_workspace(
    State(state): State<AppState>,
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceSearchRequest>,
) -> Result<Json<SearchOutcome>, ApiError> {
    let root = workspace_root(payload.workspace_path).await?;
    state
        .host
        .workspace_search
        .search(root, payload.query)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn list_projects(
    State(state): State<AppState>,
    MachineSession: MachineSession,
) -> Result<Json<Vec<ProjectAttachmentRecord>>, ApiError> {
    let projects = state
        .host
        .project_attachments
        .list()
        .await
        .map_err(ApiError::internal)?;
    state.host.spawn_repository_key_moves(&projects);
    Ok(Json(projects))
}

async fn attach_project(
    State(state): State<AppState>,
    MachineSession: MachineSession,
    Json(payload): Json<AttachProjectRequest>,
) -> Result<Json<ProjectAttachmentRecord>, ApiError> {
    let project = state
        .host
        .project_attachments
        .attach(payload)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(project))
}

async fn remove_project(
    State(state): State<AppState>,
    MachineSession: MachineSession,
    Json(payload): Json<RemoveProjectRequest>,
) -> Result<Json<()>, ApiError> {
    state
        .host
        .project_attachments
        .remove(&payload.workspace_path)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(()))
}

async fn resolve_path(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspacePathResolutionRequest>,
) -> Result<Json<WorkspacePathResolution>, ApiError> {
    let resolution = resolve_workspace_path(&payload.workspace_path, payload.create_if_missing)
        .map_err(ApiError::bad_request)?;
    Ok(Json(resolution))
}

async fn browse_path(
    MachineSession: MachineSession,
    Json(payload): Json<FilesystemBrowseRequest>,
) -> Result<Json<FilesystemBrowseResult>, ApiError> {
    tokio::task::spawn_blocking(move || browse_filesystem(&payload.path))
        .await
        .map_err(|error| ApiError::internal(error.into()))?
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn list_local_folders(
    State(state): State<AppState>,
    MachineSession: MachineSession,
) -> Result<Json<LocalFolders>, ApiError> {
    let projects = state
        .host
        .project_attachments
        .list()
        .await
        .map_err(ApiError::internal)?;
    let known_projects: Vec<_> = projects
        .into_iter()
        .map(|project| project.workspace_path.into())
        .collect();
    tokio::task::spawn_blocking(move || find_local_folders(&known_projects))
        .await
        .map_err(|error| ApiError::internal(error.into()))?
        .map(Json)
        .map_err(ApiError::internal)
}

async fn list_skills(
    MachineSession: MachineSession,
    Json(payload): Json<WorkspaceSkillsRequest>,
) -> Result<Json<WorkspaceSkillsResponse>, ApiError> {
    let resolution =
        resolve_workspace_path(&payload.workspace_path, false).map_err(ApiError::bad_request)?;
    let loaded = load_workspace_skills(
        std::path::Path::new(&resolution.workspace_path),
        &default_user_skills_dirs(),
        BUILTIN_SKILLS,
    );
    let skills = loaded
        .skills
        .into_iter()
        .map(|skill| SkillSummary {
            name: skill.name,
            description: skill.description,
            disable_model_invocation: skill.disable_model_invocation,
        })
        .collect();
    Ok(Json(WorkspaceSkillsResponse {
        skills,
        warnings: loaded.warnings,
    }))
}
