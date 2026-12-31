use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use rig::tool::ToolExecutionError;
use sprocket_workspace::{
    CommandSessionManager, WorkspaceCancellation, WorkspaceOperationCancelled,
};

use crate::convex::RuntimeClient;
use crate::hooks::ToolCallTracker;

/// Rig's default `map_error` downcast keeps this error's message instead of
/// redacting it to "the tool failed".
pub(super) fn tool_failure(message: impl Into<String>) -> ToolExecutionError {
    ToolExecutionError::other(message.into())
}

pub(super) fn cancelled_error() -> ToolExecutionError {
    ToolExecutionError::cancelled("Tool execution was cancelled.")
}

pub(super) async fn cancelled_read<T>(
    cancellation: &WorkspaceCancellation,
    read: impl Future<Output = Result<T, ToolExecutionError>>,
) -> Result<T, ToolExecutionError> {
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => Err(cancelled_error()),
        result = read => result,
    }
}

#[derive(Clone)]
pub(crate) struct WorkingDirectory(Arc<RwLock<PathBuf>>);

impl WorkingDirectory {
    pub(super) fn new(path: PathBuf) -> Self {
        Self(Arc::new(RwLock::new(path)))
    }

    pub(crate) fn get(&self) -> PathBuf {
        self.0
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub(super) fn set(&self, path: PathBuf) {
        *self
            .0
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = path;
    }
}

#[derive(Clone)]
pub(super) struct AgentToolContext {
    pub(super) runtime: RuntimeClient,
    pub(super) run_id: String,
    pub(super) claim_id: String,
    pub(super) user_id: String,
    pub(super) workspace_root: PathBuf,
    pub(super) cwd: WorkingDirectory,
    pub(super) transcript_dir: PathBuf,
    pub(super) gateway: Arc<crate::ModelGateway>,
    pub(super) transcript_store: Option<Arc<sprocket_transcript::TranscriptStore>>,
    pub(super) artifact_bindings: sprocket_workspace::artifact_bindings::ArtifactBindings,
    pub(super) supports_images: bool,
    pub(super) tool_call_tracker: ToolCallTracker,
    pub(super) command_sessions: CommandSessionManager,
    pub(super) command_cursors: super::commands::CommandCursors,
    pub(super) max_yield_ms: u64,
    pub(super) question_polls: super::questions::QuestionPolls,
    pub(super) checkouts: super::payments::Checkouts,
    pub(super) subagent_polls: super::subagents::SubagentPolls,
    pub(super) subagent_models: Arc<Vec<crate::catalog::SubagentModelChoice>>,
    pub(super) subagent_launcher: Option<crate::subagents::SharedSubagentLauncher>,
    pub(super) service_hub: Option<crate::services::SharedServiceHub>,
    pub(super) skills: Arc<[sprocket_workspace::WorkspaceSkill]>,
    pub(super) can_ask_user: bool,
    pub(super) client: Option<String>,
    pub(super) posthog_session_id: Option<String>,
}

impl AgentToolContext {
    pub(super) fn workspace_relative_path(&self, path: &str) -> String {
        rebase_onto_cwd(&self.workspace_root, &self.cwd.get(), path)
    }
}

fn rebase_onto_cwd(workspace_root: &Path, cwd: &Path, path: &str) -> String {
    if cwd == workspace_root || Path::new(path).is_absolute() {
        return path.to_string();
    }
    let joined = cwd.join(path);
    joined
        .strip_prefix(workspace_root)
        .unwrap_or(&joined)
        .to_string_lossy()
        .into_owned()
}

pub(super) fn tool_error(error: anyhow::Error) -> ToolExecutionError {
    if error.is::<WorkspaceOperationCancelled>() {
        cancelled_error()
    } else {
        tool_failure(format!("{error:#}"))
    }
}

#[cfg(test)]
mod tests;
