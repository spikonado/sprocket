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
    Activity, INSTALL_LOCK, Lifecycle, PinnedTool, SoftwareState, acquire_lock, newest_version,
    remove_owned_contents, set_executable,
};

#[cfg(all(test, unix))]
#[path = "managed_npm/tests.rs"]
mod tests;

#[derive(Deserialize)]
struct Package {
    dependencies: std::collections::BTreeMap<String, String>,
}

pub(crate) enum InstallScripts {
    Ignore,
    Allow,
}

pub struct ManagedNpmInstaller {
    root: PathBuf,
    version: String,
    package_json: &'static str,
    package_lock: &'static str,
    name: &'static str,
    entrypoint: &'static str,
    scripts: InstallScripts,
    node: Arc<PinnedTool>,
    lifecycle: Lifecycle,
}

impl ManagedNpmInstaller {
    pub(crate) fn new(
        data_dir: &Path,
        name: &'static str,
        entrypoint: &'static str,
        package_json: &'static str,
        package_lock: &'static str,
        node: Arc<PinnedTool>,
        scripts: InstallScripts,
    ) -> anyhow::Result<Self> {
        let package_data: Package = serde_json::from_str(package_json)?;
        let version = package_data
            .dependencies
            .get(name)
            .with_context(|| format!("{package_json} has no {name} dependency"))?
            .clone();
        let integration = Self {
            root: data_dir.join("tools").join(name),
            version,
            package_json,
            package_lock,
            name,
            entrypoint,
            scripts,
            node,
            lifecycle: Lifecycle::default(),
        };
        if let Some(version) = integration.installed_version() {
            let directory = integration.root.join(version);
            integration.write_launchers(&directory, &directory)?;
        }
        Ok(integration)
    }

    fn cli_path(&self) -> PathBuf {
        PathBuf::from("node_modules")
            .join(self.name)
            .join(self.entrypoint)
    }

    fn installed_version(&self) -> Option<String> {
        let cli = self.cli_path();
        let complete = |version: &str| self.root.join(version).join(&cli).is_file();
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

    pub(crate) fn command(&self) -> anyhow::Result<Command> {
        let version = self
            .installed_version()
            .with_context(|| format!("{} is not installed", self.name))?;
        let mut command = Command::new(node_install::executable(&self.node));
        command.arg(self.root.join(version).join(self.cli_path()));
        Ok(command)
    }

    fn write_launchers(&self, directory: &Path, destination: &Path) -> anyhow::Result<()> {
        let bin = directory.join("bin");
        std::fs::create_dir_all(&bin)?;
        let node = std::path::absolute(node_install::executable(&self.node))?;
        let cli = std::path::absolute(destination.join(self.cli_path()))?;
        let quote =
            |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
        write_launcher(
            &bin,
            self.name,
            &format!("#!/bin/sh\nexec {} {} \"$@\"\n", quote(&node), quote(&cli)),
        )?;
        #[cfg(windows)]
        {
            let quote =
                |path: &Path| format!("\"{}\"", path.display().to_string().replace('%', "%%"));
            write_launcher(
                &bin,
                &format!("{}.cmd", self.name),
                &format!(
                    "@echo off\r\n{} {} %*\r\nexit /b %ERRORLEVEL%\r\n",
                    quote(&node),
                    quote(&cli)
                ),
            )?;
        }
        Ok(())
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
        if self
            .root
            .join(&self.version)
            .join(self.cli_path())
            .is_file()
        {
            let directory = self.root.join(&self.version);
            self.write_launchers(&directory, &directory)?;
            return Ok(());
        }
        self.node.ensure_installed().await?;
        let staging = tempfile::tempdir_in(&self.root)?;
        tokio::fs::write(staging.path().join("package.json"), self.package_json).await?;
        tokio::fs::write(staging.path().join("package-lock.json"), self.package_lock).await?;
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
            .args(["ci", "--include=optional", "--no-audit", "--no-fund"])
            .arg(match self.scripts {
                InstallScripts::Ignore => "--ignore-scripts",
                InstallScripts::Allow => "--ignore-scripts=false",
            })
            .current_dir(staging.path())
            .env("PATH", path)
            .stdin(Stdio::null())
            .kill_on_drop(true);
        hide_console_window(&mut command);
        let output = tokio::time::timeout(Duration::from_secs(10 * 60), command.output())
            .await
            .context("npm install timed out")??;
        ensure!(
            output.status.success(),
            "npm install failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        ensure!(
            staging.path().join(self.cli_path()).is_file(),
            "{} package has no CLI",
            self.name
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

impl Installer for ManagedNpmInstaller {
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

impl Software for ManagedNpmInstaller {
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
