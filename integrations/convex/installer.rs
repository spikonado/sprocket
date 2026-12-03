use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, ensure};
use futures::future::BoxFuture;
use serde::Deserialize;
use sprocket_workspace::github::hide_console_window;
use tokio::process::Command;

use crate::integration::{Installer, Software};
use crate::node_install;
use crate::tool_install::{
    Activity, INSTALL_LOCK, Lifecycle, PinnedTool, SoftwareState, acquire_lock, newest_version,
    remove_owned_contents,
};

const PACKAGE_JSON: &str = include_str!("package.json");
const PACKAGE_LOCK: &str = include_str!("package-lock.json");
const CLI: &str = "node_modules/convex/bin/main.js";

#[cfg(all(test, unix))]
#[path = "installer/tests.rs"]
mod tests;

#[derive(Deserialize)]
struct Package {
    dependencies: Dependencies,
}

#[derive(Deserialize)]
struct Dependencies {
    convex: String,
}

pub struct ConvexIntegration {
    root: PathBuf,
    version: String,
    node: Arc<PinnedTool>,
    lifecycle: Lifecycle,
}

impl ConvexIntegration {
    pub(crate) fn new(data_dir: &Path, node: Arc<PinnedTool>) -> anyhow::Result<Self> {
        let package: Package = serde_json::from_str(PACKAGE_JSON)?;
        Ok(Self {
            root: data_dir.join("tools/convex"),
            version: package.dependencies.convex,
            node,
            lifecycle: Lifecycle::default(),
        })
    }

    fn installed_version(&self) -> Option<String> {
        let complete = |version: &str| self.root.join(version).join(CLI).is_file();
        if complete(&self.version) {
            return Some(self.version.clone());
        }
        newest_version(
            std::fs::read_dir(&self.root)
                .ok()?
                .filter_map(Result::ok)
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter(|version| crate::tool_install::is_version(version) && complete(version)),
        )
    }

    fn install_dir(&self) -> PathBuf {
        self.root.join(
            self.installed_version()
                .unwrap_or_else(|| self.version.clone()),
        )
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.install_dir().join("node_modules/.bin")
    }

    pub(crate) fn mcp_command(&self) -> Command {
        let mut command = Command::new(node_install::executable(&self.node));
        command.arg(self.install_dir().join(CLI));
        command
    }

    fn state(&self) -> SoftwareState {
        match self.lifecycle.activity() {
            Activity::Installing => SoftwareState::Installing,
            Activity::Failed(error) => SoftwareState::Retry { error },
            Activity::Idle => match self.installed_version() {
                None => SoftwareState::NotInstalled,
                Some(version) if version == self.version => SoftwareState::Installed,
                Some(_) => SoftwareState::UpdateAvailable,
            },
        }
    }

    async fn install(&self) -> anyhow::Result<()> {
        tokio::fs::create_dir_all(&self.root).await?;
        let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
        if self.root.join(&self.version).join(CLI).is_file() {
            return Ok(());
        }
        self.node.ensure_installed().await?;
        let staging = tempfile::tempdir_in(&self.root)?;
        tokio::fs::write(staging.path().join("package.json"), PACKAGE_JSON).await?;
        tokio::fs::write(staging.path().join("package-lock.json"), PACKAGE_LOCK).await?;
        let node_bin = node_install::path_dir(&self.node);
        let npm = if cfg!(windows) {
            self.node.bin_dir().join("node_modules/npm/bin/npm-cli.js")
        } else {
            self.node
                .bin_dir()
                .join("lib/node_modules/npm/bin/npm-cli.js")
        };
        let path = std::env::join_paths(std::iter::once(node_bin).chain(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        )))?;
        let mut command = Command::new(node_install::executable(&self.node));
        command
            .arg(npm)
            .args(["ci", "--ignore-scripts", "--no-audit", "--no-fund"])
            .current_dir(staging.path())
            .env("PATH", path)
            .stdin(Stdio::null())
            .kill_on_drop(true);
        hide_console_window(&mut command);
        let output = tokio::time::timeout(Duration::from_secs(10 * 60), command.output())
            .await
            .context("Convex install timed out")??;
        ensure!(
            output.status.success(),
            "Convex install failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        ensure!(
            staging.path().join(CLI).is_file(),
            "Convex package has no CLI"
        );
        let destination = self.root.join(&self.version);
        if tokio::fs::try_exists(&destination).await? {
            tokio::fs::remove_dir_all(&destination).await?;
        }
        tokio::fs::rename(staging.path(), destination).await?;
        Ok(())
    }
}

impl Installer for ConvexIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async { self.state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async { self.state().is_available() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { self.installed_version() })
    }
}

impl Software for ConvexIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.lifecycle.run(self.install()))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.lifecycle.run(async {
            if !tokio::fs::try_exists(&self.root).await? {
                return Ok(());
            }
            let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
            let root = self.root.clone();
            tokio::task::spawn_blocking(move || remove_owned_contents(&root)).await?
        }))
    }
}
