use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::ensure;
use futures::future::BoxFuture;

use crate::integration::{Installer, Software};
use crate::tool_install::{IntegrationTool, SoftwareState, Unpack, set_executable};

pub struct CliIntegration {
    tool: IntegrationTool,
    binary: &'static str,
}

impl CliIntegration {
    fn new(
        data_dir: &Path,
        binary: &'static str,
        releases_json: &str,
        unpack: Unpack,
    ) -> anyhow::Result<Self> {
        Ok(Self {
            tool: IntegrationTool::new(data_dir, binary, releases_json, unpack)?,
            binary,
        })
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.tool.bin_dir()
    }

    pub(crate) fn is_available(&self) -> bool {
        self.tool.software_state().is_available()
    }

    pub(crate) fn command(&self) -> anyhow::Result<tokio::process::Command> {
        ensure!(self.is_available(), "{} is not installed", self.binary);
        Ok(tokio::process::Command::new(self.bin_dir().join(format!(
            "{}{}",
            self.binary,
            std::env::consts::EXE_SUFFIX
        ))))
    }
}

impl Installer for CliIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move { self.tool.software_state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.is_available() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.tool.installed_version() })
    }
}

impl Software for CliIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.install_or_update())
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.tool.uninstall())
    }
}

pub(crate) fn load_all(
    data_dir: &Path,
) -> anyhow::Result<BTreeMap<&'static str, Arc<CliIntegration>>> {
    let entries: [(&'static str, &'static str, &str, Unpack); 4] = [
        (
            "supabase",
            "supabase",
            include_str!("../../../integrations/supabase/releases.json"),
            unpack_supabase,
        ),
        (
            "fly",
            "flyctl",
            include_str!("../../../integrations/fly/releases.json"),
            unpack_flyctl,
        ),
        (
            "railway",
            "railway",
            include_str!("../../../integrations/railway/releases.json"),
            unpack_railway,
        ),
        (
            "stripe",
            "stripe",
            include_str!("../../../integrations/stripe/releases.json"),
            unpack_stripe,
        ),
    ];
    let mut integrations = BTreeMap::new();
    for (id, binary, releases_json, unpack) in entries {
        integrations.insert(
            id,
            Arc::new(CliIntegration::new(
                data_dir,
                binary,
                releases_json,
                unpack,
            )?),
        );
    }
    Ok(integrations)
}

fn unpack_supabase(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    unpack_single_binary(archive, bin, "supabase", &[])
}

fn unpack_flyctl(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    unpack_single_binary(archive, bin, "flyctl", &["fly"])
}

fn unpack_railway(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    unpack_single_binary(archive, bin, "railway", &[])
}

fn unpack_stripe(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    unpack_single_binary(archive, bin, "stripe", &[])
}

fn unpack_single_binary(
    archive: &Path,
    bin: &Path,
    executable: &str,
    aliases: &[&str],
) -> anyhow::Result<()> {
    let file_name = format!("{executable}{}", std::env::consts::EXE_SUFFIX);
    if cfg!(windows) {
        unpack_zip_binary(archive, bin, &file_name)?;
    } else {
        unpack_tar_gz_binary(archive, bin, &file_name)?;
    }
    let binary = bin.join(&file_name);
    ensure!(binary.is_file(), "archive has no {file_name}");
    set_executable(&binary)?;
    for alias in aliases {
        let alias_name = format!("{alias}{}", std::env::consts::EXE_SUFFIX);
        let alias_path = bin.join(alias_name);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&file_name, &alias_path)?;
        #[cfg(not(unix))]
        std::fs::copy(&binary, &alias_path)?;
    }
    Ok(())
}

fn unpack_tar_gz_binary(archive: &Path, bin: &Path, file_name: &str) -> anyhow::Result<()> {
    let target = OsStr::new(file_name);
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?));
    for entry in archive.entries()? {
        let mut entry = entry?;
        if entry.header().entry_type().is_file() && entry.path()?.file_name() == Some(target) {
            entry.unpack(bin.join(file_name))?;
            break;
        }
    }
    Ok(())
}

fn unpack_zip_binary(archive: &Path, bin: &Path, file_name: &str) -> anyhow::Result<()> {
    let target = OsStr::new(file_name);
    let mut archive = zip::ZipArchive::new(File::open(archive)?)?;
    for index in 0..archive.len() {
        let mut file = archive.by_index(index)?;
        if file.is_file() && Path::new(&*file.name()?).file_name() == Some(target) {
            std::io::copy(&mut file, &mut File::create(bin.join(file_name))?)?;
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
