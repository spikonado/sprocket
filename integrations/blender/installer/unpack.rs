use std::path::Path;

use anyhow::ensure;

pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    platform::unpack(archive, bin)?;
    let executable = bin.join(format!("blender{}", std::env::consts::EXE_SUFFIX));
    ensure!(
        executable.is_file(),
        "Blender release has no {}",
        executable.display()
    );
    Ok(())
}

#[cfg(any(target_os = "linux", windows))]
fn payload_root(payload: &Path) -> anyhow::Result<std::path::PathBuf> {
    let entries = std::fs::read_dir(payload)?.collect::<Result<Vec<_>, _>>()?;
    ensure!(
        entries.len() == 1 && entries[0].file_type()?.is_dir(),
        "Blender archive must contain one package directory"
    );
    Ok(entries[0].path())
}

#[cfg(unix)]
fn run(command: &mut std::process::Command) -> anyhow::Result<()> {
    use std::process::Stdio;

    use anyhow::Context;

    let output = command
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("run {:?} for Blender installation", command.get_program()))?;
    ensure!(
        output.status.success(),
        "{:?} exited with {}: {}",
        command.get_program(),
        output.status,
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::Path;
    use std::process::Command;

    use crate::tool_install::set_executable;

    pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
        let payload = bin.join("app");
        fs::create_dir(&payload)?;
        super::run(
            Command::new("tar")
                .arg("-xJf")
                .arg(archive)
                .arg("-C")
                .arg(&payload),
        )?;
        let executable = super::payload_root(&payload)?.join("blender");
        set_executable(&executable)?;
        symlink(executable.strip_prefix(bin)?, bin.join("blender"))?;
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
    use std::process::Command;

    use super::run;

    pub(super) fn unpack(image: &Path, bin: &Path) -> anyhow::Result<()> {
        let mount = tempfile::tempdir()?;
        run(Command::new("hdiutil")
            .args(["attach", "-nobrowse", "-readonly", "-noautoopen"])
            .arg("-mountpoint")
            .arg(mount.path())
            .arg(image))?;
        let copied = run(Command::new("ditto")
            .arg(mount.path().join("Blender.app"))
            .arg(bin.join("Blender.app")));
        let detached = run(Command::new("hdiutil").arg("detach").arg(mount.path())).or_else(|_| {
            run(Command::new("hdiutil")
                .args(["detach", "-force"])
                .arg(mount.path()))
        });
        copied.and(detached)?;
        // Keep the signed bundle intact and the launcher valid after staging is renamed.
        symlink("Blender.app/Contents/MacOS/Blender", bin.join("blender"))?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "unpack/tests.rs"]
mod tests;
