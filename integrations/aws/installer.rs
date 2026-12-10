use std::path::{Path, PathBuf};

use anyhow::ensure;
use futures::future::BoxFuture;

use crate::integration::{Installer, Software};
use crate::tool_install::{IntegrationTool, SoftwareState};

const AWS: &str = if cfg!(windows) { "aws.exe" } else { "aws" };

pub struct AwsIntegration {
    tool: IntegrationTool,
}

impl AwsIntegration {
    pub(crate) fn new(data_dir: &Path) -> anyhow::Result<Self> {
        Ok(Self {
            tool: IntegrationTool::new(data_dir, "aws", include_str!("releases.json"), unpack)?,
        })
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.tool.bin_dir()
    }

    pub(crate) fn command(&self) -> anyhow::Result<tokio::process::Command> {
        ensure!(
            self.tool.software_state().is_available(),
            "AWS CLI is not installed"
        );
        Ok(tokio::process::Command::new(self.bin_dir().join(AWS)))
    }
}

fn unpack(archive: &Path, directory: &Path) -> anyhow::Result<()> {
    platform::unpack(archive, directory)
}

fn move_runtime(source: &Path, directory: &Path) -> anyhow::Result<()> {
    ensure!(
        source.join(AWS).is_file(),
        "AWS CLI package has no {}",
        source.join(AWS).display()
    );
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        std::fs::rename(entry.path(), directory.join(entry.file_name()))?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs::File;
    use std::path::Path;

    pub(super) fn unpack(archive: &Path, directory: &Path) -> anyhow::Result<()> {
        let temporary = tempfile::tempdir_in(directory)?;
        zip::ZipArchive::new(File::open(archive)?)?.extract(temporary.path())?;
        super::move_runtime(&temporary.path().join("aws/dist"), directory)
    }
}

#[cfg(any(target_os = "macos", windows))]
fn run(command: &mut std::process::Command) -> anyhow::Result<()> {
    let output = command.stdin(std::process::Stdio::null()).output()?;
    ensure!(
        output.status.success(),
        "{:?} exited with {}: {} {}",
        command.get_program(),
        output.status,
        String::from_utf8_lossy(&output.stdout).trim(),
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}

#[cfg(target_os = "macos")]
mod platform {
    use std::path::Path;
    use std::process::Command;

    pub(super) fn unpack(archive: &Path, directory: &Path) -> anyhow::Result<()> {
        let temporary = tempfile::tempdir_in(directory)?;
        let expanded = temporary.path().join("expanded");
        super::run(
            Command::new("/usr/sbin/pkgutil")
                .arg("--expand-full")
                .arg(archive)
                .arg(&expanded),
        )?;
        super::move_runtime(&expanded.join("aws-cli.pkg/Payload/aws-cli"), directory)
    }
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::Command;

    pub(super) fn unpack(archive: &Path, directory: &Path) -> anyhow::Result<()> {
        let temporary = tempfile::tempdir_in(directory)?;
        let msi = temporary.path().join("aws.msi");
        std::fs::copy(archive, &msi)?;
        let image = temporary.path().join("image");
        let mut target = OsString::from("TARGETDIR=\"");
        target.push(&image);
        target.push("\"");
        super::run(
            Command::new("msiexec.exe")
                .arg("/a")
                .arg(msi)
                .args(["/qn", "/norestart"])
                // MSI properties require quotes around the value, not the whole argument.
                .raw_arg(target),
        )?;
        super::move_runtime(&image.join("Amazon/AWSCLIV2"), directory)
    }
}

impl Installer for AwsIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async { self.tool.software_state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async { self.tool.software_state().is_available() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { self.tool.installed_version() })
    }
}

impl Software for AwsIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.install_or_update())
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.uninstall())
    }
}

#[cfg(test)]
#[path = "installer/tests.rs"]
mod tests;
