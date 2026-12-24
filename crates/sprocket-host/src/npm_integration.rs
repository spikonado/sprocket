use std::collections::BTreeMap;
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

use crate::integration::Software;
use crate::node_install;
use crate::tool_install::{
    Activity, INSTALL_LOCK, Lifecycle, PinnedTool, SoftwareState, acquire_lock, newest_version,
    remove_owned_contents, set_executable,
};

#[cfg(all(test, unix))]
mod tests;

/// A CLI that npm installs from a reviewed `package.json` and `package-lock.json`.
pub struct NpmPackage {
    /// The launcher's name, which is also the tool directory.
    pub command: &'static str,
    /// The npm package whose locked version is the installed version.
    pub package: &'static str,
    /// The CLI's script, relative to the install directory.
    pub cli: &'static str,
    pub package_json: &'static str,
    pub package_lock: &'static str,
}

pub const CONVEX: NpmPackage = NpmPackage {
    command: "convex",
    package: "convex",
    cli: "node_modules/convex/bin/main.js",
    package_json: include_str!("../../../integrations/convex/package.json"),
    package_lock: include_str!("../../../integrations/convex/package-lock.json"),
};

pub const CLOUDFLARE: NpmPackage = NpmPackage {
    command: "cf",
    package: "cf",
    cli: "node_modules/cf/bin/cf",
    package_json: include_str!("../../../integrations/cloudflare/package.json"),
    package_lock: include_str!("../../../integrations/cloudflare/package-lock.json"),
};

pub const POSTHOG: NpmPackage = NpmPackage {
    command: "hog",
    package: "hog",
    cli: "node_modules/hog/bin/hog.cjs",
    package_json: include_str!("../../../integrations/posthog/package.json"),
    package_lock: include_str!("../../../integrations/posthog/package-lock.json"),
};

#[derive(Deserialize)]
struct PackageJson {
    dependencies: BTreeMap<String, String>,
}

pub struct NpmIntegration {
    package: &'static NpmPackage,
    root: PathBuf,
    version: String,
    node: Arc<PinnedTool>,
    lifecycle: Lifecycle,
}

impl NpmIntegration {
    pub(crate) fn new(
        data_dir: &Path,
        node: Arc<PinnedTool>,
        package: &'static NpmPackage,
    ) -> anyhow::Result<Self> {
        let manifest: PackageJson = serde_json::from_str(package.package_json)?;
        let integration = Self {
            root: data_dir.join("tools").join(package.command),
            version: manifest
                .dependencies
                .get(package.package)
                .with_context(|| format!("package.json doesn't depend on {}", package.package))?
                .clone(),
            package,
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
        let complete = |version: &str| self.root.join(version).join(self.package.cli).is_file();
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
        let cli = std::path::absolute(destination.join(self.package.cli))?;
        let quote =
            |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
        write_launcher(
            &bin,
            self.package.command,
            &format!("#!/bin/sh\nexec {} {} \"$@\"\n", quote(&node), quote(&cli)),
        )?;
        #[cfg(windows)]
        {
            let quote =
                |path: &Path| format!("\"{}\"", path.display().to_string().replace('%', "%%"));
            write_launcher(
                &bin,
                &format!("{}.cmd", self.package.command),
                &format!(
                    "@echo off\r\n{} {} %*\r\nexit /b %ERRORLEVEL%\r\n",
                    quote(&node),
                    quote(&cli)
                ),
            )?;
        }
        Ok(())
    }

    pub(crate) fn mcp_command(&self) -> anyhow::Result<Command> {
        let version = self
            .installed_version()
            .with_context(|| format!("{} is not installed", self.package.package))?;
        let directory = self.root.join(version);
        let mut command = Command::new(node_install::executable(&self.node));
        command.arg(directory.join(self.package.cli));
        Ok(command)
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
            .join(self.package.cli)
            .is_file()
        {
            let directory = self.root.join(&self.version);
            self.write_launchers(&directory, &directory)?;
            return Ok(());
        }
        self.node.ensure_installed().await?;
        let staging = tempfile::tempdir_in(&self.root)?;
        tokio::fs::write(
            staging.path().join("package.json"),
            self.package.package_json,
        )
        .await?;
        tokio::fs::write(
            staging.path().join("package-lock.json"),
            self.package.package_lock,
        )
        .await?;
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
            .args([
                "ci",
                "--ignore-scripts",
                "--include=optional",
                "--no-audit",
                "--no-fund",
            ])
            .current_dir(staging.path())
            .env("PATH", path)
            .stdin(Stdio::null())
            .kill_on_drop(true);
        hide_console_window(&mut command);
        let output = tokio::time::timeout(Duration::from_secs(10 * 60), command.output())
            .await
            .with_context(|| format!("{} install timed out", self.package.package))??;
        ensure!(
            output.status.success(),
            "{} install failed: {}",
            self.package.package,
            String::from_utf8_lossy(&output.stderr)
        );
        ensure!(
            staging.path().join(self.package.cli).is_file(),
            "{} package has no CLI",
            self.package.package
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

impl Software for NpmIntegration {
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
