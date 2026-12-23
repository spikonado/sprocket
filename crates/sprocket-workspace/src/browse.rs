use std::path::{Component, Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesystemBrowseEntry {
    pub name: String,
    pub full_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesystemBrowseResult {
    pub parent_path: String,
    /// The end of the requested path that doesn't exist yet, relative to `parent_path`.
    pub missing: String,
    pub entries: Vec<FilesystemBrowseEntry>,
    pub volume_list: bool,
}

pub fn browse_filesystem(path: &str) -> Result<FilesystemBrowseResult> {
    #[cfg(windows)]
    if is_windows_volume_list_query(path.trim()) {
        return list_windows_volumes();
    }

    let (directory, missing) = resolve_browse_directory(path)?;

    Ok(FilesystemBrowseResult {
        parent_path: display_path(&directory),
        missing: missing.to_string_lossy().into_owned(),
        entries: list_directory_entries(&directory)?,
        volume_list: false,
    })
}

pub fn resolve_or_create_workspace_root(path: &str) -> Result<PathBuf> {
    let expanded =
        crate::paths::expand_home(&crate::paths::normalize_windows_drive_root(path.trim()));
    let candidate = PathBuf::from(&expanded);

    if candidate.exists() {
        return super::resolve_workspace_root(path);
    }

    std::fs::create_dir_all(&candidate)
        .with_context(|| format!("failed to create workspace {}", candidate.display()))?;
    super::resolve_workspace_root(path)
}

/// Returns the deepest existing directory in `path` and the part below it that doesn't exist.
fn resolve_browse_directory(path: &str) -> Result<(PathBuf, PathBuf)> {
    let path = crate::paths::normalize_windows_drive_root(path.trim());
    let expanded = PathBuf::from(crate::paths::expand_home(&path));
    if !expanded.is_absolute() {
        bail!("{path} isn't a full path");
    }
    let candidate = normalize_path(&expanded)?;

    let mut existing = candidate.as_path();
    while !existing.exists() {
        existing = existing
            .parent()
            .with_context(|| format!("{} doesn't exist", candidate.display()))?;
    }

    let directory = existing
        .canonicalize()
        .with_context(|| format!("failed to resolve {}", existing.display()))?;
    if !directory.is_dir() {
        bail!("{} is a file, not a folder", existing.display());
    }
    let missing = candidate.strip_prefix(existing)?.to_path_buf();
    Ok((directory, missing))
}

fn list_directory_entries(directory: &Path) -> Result<Vec<FilesystemBrowseEntry>> {
    let mut entries: Vec<_> = std::fs::read_dir(directory)
        .with_context(|| format!("failed to read directory {}", directory.display()))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            if !file_type.is_dir() && !file_type.is_symlink() {
                return None;
            }
            let canonical = entry.path().canonicalize().ok()?;
            if !canonical.is_dir() {
                return None;
            }
            Some(FilesystemBrowseEntry {
                name: entry.file_name().to_string_lossy().into_owned(),
                full_path: display_path(&canonical),
            })
        })
        .collect();

    entries.sort_by_key(|entry| entry.name.to_lowercase());
    Ok(entries)
}

pub(crate) fn display_path(path: &Path) -> String {
    crate::paths::simplified_path(path)
        .to_string_lossy()
        .into_owned()
}

#[cfg(any(windows, test))]
fn is_windows_volume_list_query(path: &str) -> bool {
    path == "/" || path == "\\"
}

#[cfg(any(windows, test))]
fn drive_letters_from_mask(mask: u32) -> Vec<char> {
    (b'A'..=b'Z')
        .enumerate()
        .filter(|(index, _)| mask & (1 << *index) != 0)
        .map(|(_, letter)| char::from(letter))
        .collect()
}

#[cfg(windows)]
fn list_windows_volumes() -> Result<FilesystemBrowseResult> {
    // SAFETY: GetLogicalDrives takes no arguments.
    let mask = unsafe { windows_sys::Win32::Storage::FileSystem::GetLogicalDrives() };
    let entries = drive_letters_from_mask(mask)
        .into_iter()
        .map(|letter| FilesystemBrowseEntry {
            name: format!("{letter}:\\"),
            full_path: format!("{letter}:\\"),
        })
        .collect();

    Ok(FilesystemBrowseResult {
        parent_path: "\\".to_string(),
        missing: String::new(),
        entries,
        volume_list: true,
    })
}

fn normalize_path(path: &Path) -> Result<PathBuf> {
    let mut normalized = PathBuf::new();

    for component in path.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::CurDir => {}
            Component::Normal(segment) => normalized.push(segment),
            Component::ParentDir => {
                if !normalized.pop() {
                    bail!("path escapes above the filesystem root");
                }
            }
        }
    }

    Ok(normalized)
}

#[cfg(test)]
mod tests;
