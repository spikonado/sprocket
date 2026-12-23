use std::{
    cmp::Reverse,
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    time::{Duration, Instant, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use serde::Serialize;

use crate::{
    browse::{FilesystemBrowseEntry, display_path},
    paths::home_dir,
};

const MAX_DEPTH: usize = 5;
const MAX_DIRECTORIES: usize = 5_000;
const TIME_LIMIT: Duration = Duration::from_secs(3);
const SKIPPED_NAMES: &[&str] = &[
    "node_modules",
    "target",
    "vendor",
    "venv",
    "pkg",
    "site-packages",
    "__pycache__",
    "AppData",
    "Library",
];
/// macOS asks for permission the first time an app reads each of these.
#[cfg(target_os = "macos")]
const PERMISSION_GATED_NAMES: &[&str] = &["Downloads", "Movies", "Music", "Pictures"];
#[cfg(not(target_os = "macos"))]
const PERMISSION_GATED_NAMES: &[&str] = &[];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFolders {
    pub home_path: String,
    /// Git repositories, most recently used first.
    pub repositories: Vec<FilesystemBrowseEntry>,
    pub folders: Vec<FilesystemBrowseEntry>,
}

/// Lists folders under home and beside `known_projects` kept elsewhere, such as on another drive.
pub fn find_local_folders(known_projects: &[PathBuf]) -> Result<LocalFolders> {
    let home = home_dir().context("couldn't find the home directory")?;
    let home = home
        .canonicalize()
        .with_context(|| format!("failed to resolve home directory {}", home.display()))?;
    let temporary: Vec<PathBuf> = [std::env::temp_dir(), PathBuf::from("/tmp")]
        .iter()
        .filter_map(|directory| directory.canonicalize().ok())
        .map(|directory| PathBuf::from(display_path(&directory)))
        .collect();
    let lasting_projects: Vec<PathBuf> = known_projects
        .iter()
        .filter(|project| !temporary.iter().any(|root| project.starts_with(root)))
        .cloned()
        .collect();
    Ok(find_folders_from(
        PathBuf::from(display_path(&home)),
        &lasting_projects,
    ))
}

fn find_folders_from(home: PathBuf, known_projects: &[PathBuf]) -> LocalFolders {
    let deadline = Instant::now() + TIME_LIMIT;
    let elsewhere = known_projects
        .iter()
        .filter_map(|project| project.parent())
        .filter(|parent| parent.parent().is_some() && !parent.starts_with(&home))
        .map(Path::to_path_buf);
    let mut queue: VecDeque<(PathBuf, usize)> = std::iter::once(home.clone())
        .chain(elsewhere)
        .map(|root| (root, 0))
        .collect();
    let mut visited = HashSet::new();
    let mut repositories = Vec::new();
    let mut folders = Vec::new();

    while let Some((directory, depth)) = queue.pop_front() {
        if visited.len() >= MAX_DIRECTORIES || Instant::now() >= deadline {
            break;
        }
        if !visited.insert(directory.clone()) {
            continue;
        }
        if depth > 0 {
            let git = directory.join(".git");
            if git.is_dir() {
                repositories.push((last_used_ms(&git), browse_entry(&directory)));
                continue;
            }
            folders.push(browse_entry(&directory));
            // A `.git` file marks a linked worktree or submodule, not a project of its own.
            if depth == MAX_DEPTH || git.is_file() {
                continue;
            }
        }
        let Ok(children) = std::fs::read_dir(&directory) else {
            continue;
        };
        queue.extend(
            children
                .filter_map(Result::ok)
                .filter(|child| child.file_type().is_ok_and(|kind| kind.is_dir()))
                .filter(|child| is_searchable(&child.file_name().to_string_lossy()))
                .map(|child| (child.path(), depth + 1)),
        );
    }

    repositories.sort_by_key(|(last_used, _)| Reverse(*last_used));
    LocalFolders {
        home_path: display_path(&home),
        repositories: repositories.into_iter().map(|(_, entry)| entry).collect(),
        folders,
    }
}

fn is_searchable(name: &str) -> bool {
    !name.starts_with('.')
        && !SKIPPED_NAMES.contains(&name)
        && !PERMISSION_GATED_NAMES.contains(&name)
}

/// Git rewrites the index on checkouts, commits, and staging.
fn last_used_ms(git: &Path) -> u128 {
    std::fs::metadata(git.join("index"))
        .or_else(|_| std::fs::metadata(git))
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_millis())
}

fn browse_entry(directory: &Path) -> FilesystemBrowseEntry {
    FilesystemBrowseEntry {
        name: directory
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        full_path: display_path(directory),
    }
}

#[cfg(test)]
mod tests;
