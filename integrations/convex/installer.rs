use std::io::Write;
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
    Activity, INSTALL_LOCK, LEASE_LOCK, Lifecycle, PinnedTool, SoftwareState, acquire_lock,
    newest_version, open_lock_file, remove_owned_contents, set_executable, shared_lease,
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
        let integration = Self {
            root: data_dir.join("tools/convex"),
            version: package.dependencies.convex,
            node,
            lifecycle: Lifecycle::default(),
        };
        if let Some(version) = integration.installed_version() {
            let directory = integration.root.join(version);
            integration.write_launchers(&directory, &directory)?;
        }
        Ok(integration)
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
        self.install_dir().join("bin")
    }

    fn write_launchers(&self, directory: &Path, destination: &Path) -> anyhow::Result<()> {
        let bin = directory.join("bin");
        std::fs::create_dir_all(&bin)?;
        let node = std::path::absolute(node_install::executable(&self.node))?;
        let cli = std::path::absolute(destination.join(CLI))?;
        let quote =
            |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
        write_launcher(
            &bin,
            "convex",
            &format!("#!/bin/sh\nexec {} {} \"$@\"\n", quote(&node), quote(&cli)),
        )?;
        #[cfg(windows)]
        {
            let quote =
                |path: &Path| format!("\"{}\"", path.display().to_string().replace('%', "%%"));
            write_launcher(
                &bin,
                "convex.cmd",
                &format!(
                    "@echo off\r\n{} {} %*\r\nexit /b %ERRORLEVEL%\r\n",
                    quote(&node),
                    quote(&cli)
                ),
            )?;
        }
        Ok(())
    }

    pub(crate) async fn mcp_command(&self) -> anyhow::Result<(Command, std::fs::File)> {
        let _lock = acquire_lock(self.root.join(INSTALL_LOCK)).await?;
        let version = self
            .installed_version()
            .context("Convex is not installed")?;
        let directory = self.root.join(version);
        let lease = shared_lease(&self.root).await?;
        let mut command = Command::new(node_install::executable(&self.node));
        command.arg(directory.join(CLI));
        Ok((command, lease))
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
            let directory = self.root.join(&self.version);
            self.write_launchers(&directory, &directory)?;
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
        self.write_launchers(staging.path(), &destination)?;
        if tokio::fs::try_exists(&destination).await? {
            tokio::fs::remove_dir_all(&destination).await?;
        }
        tokio::fs::rename(staging.path(), destination).await?;
        Ok(())
    }
}

fn write_launcher(dir: &Path, name: &str, contents: &str) -> anyhow::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(contents.as_bytes())?;
    set_executable(file.path())?;
    file.persist(dir.join(name)).map_err(|error| error.error)?;
    Ok(())
}

impl Installer for ConvexIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async { self.state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async {
            !matches!(self.lifecycle.activity(), Activity::Installing)
                && self.installed_version().is_some()
        })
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
            tokio::task::spawn_blocking(move || {
                let lease = open_lock_file(&root.join(LEASE_LOCK))?;
                lease
                    .try_lock()
                    .map_err(|error| anyhow::anyhow!("Convex is still in use: {error}"))?;
                remove_owned_contents(&root)
            })
            .await?
        }))
    }
}
