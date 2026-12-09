use std::io::Write;

use super::*;

fn zip(path: &Path, entries: &[(&str, &[u8])]) {
    let mut archive = zip::ZipWriter::new(File::create(path).unwrap());
    for (name, contents) in entries {
        archive
            .start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(contents).unwrap();
    }
    archive.finish().unwrap();
}

#[test]
fn preserves_bundled_python_and_launcher_relative_paths() {
    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("azure.zip");
    let files: &[(&str, &[u8])] = &[
        ("bin/az.cmd", b"@\"%~dp0..\\python.exe\" -IBm azure.cli %*"),
        ("python.exe", b"Python executable"),
        ("python314.dll", b"Python runtime"),
        ("Lib/site-packages/azure/cli/__main__.pyc", b"CLI bytecode"),
    ];
    zip(&archive, files);
    let root = data.path().join("unpacked");

    unpack_zip(&archive, &root).unwrap();

    for (name, contents) in files {
        assert_eq!(std::fs::read(root.join(name)).unwrap(), *contents);
    }
}

#[cfg(unix)]
#[test]
fn unix_launcher_uses_private_python_and_preserves_arguments() {
    let data = tempfile::Builder::new()
        .prefix("Azure's managed runtime ")
        .tempdir()
        .unwrap();
    let archive = data.path().join("azure.tgz");
    {
        let file = File::create(&archive).unwrap();
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            file,
            flate2::Compression::fast(),
        ));
        for (path, content) in [
            (
                "libexec/bin/az",
                b"#!/bin/sh\nexec \"$AZ_PYTHON\" \"$@\"\n".as_slice(),
            ),
            (
                "libexec/lib/python3.14/site-packages/azure/cli/__main__.py",
                b"CLI".as_slice(),
            ),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_mode(0o755);
            header.set_size(content.len() as u64);
            header.set_cksum();
            tar.append_data(&mut header, path, content).unwrap();
        }
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        link.set_mode(0o755);
        link.set_cksum();
        tar.append_link(&mut link, "bin/az", "../libexec/bin/az")
            .unwrap();
        tar.into_inner().unwrap().finish().unwrap();
    }
    let python = Arc::new(PythonTools::new(data.path()).unwrap());
    let tool = AzureIntegration::new(data.path(), python).unwrap();
    let runtime = tool.python_dir.join("bin/python3.14");
    std::fs::create_dir_all(runtime.parent().unwrap()).unwrap();
    std::fs::write(&runtime, b"#!/bin/sh\nprintf '<%s>\\n' \"$@\"\n").unwrap();
    set_executable(&runtime).unwrap();

    unpack_tar_gz(&archive, &tool.tool.bin_dir()).unwrap();

    let output = std::process::Command::new(tool.bin_dir().join("az"))
        .args(["--name", "name with spaces and 'quotes'", ""])
        .env("AZ_PYTHON", "/not/the/managed/python")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        "<--name>\n<name with spaces and 'quotes'>\n<>\n"
    );
    assert_eq!(tool.state(), SoftwareState::Installed);
}

#[cfg(unix)]
#[tokio::test]
async fn dependency_installation_reports_activity_and_failure() {
    let data = tempfile::tempdir().unwrap();
    let python = Arc::new(PythonTools::new(data.path()).unwrap());
    let uv = python.uv();
    std::fs::create_dir_all(uv.parent().unwrap()).unwrap();
    std::fs::write(
        &uv,
        b"#!/bin/sh\necho 'Python dependency failed' >&2\nexit 1\n",
    )
    .unwrap();
    set_executable(&uv).unwrap();
    let tool = AzureIntegration::new(data.path(), python).unwrap();
    let install = tool.install_or_update();
    tokio::pin!(install);

    assert!(futures::poll!(&mut install).is_pending());
    assert_eq!(tool.state(), SoftwareState::Installing);
    let error = install.await.unwrap_err();
    assert!(error.to_string().contains("Python dependency failed"));
    assert!(
        matches!(tool.state(), SoftwareState::Retry { error } if error.contains("Python dependency failed"))
    );
}
