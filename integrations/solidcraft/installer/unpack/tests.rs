#[cfg(target_os = "linux")]
#[test]
fn staged_launchers_keep_the_app_and_cli_together_after_publish() {
    use std::fs::{self, File};
    use std::io::Cursor;
    use std::process::Command;

    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("release.tar.gz");
    let encoder =
        flate2::write::GzEncoder::new(File::create(&archive).unwrap(), flate2::Compression::fast());
    let mut tar = tar::Builder::new(encoder);
    for (name, content) in [
        ("bin/solidcraft", "#!/bin/sh\nprintf 'app\\n'\n"),
        ("bin/solidcraft-cli", "#!/bin/sh\nprintf '%s\\n' \"$@\"\n"),
        ("share/doc/solidcraft/NOTICE", "upstream notices"),
    ] {
        let mut header = tar::Header::new_gnu();
        header.set_size(content.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar.append_data(
            &mut header,
            format!("solidcraft-test-linux-x86_64/{name}"),
            Cursor::new(content),
        )
        .unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap();
    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    let cli = Command::new(published.join("solidcraft-cli"))
        .args(["mcp", "a path with spaces", "one'quote"])
        .output()
        .unwrap();
    assert!(cli.status.success());
    assert_eq!(cli.stdout, b"mcp\na path with spaces\none'quote\n");
    let app = Command::new(published.join("solidcraft")).output().unwrap();
    assert!(app.status.success());
    assert_eq!(app.stdout, b"app\n");
    assert_eq!(
        fs::read_to_string(
            published.join("app/solidcraft-test-linux-x86_64/share/doc/solidcraft/NOTICE")
        )
        .unwrap(),
        "upstream notices"
    );
}

#[cfg(windows)]
#[test]
fn portable_package_publishes_both_executables_and_notices() {
    use std::fs::{self, File};
    use std::io::Write;

    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("release.zip");
    let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
    for (name, content) in [
        ("solidcraft.exe", "app"),
        ("solidcraft-cli.exe", "cli"),
        ("NOTICE", "upstream notices"),
    ] {
        zip.start_file(
            format!("solidcraft-test-windows-x64-portable/{name}"),
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let bin = data.path().join("bin");
    fs::create_dir(&bin).unwrap();
    super::unpack(&archive, &bin).unwrap();

    assert_eq!(fs::read(bin.join("solidcraft.exe")).unwrap(), b"app");
    assert_eq!(fs::read(bin.join("solidcraft-cli.exe")).unwrap(), b"cli");
    assert_eq!(fs::read(bin.join("NOTICE")).unwrap(), b"upstream notices");
}
