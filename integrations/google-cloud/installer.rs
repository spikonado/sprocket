use std::ffi::OsString;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::ensure;
use futures::future::BoxFuture;

use crate::integration::{Installer, Software};
use crate::python_install::PythonTools;
use crate::tool_install::{IntegrationTool, SoftwareState};

const GCLOUD: &str = if cfg!(windows) {
    "google-cloud-sdk/bin/gcloud.cmd"
} else {
    "google-cloud-sdk/bin/gcloud"
};

pub struct GoogleCloudIntegration {
    tool: IntegrationTool,
    python: Arc<PythonTools>,
}

impl GoogleCloudIntegration {
    pub(crate) fn new(data_dir: &Path, python: Arc<PythonTools>) -> anyhow::Result<Self> {
        Ok(Self {
            tool: IntegrationTool::new_with_executable(
                data_dir,
                "gcloud",
                include_str!("releases.json"),
                unpack,
                GCLOUD,
            )?,
            python,
        })
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.tool.bin_dir().join("google-cloud-sdk/bin")
    }

    pub(crate) fn command(&self) -> anyhow::Result<tokio::process::Command> {
        ensure!(
            self.state().is_available(),
            "Google Cloud CLI is not installed"
        );
        let mut command = tokio::process::Command::new(self.tool.bin_dir().join(GCLOUD));
        if let Some((name, value)) = self.environment() {
            command.env(name, value);
        }
        Ok(command)
    }

    fn state(&self) -> SoftwareState {
        let state = self.tool.software_state();
        if state.is_available() && !self.python.python().is_file() {
            SoftwareState::NotInstalled
        } else {
            state
        }
    }

    pub(crate) fn environment(&self) -> Option<(OsString, OsString)> {
        (self.state().is_available() && std::env::var_os("CLOUDSDK_PYTHON").is_none()).then(|| {
            (
                "CLOUDSDK_PYTHON".into(),
                self.python.python().into_os_string(),
            )
        })
    }
}

fn unpack(archive: &Path, root: &Path) -> anyhow::Result<()> {
    if cfg!(windows) {
        zip::ZipArchive::new(File::open(archive)?)?.extract(root)?;
    } else {
        tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?)).unpack(root)?;
    }
    ensure!(
        root.join(GCLOUD).is_file(),
        "Google Cloud archive has no {GCLOUD}"
    );
    Ok(())
}

impl Installer for GoogleCloudIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move { self.state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.state().is_available() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.tool.installed_version() })
    }
}

impl Software for GoogleCloudIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(
            self.tool
                .install_or_update_with(self.python.ensure_installed()),
        )
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.uninstall())
    }
}
