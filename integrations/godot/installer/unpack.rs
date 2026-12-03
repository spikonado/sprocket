use std::path::Path;

use anyhow::ensure;

pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
    platform::unpack(archive, bin)?;
    let executable = if cfg!(windows) {
        bin.join("godot.cmd")
    } else {
        bin.join("godot")
    };
    ensure!(
        executable.is_file(),
        "Godot release has no {}",
        executable.display()
    );
    Ok(())
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs::{self, File};
    use std::path::Path;

    use anyhow::ensure;

    use crate::tool_install::set_executable;

    pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
        let payload = tempfile::tempdir_in(bin)?;
        zip::ZipArchive::new(File::open(archive)?)?.extract(payload.path())?;
        let entries = fs::read_dir(payload.path())?.collect::<Result<Vec<_>, _>>()?;
        ensure!(
            entries.len() == 1 && entries[0].file_type()?.is_file(),
            "Godot Linux archive must contain one executable"
        );
        let executable = bin.join("godot");
        fs::rename(entries[0].path(), &executable)?;
        set_executable(&executable)?;
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use std::fs::{self, File};
    use std::path::Path;

    use anyhow::{Context, ensure};

    pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
        let app = bin.join("app");
        fs::create_dir(&app)?;
        zip::ZipArchive::new(File::open(archive)?)?.extract(&app)?;
        let mut console_name = None;
        for entry in fs::read_dir(&app)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if entry.file_type()?.is_file() && name.ends_with("_console.exe") {
                ensure!(
                    console_name.replace(name.to_string()).is_none(),
                    "Godot Windows archive has multiple console executables"
                );
            }
        }
        let console_name = console_name.context("Godot Windows archive has no *_console.exe")?;
        let gui_name = format!("{}.exe", console_name.trim_end_matches("_console.exe"));
        ensure!(
            app.join(&gui_name).is_file(),
            "Godot Windows archive is missing sibling executable {gui_name}"
        );
        // Keep the console wrapper beside its sibling GUI executable under app/ so stdout and
        // stderr stay attached in cmd, PowerShell, and Git Bash even after staging is renamed.
        fs::write(
            bin.join("godot.cmd"),
            format!("@echo off\r\n\"%~dp0app\\{console_name}\" %*\r\n"),
        )?;
        fs::write(
            bin.join("godot"),
            format!("#!/bin/sh\nexec \"$(dirname \"$0\")/app/{console_name}\" \"$@\"\n"),
        )?;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::os::unix::fs::symlink;
    use std::path::Path;
    use std::process::{Command, Stdio};

    use anyhow::{Context, ensure};

    pub(super) fn unpack(archive: &Path, bin: &Path) -> anyhow::Result<()> {
        let output = Command::new("ditto")
            .args(["-xk"])
            .arg(archive)
            .arg(bin)
            .stdin(Stdio::null())
            .output()
            .context("run ditto for Godot installation")?;
        ensure!(
            output.status.success(),
            "ditto exited with {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        );
        ensure!(
            bin.join("Godot.app/Contents/MacOS/Godot").is_file(),
            "Godot macOS archive has no Godot.app/Contents/MacOS/Godot"
        );
        // Keep the signed bundle intact and the launcher valid after staging is renamed.
        symlink("Godot.app/Contents/MacOS/Godot", bin.join("godot"))?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "unpack/tests.rs"]
mod tests;
