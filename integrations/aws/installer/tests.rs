#![cfg(target_os = "linux")]

use super::*;

#[tokio::test]
async fn linux_runtime_runs_after_staging_is_published() {
    use std::fs::File;
    use std::io::Write;

    let data = tempfile::Builder::new()
        .prefix("AWS's managed runtime ")
        .tempdir()
        .unwrap();
    let archive = data.path().join("download");
    {
        let mut archive = zip::ZipWriter::new(File::create(&archive).unwrap());
        for (name, contents, mode) in [
            (
                "aws/dist/aws",
                b"#!/bin/sh\nHERE=\"$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\"\ncat \"$HERE/awscli/botocore/data/service.json\"\nprintf '<%s>\\n' \"$@\"\n".as_slice(),
                0o755,
            ),
            (
                "aws/dist/awscli/botocore/data/service.json",
                b"service data\n".as_slice(),
                0o644,
            ),
            ("aws/dist/libpython.so", b"Python runtime".as_slice(), 0o644),
            (
                "aws/install",
                b"#!/bin/sh\nexit 1\n".as_slice(),
                0o755,
            ),
        ] {
            archive
                .start_file(
                    name,
                    zip::write::SimpleFileOptions::default().unix_permissions(mode),
                )
                .unwrap();
            archive.write_all(contents).unwrap();
        }
        archive.finish().unwrap();
    }
    let staging = tempfile::tempdir_in(data.path()).unwrap();
    unpack(&archive, staging.path()).unwrap();
    let integration = AwsIntegration::new(data.path()).unwrap();
    let bin = integration.bin_dir();
    std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
    std::fs::rename(staging.path(), &bin).unwrap();

    let output = integration
        .command()
        .unwrap()
        .args(["--name", "name with spaces and 'quotes'", ""])
        .output()
        .await
        .unwrap();

    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        output.stdout,
        b"service data\n<--name>\n<name with spaces and 'quotes'>\n<>\n"
    );
    assert_eq!(
        std::fs::read(bin.join("libpython.so")).unwrap(),
        b"Python runtime"
    );
    assert_eq!(integration.software_state().await, SoftwareState::Installed);
}
