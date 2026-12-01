use std::path::Path;

use anyhow::ensure;

pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    platform::unpack(archive, bin)?;
    for command in ["solidcraft", "solidcraft-cli"] {
        let executable = bin.join(format!("{command}{}", std::env::consts::EXE_SUFFIX));
        ensure!(
            executable.is_file(),
            "SolidCraft release has no {}",
            executable.display()
        );
    }
    Ok(())
}

#[cfg(any(target_os = "linux", windows))]
fn payload_root(payload: &Path) -> anyhow::Result<std::path::PathBuf> {
    let entries = std::fs::read_dir(payload)?.collect::<Result<Vec<_>, _>>()?;
    ensure!(
        entries.len() == 1 && entries[0].file_type()?.is_dir(),
        "SolidCraft archive must contain one package directory"
    );
    Ok(entries[0].path())
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs::File;
    use std::os::unix::fs::symlink;
    use std::path::Path;

    use crate::tool_install::set_executable;

    pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
        let payload = bin.join("app");
        tar::Archive::new(flate2::read::GzDecoder::new(File::open(archive)?)).unpack(&payload)?;
        let root = super::payload_root(&payload)?;
        for command in ["solidcraft", "solidcraft-cli"] {
            let executable = root.join("bin").join(command);
            set_executable(&executable)?;
            symlink(executable.strip_prefix(bin)?, bin.join(command))?;
        }
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use std::fs::{self, File};
    use std::path::Path;

    pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
        let payload = tempfile::tempdir_in(bin)?;
        zip::ZipArchive::new(File::open(archive)?)?.extract(payload.path())?;
        let root = super::payload_root(payload.path())?;
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            fs::rename(entry.path(), bin.join(entry.file_name()))?;
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::os::unix::fs::symlink;
    use std::path::Path;
    use std::process::{Command, Stdio};

    use anyhow::ensure;

    pub(super) fn unpack(image: &Path, bin: &Path) -> anyhow::Result<()> {
        let mount = tempfile::tempdir()?;
        run(Command::new("hdiutil")
            .args(["attach", "-nobrowse", "-readonly", "-noautoopen"])
            .arg("-mountpoint")
            .arg(mount.path())
            .arg(image))?;
        let copied = run(Command::new("ditto")
            .arg(mount.path().join("SolidCraft.app"))
            .arg(bin.join("SolidCraft.app")));
        let detached = run(Command::new("hdiutil").arg("detach").arg(mount.path())).or_else(|_| {
            run(Command::new("hdiutil")
                .args(["detach", "-force"])
                .arg(mount.path()))
        });
        copied.and(detached)?;
        // Relative links survive IntegrationTool's staging-directory rename and keep the
        // app and its CLI together without changing the signed bundle.
        symlink(
            "SolidCraft.app/Contents/MacOS/SolidCraft",
            bin.join("solidcraft"),
        )?;
        symlink(
            "SolidCraft.app/Contents/MacOS/solidcraft-cli",
            bin.join("solidcraft-cli"),
        )?;
        Ok(())
    }

    fn run(command: &mut Command) -> anyhow::Result<()> {
        let output = command.stdin(Stdio::null()).output()?;
        ensure!(
            output.status.success(),
            "{:?} exited with {}: {}",
            command.get_program(),
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        );
        Ok(())
    }
}

#[cfg(test)]
#[path = "unpack/tests.rs"]
mod tests;
