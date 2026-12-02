#[path = "installer/unpack.rs"]
mod unpack;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, ensure};
use futures::future::BoxFuture;
use serde::Deserialize;
use tokio::process::Command;

use crate::integration::{Installer, Software};
use crate::tool_install::{
    Activity, Asset, INSTALL_LOCK, IntegrationTool, Lifecycle, SoftwareState, acquire_lock,
    download_atomic, large_download_client,
};

const RELEASES: &str = include_str!("releases.json");
const SETUP_SCRIPT: &str = include_str!("setup.py");
const SETUP_MARKER: &str = ".sprocket-mcp";

#[derive(Deserialize)]
struct Release {
    addon: Asset,
}

pub struct BlenderIntegration {
    tool: IntegrationTool,
    resources: PathBuf,
    addon: Asset,
    client: reqwest::Client,
    lifecycle: Lifecycle,
}

impl BlenderIntegration {
    pub(crate) fn new(data_dir: &Path) -> anyhow::Result<Self> {
        let release: Release = serde_json::from_str(RELEASES)?;
        Ok(Self {
            tool: IntegrationTool::new(data_dir, "blender", RELEASES, unpack::unpack)?,
            resources: data_dir.join("blender"),
            addon: release.addon,
            client: large_download_client()?,
            lifecycle: Lifecycle::default(),
        })
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.tool.bin_dir()
    }

    fn configured(&self) -> bool {
        std::fs::read_to_string(self.resources.join(SETUP_MARKER))
            .is_ok_and(|pin| pin == self.addon.checksum.sha256)
    }

    pub(crate) fn environment(&self) -> Vec<(OsString, OsString)> {
        if self.tool.installed_version().is_none() {
            return Vec::new();
        }
        let resources = &self.resources;
        [
            ("BLENDER_USER_RESOURCES", resources.clone()),
            ("BLENDER_USER_CONFIG", resources.join("config")),
            ("BLENDER_USER_EXTENSIONS", resources.join("extensions")),
            ("BLENDER_USER_SCRIPTS", resources.join("scripts")),
            ("BLENDER_USER_DATAFILES", resources.join("datafiles")),
        ]
        .into_iter()
        .map(|(name, path)| (name.into(), path.into_os_string()))
        .collect()
    }

    fn state(&self) -> SoftwareState {
        match self.lifecycle.activity() {
            Activity::Installing => SoftwareState::Installing,
            Activity::Failed(error) => SoftwareState::Retry { error },
            Activity::Idle => match self.tool.software_state() {
                state if !state.is_available() || self.configured() => state,
                _ if self.resources.join(SETUP_MARKER).is_file() => SoftwareState::UpdateAvailable,
                _ => SoftwareState::NotInstalled,
            },
        }
    }

    async fn configure(&self) -> anyhow::Result<()> {
        let bin = self.bin_dir();
        let version = bin.parent().expect("Blender version directory");
        let _lock = acquire_lock(version.join(INSTALL_LOCK)).await?;
        if self.configured() {
            return Ok(());
        }
        let resources = &self.resources;
        tokio::fs::create_dir_all(&resources).await?;
        let temporary = tempfile::tempdir_in(version)?;
        let archive = temporary.path().join("mcp.zip");
        download_atomic(
            &self.client,
            &self.addon.url,
            &self.addon.checksum,
            &archive,
        )
        .await?;
        let script = temporary.path().join("setup.py");
        tokio::fs::write(&script, SETUP_SCRIPT).await?;
        let output = tokio::time::timeout(
            Duration::from_secs(120),
            Command::new(bin.join(format!("blender{}", std::env::consts::EXE_SUFFIX)))
                .args([
                    "--background",
                    "--online-mode",
                    "--python-exit-code",
                    "1",
                    "--python",
                ])
                .arg(script)
                .arg("--")
                .arg(archive)
                .envs(self.environment())
                .stdin(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .context("Blender MCP setup timed out")??;
        ensure!(
            output.status.success(),
            "Blender MCP setup failed ({}):\n{}\n{}",
            output.status,
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        tokio::fs::write(resources.join(SETUP_MARKER), &self.addon.checksum.sha256).await?;
        Ok(())
    }
}

impl Installer for BlenderIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move { self.state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.state().is_available() && self.configured() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.tool.installed_version() })
    }
}

impl Software for BlenderIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.lifecycle.run(async {
            self.tool.install_or_update().await?;
            self.configure().await
        }))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.lifecycle.run(async {
            self.tool.uninstall().await?;
            match tokio::fs::remove_dir_all(&self.resources).await {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
                _ => Ok(()),
            }
        }))
    }
}

#[cfg(test)]
#[path = "installer/tests.rs"]
mod tests;
