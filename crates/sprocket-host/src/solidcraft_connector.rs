use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::{Context, ensure};
use serde::Deserialize;
use tokio::process::Command;

use crate::kicad_connector::{ConnectorState, ConnectorStatus};
use crate::tool_install::{
    Asset, INSTALL_LOCK, acquire_lock, download_atomic, is_version, large_download_client,
    prune_versions, release_platform, remove_version, set_executable,
};

const CURRENT_FILE: &str = "installed-version";
const RELEASES: &str = include_str!("../../../tools/solidcraft/releases.json");
pub(crate) const MCP_ID: &str = "builtin:solidcraft";

#[derive(Deserialize)]
struct Release {
    version: String,
    platforms: BTreeMap<String, Asset>,
}

enum Activity {
    Idle,
    Installing,
    Uninstalling,
    Failed(String),
}

pub struct SolidCraftConnector {
    root: PathBuf,
    release: Release,
    client: reqwest::Client,
    activity: Mutex<Activity>,
}

impl SolidCraftConnector {
    pub(crate) fn new(data_dir: &Path) -> anyhow::Result<Self> {
        let release: Release = serde_json::from_str(RELEASES)?;
        ensure!(
            is_version(&release.version),
            "Invalid SolidCraft release version"
        );
        Ok(Self {
            root: std::path::absolute(data_dir)?.join("connectors/solidcraft"),
            release,
            client: large_download_client()?,
            activity: Mutex::new(Activity::Idle),
        })
    }

    pub async fn status(&self) -> ConnectorStatus {
        let installed = self.installed_version();
        let idle = if installed.is_some() {
            ConnectorState::Installed
        } else {
            ConnectorState::NotInstalled
        };
        let (state, error) = match &*self.activity() {
            Activity::Installing | Activity::Uninstalling => (ConnectorState::Installing, None),
            Activity::Failed(error) => (
                if installed.is_some() {
                    idle
                } else {
                    ConnectorState::Failed
                },
                Some(error.clone()),
            ),
            Activity::Idle => (idle, None),
        };
        ConnectorStatus {
            id: "solidcraft",
            name: "SolidCraft",
            state,
            error,
            update_available: installed
                .as_ref()
                .is_some_and(|version| version != &self.release.version),
            kicad_version: None,
            version: installed,
        }
    }

    pub fn start_install_or_update(self: &Arc<Self>) {
        {
            let mut activity = self.activity();
            if matches!(*activity, Activity::Installing | Activity::Uninstalling) {
                return;
            }
            *activity = Activity::Installing;
        }
        let connector = Arc::clone(self);
        tokio::spawn(async move {
            let result = tokio::spawn({
                let connector = Arc::clone(&connector);
                async move { connector.install().await }
            })
            .await
            .context("SolidCraft installation task failed")
            .and_then(|result| result);
            connector.finish(result);
        });
    }

    pub async fn uninstall(self: &Arc<Self>) -> anyhow::Result<()> {
        {
            let mut activity = self.activity();
            ensure!(
                !matches!(*activity, Activity::Installing | Activity::Uninstalling),
                "SolidCraft setup is still running"
            );
            *activity = Activity::Uninstalling;
        }
        let connector = Arc::clone(self);
        tokio::spawn(async move {
            let result = tokio::spawn({
                let connector = Arc::clone(&connector);
                async move { connector.remove_installs().await }
            })
            .await
            .context("SolidCraft removal task failed")
            .and_then(|result| result);
            let failure = result.as_ref().err().map(|error| format!("{error:#}"));
            *connector.activity() = failure.map_or(Activity::Idle, Activity::Failed);
            result
        })
        .await?
    }

    pub fn executable(&self) -> Option<PathBuf> {
        Some(executable(&self.root.join(self.installed_version()?)))
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.root
            .join(
                self.installed_version()
                    .unwrap_or_else(|| self.release.version.clone()),
            )
            .join("bin")
    }

    pub fn installed(&self) -> Option<String> {
        let version = self.installed_version()?;
        Some(format!(
            "SolidCraft {version} connector (MCP server; find its tools with search_connectors). Before modeling, call {MCP_ID}/skill_reference with skill solidcraft-modeling, then inspect_design. Each run has a headless session scoped to its project folder. Save designs as .sc files before the run ends and reopen them in later runs."
        ))
    }

    fn installed_version(&self) -> Option<String> {
        let version = fs::read_to_string(self.root.join(CURRENT_FILE)).ok()?;
        let version = version.trim();
        (is_version(version) && executable(&self.root.join(version)).is_file())
            .then(|| version.to_owned())
    }

    fn activity(&self) -> MutexGuard<'_, Activity> {
        self.activity.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn finish(&self, result: anyhow::Result<()>) {
        *self.activity() = match result {
            Ok(()) => Activity::Idle,
            Err(error) => {
                tracing::warn!("SolidCraft install failed: {error:#}");
                Activity::Failed(format!("{error:#}"))
            }
        };
    }

    async fn install(&self) -> anyhow::Result<()> {
        let asset = self
            .release
            .platforms
            .get(release_platform()?)
            .context("SolidCraft has no release for this platform")?;
        tokio::fs::create_dir_all(&self.root).await?;
        let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
        let version_dir = self.root.join(&self.release.version);
        if !executable(&version_dir).is_file() {
            let staging = tempfile::tempdir_in(&self.root)?;
            let download = staging.path().join("download");
            download_atomic(&self.client, &asset.url, &asset.checksum, &download).await?;
            let target = executable(staging.path());
            let zip = asset.url.ends_with(".zip");
            tokio::task::spawn_blocking(move || unpack(&download, &target, zip)).await??;
            let output = tokio::time::timeout(
                Duration::from_secs(30),
                Command::new(executable(staging.path()))
                    .arg("--version")
                    .stdin(Stdio::null())
                    .kill_on_drop(true)
                    .output(),
            )
            .await
            .context("SolidCraft version check timed out")??;
            ensure!(
                output.status.success(),
                "SolidCraft cannot run: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
            if version_dir.exists() {
                tokio::fs::remove_dir_all(&version_dir).await?;
            }
            tokio::fs::rename(staging.path(), &version_dir).await?;
        }
        let root = self.root.clone();
        let version = self.release.version.clone();
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let marker = tempfile::NamedTempFile::new_in(&root)?;
            fs::write(marker.path(), &version)?;
            marker.as_file().sync_all()?;
            marker.persist(root.join(CURRENT_FILE))?;
            prune_versions(&root, &version);
            Ok(())
        })
        .await??;
        Ok(())
    }

    async fn remove_installs(&self) -> anyhow::Result<()> {
        tokio::fs::create_dir_all(&self.root).await?;
        let lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let _lock = lock;
            for entry in fs::read_dir(&root)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if entry.file_type()?.is_dir() && is_version(&name) {
                    remove_version(&root, &name, &entry.path())
                        .context("Close running SolidCraft processes and retry uninstalling")?;
                }
            }
            match fs::remove_file(root.join(CURRENT_FILE)) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
                _ => Ok(()),
            }
        })
        .await?
    }
}

fn executable(dir: &Path) -> PathBuf {
    dir.join("bin")
        .join(format!("solidcraft-cli{}", std::env::consts::EXE_SUFFIX))
}

fn unpack(archive: &Path, target: &Path, zip: bool) -> anyhow::Result<()> {
    fs::create_dir_all(
        target
            .parent()
            .context("SolidCraft executable has no parent")?,
    )?;
    let name = target
        .file_name()
        .context("SolidCraft executable has no name")?;
    let destination = |path: &Path| {
        let file = path.file_name()?;
        (file == name
            || matches!(
                file.to_str(),
                Some("LICENSE-APACHE" | "LICENSE-MIT" | "NOTICE" | "THIRD-PARTY-LICENSES.txt")
            ))
        .then(|| target.with_file_name(file))
    };
    let mut found = false;
    if zip {
        let mut archive = zip::ZipArchive::new(File::open(archive)?)?;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index)?;
            if !entry.is_file() {
                continue;
            }
            let Some(destination) = destination(Path::new(&*entry.name()?)) else {
                continue;
            };
            let is_cli = destination == target;
            ensure!(
                !is_cli || !found,
                "SolidCraft archive contains multiple CLI executables"
            );
            std::io::copy(&mut entry, &mut File::create(destination)?)?;
            found |= is_cli;
        }
    } else {
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?));
        for entry in archive.entries()? {
            let mut entry = entry?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let Some(destination) = destination(&entry.path()?) else {
                continue;
            };
            let is_cli = destination == target;
            ensure!(
                !is_cli || !found,
                "SolidCraft archive contains multiple CLI executables"
            );
            entry.unpack(destination)?;
            found |= is_cli;
        }
    }
    ensure!(found, "SolidCraft archive contains no CLI executable");
    set_executable(target)?;
    fs::remove_file(archive)?;
    Ok(())
}

#[cfg(test)]
mod tests;
