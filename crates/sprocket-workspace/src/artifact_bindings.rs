use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use anyhow::{Context, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug)]
pub struct ArtifactBindings {
    directory: PathBuf,
    root: PathBuf,
    deployment: String,
    user_id: String,
    workspace: PathBuf,
    migrated: Arc<AtomicBool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct ArtifactBinding {
    pub registration_id: String,
    pub artifact_id: Option<String>,
    pub local_path: String,
    pub content_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_revision: Option<u64>,
    #[serde(default)]
    pub status: ArtifactBindingStatus,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactBindingStatus {
    #[default]
    Active,
    PendingDeletion,
}

pub struct BindingGuard {
    lock: std::fs::File,
    directory: PathBuf,
    workspace: PathBuf,
    pub bindings: Vec<ArtifactBinding>,
}

pub fn content_hash(content: &str) -> String {
    hex::encode(Sha256::digest(content.as_bytes()))
}

/// Bindings whose paths name the same file, such as `a.md` and `./a.md`, or a symlink and its
/// target. Callers keep them but pause their sync until the user picks distinct paths.
pub async fn conflicting_binding_ids(
    workspace: &Path,
    bindings: &[ArtifactBinding],
) -> std::collections::HashSet<String> {
    let mut paths: std::collections::HashMap<PathBuf, Vec<&ArtifactBinding>> =
        std::collections::HashMap::new();
    for binding in bindings {
        paths
            .entry(path_identity(workspace, &binding.local_path).await)
            .or_default()
            .push(binding);
    }
    paths
        .into_values()
        .filter(|bindings| bindings.len() > 1)
        .flatten()
        .map(|binding| binding.registration_id.clone())
        .collect()
}

impl ArtifactBindings {
    pub fn new(root: &Path, deployment: &str, user_id: &str, workspace: &Path) -> Self {
        let root = canonical_path(root);
        let deployment = deployment.trim_end_matches('/');
        let identity =
            serde_json::to_vec(&(deployment, user_id)).expect("binding identity is serializable");
        Self {
            directory: root.join(hex::encode(Sha256::digest(identity))),
            root,
            deployment: deployment.into(),
            user_id: user_id.into(),
            workspace: canonical_path(&workspace.join(".")),
            migrated: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn default_content_path(&self, artifact_id: &str, title: &str) -> PathBuf {
        let name = if !artifact_id.is_empty()
            && artifact_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            artifact_id.to_owned()
        } else {
            hex::encode(Sha256::digest(artifact_id.as_bytes()))
        };
        let mut path = self.directory.join("content").join(name);
        if let Some(extension) = Path::new(title)
            .extension()
            .and_then(|value| value.to_str())
            && !extension.is_empty()
            && extension.len() <= 20
            && extension.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            path.set_extension(extension);
        }
        path
    }

    pub async fn lock(&self) -> anyhow::Result<BindingGuard> {
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            let lock = acquire_lock(&store.directory)?;
            let bindings = load_bindings(&store.directory)?;
            let mut guard = BindingGuard {
                lock,
                directory: store.directory.clone(),
                workspace: store.workspace.clone(),
                bindings,
            };
            if !store.migrated.load(Ordering::Acquire) {
                store.migrate(&mut guard)?;
                store.migrated.store(true, Ordering::Release);
            }
            Ok(guard)
        })
        .await?
    }

    pub async fn snapshot(&self) -> anyhow::Result<Vec<ArtifactBinding>> {
        Ok(self.lock().await?.bindings)
    }

    fn migrate(&self, guard: &mut BindingGuard) -> anyhow::Result<()> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Workspace {
            workspace_path: PathBuf,
        }

        let previous = guard.bindings.clone();
        let mut normalized = Vec::<ArtifactBinding>::new();
        for mut binding in std::mem::take(&mut guard.bindings) {
            binding.local_path = canonical_binding_path(&self.workspace, &binding.local_path)?;
            if !normalized.iter().any(|existing| {
                existing.registration_id == binding.registration_id
                    || (binding.artifact_id.is_some()
                        && existing.artifact_id == binding.artifact_id)
            }) {
                normalized.push(binding);
            }
        }
        guard.bindings = normalized;
        let mut workspaces = vec![self.workspace.clone()];
        if let Some(data_dir) = self.root.parent() {
            match std::fs::read(data_dir.join("project-attachments.json")) {
                Ok(bytes) => {
                    let known: Vec<Workspace> = serde_json::from_slice(&bytes)
                        .context("Invalid project attachments during artifact migration")?;
                    workspaces.extend(known.into_iter().map(|entry| entry.workspace_path));
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        workspaces.sort();
        workspaces.dedup();
        let mut sources = Vec::new();
        for workspace in workspaces {
            // Older registries hash the workspace path but do not store it in their contents.
            for workspace in [workspace.clone(), canonical_path(&workspace)] {
                let identity = serde_json::to_vec(&(&self.deployment, &self.user_id, &workspace))?;
                let directory = self.root.join(hex::encode(Sha256::digest(identity)));
                if !directory.join("bindings.json").exists()
                    || sources.iter().any(|(path, _)| path == &directory)
                {
                    continue;
                }
                let lock = acquire_lock(&directory)?;
                for mut binding in load_bindings(&directory)? {
                    binding.local_path = canonical_binding_path(&workspace, &binding.local_path)?;
                    if !guard.bindings.iter().any(|existing| {
                        existing.registration_id == binding.registration_id
                            || (binding.artifact_id.is_some()
                                && existing.artifact_id == binding.artifact_id)
                    }) {
                        guard.bindings.push(binding);
                    }
                }
                sources.push((directory, lock));
            }
        }
        if !sources.is_empty() || guard.bindings != previous {
            persist_bindings(&self.directory, &guard.bindings)?;
            for (directory, _lock) in sources {
                std::fs::remove_file(directory.join("bindings.json"))?;
                sync_directory(&directory)?;
            }
        }
        Ok(())
    }
}

impl BindingGuard {
    pub async fn replace_content(
        &mut self,
        binding: ArtifactBinding,
        content: &str,
    ) -> anyhow::Result<()> {
        let destination = canonical_path(Path::new(&binding.local_path));
        let content = content.to_owned();
        self.bind(binding)?;
        let bindings = self.bindings.clone();
        let directory = self.directory.clone();
        // Finish both writes under the lock even if sign-out cancels the caller.
        self.spawn_locked(move || {
            write_content(&destination, &content)?;
            persist_bindings(&directory, &bindings)
        })
        .await
    }

    /// The blocking thread holds its own lock handle, because cancelling the caller doesn't stop it.
    async fn spawn_locked<T: Send + 'static>(
        &self,
        operation: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
    ) -> anyhow::Result<T> {
        let lock = self.lock.try_clone()?;
        tokio::task::spawn_blocking(move || {
            let _lock = lock;
            operation()
        })
        .await?
    }

    pub async fn at_path(
        &self,
        workspace: &Path,
        path: &str,
    ) -> anyhow::Result<Option<ArtifactBinding>> {
        let destination = path_identity(workspace, path).await;
        let mut existing = None;
        for binding in &self.bindings {
            if path_identity(workspace, &binding.local_path).await == destination {
                if existing.is_some() {
                    bail!(
                        "Multiple artifacts are bound to this path; save or rebind them to distinct paths."
                    );
                }
                existing = Some(binding.clone());
            }
        }
        Ok(existing)
    }

    pub async fn validate_destination(
        &self,
        workspace: &Path,
        binding: &ArtifactBinding,
    ) -> anyhow::Result<()> {
        let destination = path_identity(workspace, &binding.local_path).await;
        for existing in &self.bindings {
            let conflicts = match (&existing.artifact_id, &binding.artifact_id) {
                (Some(existing), Some(next)) => existing != next,
                (Some(_), None) => true,
                (None, _) => existing.registration_id != binding.registration_id,
            };
            if conflicts && path_identity(workspace, &existing.local_path).await == destination {
                bail!("This path is already bound to another artifact; choose a distinct path.");
            }
        }
        Ok(())
    }

    pub fn get(&self, artifact_id: &str) -> Option<&ArtifactBinding> {
        self.bindings
            .iter()
            .find(|binding| binding.artifact_id.as_deref() == Some(artifact_id))
    }

    pub fn forget_artifact(&mut self, artifact_id: &str) -> bool {
        let count = self.bindings.len();
        self.bindings
            .retain(|binding| binding.artifact_id.as_deref() != Some(artifact_id));
        count != self.bindings.len()
    }

    pub async fn remove_missing_files(&mut self) -> anyhow::Result<bool> {
        let mut missing = std::collections::HashSet::new();
        for binding in &self.bindings {
            match tokio::fs::metadata(&binding.local_path).await {
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    missing.insert(binding.registration_id.clone());
                }
                Err(error) => tracing::warn!(
                    path = binding.local_path,
                    "Cannot inspect artifact file: {error}"
                ),
            }
        }
        self.bindings
            .retain(|binding| !missing.contains(&binding.registration_id));
        if !missing.is_empty() {
            self.persist().await?;
        }
        Ok(!missing.is_empty())
    }

    pub async fn mark_pending_deletion(&mut self, artifact_id: &str) -> anyhow::Result<()> {
        for binding in &mut self.bindings {
            if binding.artifact_id.as_deref() == Some(artifact_id) {
                binding.status = ArtifactBindingStatus::PendingDeletion;
            }
        }
        self.persist().await
    }

    pub async fn delete_artifact(
        &mut self,
        workspace: &Path,
        artifact_id: &str,
    ) -> anyhow::Result<()> {
        let mut paths = Vec::new();
        for binding in &self.bindings {
            if binding.artifact_id.as_deref() == Some(artifact_id) {
                self.validate_destination(workspace, binding).await?;
                paths.push(workspace.join(&binding.local_path));
            }
        }
        if paths.is_empty() {
            return Ok(());
        }
        self.mark_pending_deletion(artifact_id).await?;
        self.spawn_locked(move || {
            for path in paths {
                match std::fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(error).with_context(|| {
                            format!("Cannot delete artifact file {}", path.display())
                        });
                    }
                }
            }
            Ok(())
        })
        .await?;
        self.forget_artifact(artifact_id);
        self.persist().await
    }

    pub fn reserve(&mut self, path: String) -> &mut ArtifactBinding {
        let path = canonical_binding_path(&self.workspace, &path)
            .expect("reserved artifact path was validated");
        let index = self
            .bindings
            .iter()
            .position(|binding| binding.local_path == path)
            .unwrap_or_else(|| {
                self.bindings.push(ArtifactBinding {
                    registration_id: uuid::Uuid::new_v4().to_string(),
                    artifact_id: None,
                    local_path: path,
                    content_hash: String::new(),
                    synced_revision: None,
                    status: ArtifactBindingStatus::Active,
                });
                self.bindings.len() - 1
            });
        &mut self.bindings[index]
    }

    pub fn bind(&mut self, mut binding: ArtifactBinding) -> anyhow::Result<()> {
        binding.local_path = canonical_binding_path(&self.workspace, &binding.local_path)?;
        if self.bindings.iter().any(|existing| {
            existing.local_path == binding.local_path
                && existing.artifact_id.is_some()
                && existing.artifact_id != binding.artifact_id
        }) {
            bail!("This path is already bound to another artifact; choose a distinct path.");
        }
        self.bindings.retain(|existing| {
            (binding.artifact_id.is_none() || existing.artifact_id != binding.artifact_id)
                && existing.registration_id != binding.registration_id
        });
        self.bindings.push(binding);
        Ok(())
    }

    pub async fn persist(&self) -> anyhow::Result<()> {
        let mut bindings = self.bindings.clone();
        for binding in &mut bindings {
            binding.local_path = canonical_binding_path(&self.workspace, &binding.local_path)?;
        }
        let directory = self.directory.clone();
        self.spawn_locked(move || persist_bindings(&directory, &bindings))
            .await
    }
}

fn acquire_lock(directory: &Path) -> anyhow::Result<std::fs::File> {
    std::fs::create_dir_all(directory)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(directory.join("bindings.lock"))?;
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(lock),
            Err(std::fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(std::fs::TryLockError::WouldBlock) => {
                bail!("Artifact bindings are busy; retry the operation.");
            }
            Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
        }
    }
}

fn load_bindings(directory: &Path) -> anyhow::Result<Vec<ArtifactBinding>> {
    match std::fs::read(directory.join("bindings.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .context("Invalid artifact bindings; refusing to overwrite them"),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.into()),
    }
}

fn persist_bindings(directory: &Path, bindings: &[ArtifactBinding]) -> anyhow::Result<()> {
    use std::io::Write;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(&serde_json::to_vec(bindings)?)?;
    temporary.as_file().sync_all()?;
    temporary.persist(directory.join("bindings.json"))?;
    sync_directory(directory)?;
    if let Some(parent) = directory.parent() {
        sync_directory(parent)?;
    }
    Ok(())
}

fn write_content(destination: &Path, content: &str) -> anyhow::Result<()> {
    use std::io::Write;
    let parent = destination
        .parent()
        .context("Artifact path has no parent")?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    if let Ok(metadata) = std::fs::metadata(destination) {
        file.as_file().set_permissions(metadata.permissions())?;
    }
    file.write_all(content.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(destination)?;
    sync_directory(parent)
}

fn sync_directory(directory: &Path) -> anyhow::Result<()> {
    #[cfg(unix)]
    std::fs::File::open(directory)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

fn canonical_path(path: &Path) -> PathBuf {
    let absolute = std::path::absolute(path).expect("working directory is available");
    if let Ok(canonical) = absolute.canonicalize() {
        return canonical;
    }
    let resolved = crate::paths::canonicalize_with_missing_tail(&absolute).unwrap_or(absolute);
    crate::paths::normalize_path(&resolved).unwrap_or(resolved)
}

fn canonical_binding_path(workspace: &Path, path: &str) -> anyhow::Result<String> {
    normalize_destination(path)?;
    let absolute = std::path::absolute(workspace.join(path))?;
    let parent = absolute.parent().context("Artifact path has no parent")?;
    let name = absolute
        .file_name()
        .context("Artifact path must name a file")?;
    Ok(canonical_path(parent)
        .join(name)
        .to_str()
        .context("Artifact path must be UTF-8.")?
        .to_owned())
}

async fn path_identity(workspace: &Path, path: &str) -> PathBuf {
    canonical_path(&workspace.join(path))
}

pub fn normalize_destination(path: &str) -> anyhow::Result<String> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        bail!("Invalid artifact destination path.");
    }
    let path = Path::new(path);
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .context("Destination must name a UTF-8 file.")?;
    if name.chars().count() > 200 {
        bail!("Artifact filename must not exceed 200 characters.");
    }
    let normalized: PathBuf = path
        .components()
        .filter(|component| !matches!(component, std::path::Component::CurDir))
        .collect();
    Ok(normalized
        .to_str()
        .context("Destination must be UTF-8.")?
        .into())
}

pub async fn save_new_file(workspace: &Path, path: &str, content: &str) -> anyhow::Result<String> {
    let normalized = normalize_destination(path)?;
    let path = normalized.as_str();
    if content.len() > crate::MAX_ARTIFACT_BYTES {
        bail!("Artifact content is too large.");
    }
    let destination = workspace.join(path);
    if let Some(parent) = destination.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let content_bytes = content.as_bytes().to_vec();
    let publication = tokio::task::spawn_blocking(move || -> std::io::Result<()> {
        use std::io::Write;
        let mut temporary = tempfile::NamedTempFile::new_in(destination.parent().unwrap())?;
        temporary.write_all(&content_bytes)?;
        temporary.as_file().sync_all()?;
        temporary
            .persist_noclobber(destination)
            .map_err(|error| error.error)?;
        Ok(())
    })
    .await?;
    match publication {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let existing = crate::read_artifact_file(workspace, path).await?;
            if existing.content != content {
                bail!("Destination already exists with different contents; choose another path.");
            }
        }
        Err(error) => return Err(error.into()),
    }
    Ok(crate::read_artifact_file(workspace, path).await?.local_path)
}

#[cfg(test)]
mod tests;
