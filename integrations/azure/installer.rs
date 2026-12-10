use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::ensure;
use futures::future::BoxFuture;

use crate::integration::{Installer, Software};
use crate::python_install::PythonTools;
use crate::tool_install::{IntegrationTool, SoftwareState, set_executable};

const PYTHON_VERSION: &str = "3.14";
const PYTHON_DIR: &str = "azure-python";
const AZ: &str = if cfg!(windows) {
    "bin/az.cmd"
} else {
    "bin/az"
};

pub struct AzureIntegration {
    tool: IntegrationTool,
    python: Arc<PythonTools>,
    python_dir: PathBuf,
}

impl AzureIntegration {
    pub(crate) fn new(data_dir: &Path, python: Arc<PythonTools>) -> anyhow::Result<Self> {
        Ok(Self {
            tool: IntegrationTool::new_with_executable(
                data_dir,
                "azure",
                include_str!("releases.json"),
                unpack,
                AZ,
            )?,
            python,
            python_dir: data_dir.join("tools").join(PYTHON_DIR),
        })
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.tool.bin_dir().join("bin")
    }

    pub(crate) fn command(&self) -> anyhow::Result<tokio::process::Command> {
        ensure!(self.state().is_available(), "Azure CLI is not installed");
        Ok(tokio::process::Command::new(self.tool.bin_dir().join(AZ)))
    }

    fn state(&self) -> SoftwareState {
        let state = self.tool.software_state();
        if state.is_available()
            && !cfg!(windows)
            && !self
                .python_dir
                .join("bin")
                .join(format!("python{PYTHON_VERSION}"))
                .is_file()
        {
            SoftwareState::NotInstalled
        } else {
            state
        }
    }
}

fn unpack(archive: &Path, directory: &Path) -> anyhow::Result<()> {
    if cfg!(windows) {
        unpack_zip(archive, directory)
    } else {
        unpack_tar_gz(archive, directory)
    }
}

fn unpack_zip(archive: &Path, directory: &Path) -> anyhow::Result<()> {
    let mut archive = zip::ZipArchive::new(File::open(archive)?)?;
    archive.extract(directory)?;
    for required in [
        "bin/az.cmd",
        "python.exe",
        "Lib/site-packages/azure/cli/__main__.pyc",
    ] {
        ensure!(
            directory.join(required).is_file(),
            "Azure CLI ZIP has no {required}"
        );
    }
    Ok(())
}

fn unpack_tar_gz(archive: &Path, directory: &Path) -> anyhow::Result<()> {
    tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?)).unpack(directory)?;
    for required in [
        "bin/az".to_string(),
        "libexec/bin/az".to_string(),
        format!("libexec/lib/python{PYTHON_VERSION}/site-packages/azure/cli/__main__.py"),
    ] {
        ensure!(
            directory.join(&required).is_file(),
            "Azure CLI tarball has no {required}"
        );
    }
    let launcher = directory.join("bin/az");
    std::fs::remove_file(&launcher)?;
    std::fs::write(
        &launcher,
        format!(
            "#!/bin/sh\nBIN=\"$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\"\nexport AZ_PYTHON=\"$BIN/../../../../{PYTHON_DIR}/bin/python{PYTHON_VERSION}\"\nexec \"$BIN/../libexec/bin/az\" \"$@\"\n"
        ),
    )?;
    set_executable(&launcher)?;
    Ok(())
}

impl Installer for AzureIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async { self.state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async { self.state().is_available() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { self.tool.installed_version() })
    }
}

impl Software for AzureIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.install_or_update_with(async {
            if !cfg!(windows) {
                self.python
                    .ensure_version(
                        PYTHON_VERSION,
                        &self.python_dir.join("installs"),
                        &self.python_dir.join("bin"),
                    )
                    .await?;
            }
            Ok(())
        }))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.uninstall())
    }
}

#[cfg(test)]
#[path = "installer/tests.rs"]
mod tests;
