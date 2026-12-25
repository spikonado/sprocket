use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use anyhow::Context;
use sha2::{Digest, Sha256};
use sprocket_workspace::{
    UnsupportedFile, WorkspaceBytes, read_workspace_bytes, read_workspace_file,
};
use tokio::sync::Semaphore;

use crate::kicad_cache::KiCadCache;

/// Encodes boards and schematics into viewer scenes one at a time and keeps the most recent
/// ones.
pub struct KiCadScenes {
    recent: KiCadCache,
    schematics: KiCadCache<Arc<SchematicScene>>,
    parsing: Arc<Semaphore>,
}

pub struct SchematicScene {
    pub workspace: PathBuf,
    /// Every path the scene read or tried to read, sorted, with its version or `None` when it
    /// couldn't be read. A missing sheet that appears later changes the version too.
    sources: Vec<(String, Option<String>)>,
    /// The project and sheets the scene was drawn from, by path inside the workspace.
    pub files: Vec<(String, Vec<u8>)>,
    /// A path that isn't plainly inside the workspace. `files` can't recreate it elsewhere.
    pub outside: Option<String>,
    pub root: String,
    pub version: String,
    pub bytes: Arc<[u8]>,
    pub connectivity: sprocket_kicad::Connectivity,
}

impl SchematicScene {
    fn is_current(&self, workspace: &Path) -> bool {
        self.sources
            .iter()
            .all(|(path, version)| source_version(workspace, path) == *version)
    }
}

fn source_version(workspace: &Path, path: &str) -> Option<String> {
    read_workspace_file(workspace, path)
        .ok()
        .map(|file| file.version)
}

fn encode_schematic(workspace: &Path, root: &str) -> anyhow::Result<SchematicScene> {
    let mut sources = Vec::new();
    let mut files = Vec::new();
    let mut outside = None;
    let (bytes, connectivity) = sprocket_kicad::schematic_scene(root, &mut |path: &str| {
        // KiCad expands `${NAME}` in sheet paths from the project and the environment.
        if path.contains("${")
            || !Path::new(path)
                .components()
                .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
        {
            outside = Some(path.to_owned());
        }
        let file = read_workspace_bytes(workspace, path);
        // A file too large to read still has the version `is_current` checks. Any other failure
        // records `None`, so a sheet that appears right after the failed read invalidates the scene.
        let version = match &file {
            Ok(file) => Some(file.version.clone()),
            Err(_) => read_workspace_file(workspace, path)
                .ok()
                .filter(|file| file.unsupported == Some(UnsupportedFile::TooLarge))
                .map(|file| file.version),
        };
        sources.push((path.to_owned(), version));
        let bytes = file?.bytes;
        files.push((path.to_owned(), bytes.clone()));
        Ok(bytes)
    })?;
    sources.sort();
    sources.dedup();
    let mut hasher = Sha256::new();
    for (path, version) in &sources {
        hasher.update(format!("{path}:{}\n", version.as_deref().unwrap_or("")));
    }
    Ok(SchematicScene {
        workspace: workspace.to_owned(),
        sources,
        files,
        outside,
        root: root.to_owned(),
        version: hex::encode(hasher.finalize()),
        bytes: bytes.into(),
        connectivity,
    })
}

impl Default for KiCadScenes {
    fn default() -> Self {
        Self {
            recent: KiCadCache::default(),
            schematics: KiCadCache::default(),
            parsing: Arc::new(Semaphore::new(1)),
        }
    }
}

impl KiCadScenes {
    pub async fn scene(&self, board: WorkspaceBytes) -> anyhow::Result<Arc<[u8]>> {
        if let Some(scene) = self.recent.get(&board.path, &board.version) {
            return Ok(scene);
        }
        let permit = Arc::clone(&self.parsing).acquire_owned().await?;
        if let Some(scene) = self.recent.get(&board.path, &board.version) {
            return Ok(scene);
        }
        let WorkspaceBytes {
            path,
            bytes,
            version,
        } = board;
        // The permit moves into the task so a dropped request can't start a second parse.
        let scene: Arc<[u8]> = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            sprocket_kicad::pcb_scene(&bytes)
        })
        .await??
        .into();
        self.recent.insert(path, version, Arc::clone(&scene));
        Ok(scene)
    }

    /// Re-encodes only when a file it was drawn from changed.
    pub async fn schematic(
        &self,
        workspace: PathBuf,
        root: String,
    ) -> anyhow::Result<Arc<SchematicScene>> {
        let key = workspace.join(&root);
        if let Some(scene) = self.current_schematic(&workspace, &key).await? {
            return Ok(scene);
        }
        let permit = Arc::clone(&self.parsing).acquire_owned().await?;
        if let Some(scene) = self.current_schematic(&workspace, &key).await? {
            return Ok(scene);
        }
        let scene = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            encode_schematic(&workspace, &root)
                .with_context(|| format!("drawing {root}"))
                .map(Arc::new)
        })
        .await??;
        self.schematics
            .insert(key, scene.version.clone(), Arc::clone(&scene));
        Ok(scene)
    }

    async fn current_schematic(
        &self,
        workspace: &Path,
        key: &Path,
    ) -> anyhow::Result<Option<Arc<SchematicScene>>> {
        // A parent and a nested workspace can reach the same file through different paths.
        let Some(scene) = self
            .schematics
            .latest(key)
            .filter(|scene| scene.workspace == workspace)
        else {
            return Ok(None);
        };
        let workspace = workspace.to_owned();
        Ok(
            tokio::task::spawn_blocking(move || scene.is_current(&workspace).then_some(scene))
                .await?,
        )
    }
}

#[cfg(test)]
mod tests;
