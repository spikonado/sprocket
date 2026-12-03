#[cfg(target_os = "linux")]
#[test]
fn published_linux_archive_extracts_executable_binary() {
    use std::fs::{self, File};
    use std::io::Write;
    use std::process::Command;

    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("download");
    let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
    zip.start_file(
        "Godot_v4.7.2-stable_linux.x86_64",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(b"#!/bin/sh\nprintf '%s\\n' \"$@\"\n")
        .unwrap();
    zip.finish().unwrap();

    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    let result = Command::new(published.join("godot"))
        .args(["--headless", "a path with spaces", "one'quote"])
        .output()
        .unwrap();
    assert!(result.status.success());
    assert!(result.stderr.is_empty());
    assert_eq!(
        result.stdout,
        b"--headless\na path with spaces\none'quote\n"
    );
}

#[cfg(windows)]
#[test]
fn published_windows_archive_creates_relative_console_launchers() {
    use std::fs::{self, File};
    use std::io::Write;

    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("download");
    let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
    for (name, content) in [
        ("Godot_v4.7.2-stable_win64.exe", "gui"),
        ("Godot_v4.7.2-stable_win64_console.exe", "console"),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();

    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    assert_eq!(
        fs::read(published.join("app/Godot_v4.7.2-stable_win64.exe")).unwrap(),
        b"gui"
    );
    assert_eq!(
        fs::read(published.join("app/Godot_v4.7.2-stable_win64_console.exe")).unwrap(),
        b"console"
    );
    let cmd = fs::read_to_string(published.join("godot.cmd")).unwrap();
    assert!(cmd.contains(r"%~dp0app\Godot_v4.7.2-stable_win64_console.exe"));
    let sh = fs::read_to_string(published.join("godot")).unwrap();
    assert!(sh.contains("$(dirname \"$0\")/app/Godot_v4.7.2-stable_win64_console.exe"));
}

#[cfg(target_os = "macos")]
#[test]
fn published_macos_zip_keeps_bundle_and_relative_link() {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    let data = tempfile::tempdir().unwrap();
    let source = data.path().join("source");
    let macos_dir = source.join("Godot.app/Contents/MacOS");
    fs::create_dir_all(&macos_dir).unwrap();
    let binary = macos_dir.join("Godot");
    fs::write(&binary, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n").unwrap();
    fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
    let archive = data.path().join("release.zip");
    let status = Command::new("ditto")
        .args(["-ck", "--keepParent"])
        .arg(source.join("Godot.app"))
        .arg(&archive)
        .status()
        .unwrap();
    assert!(status.success());

    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    let executable = published.join("godot");
    assert!(!fs::read_link(&executable).unwrap().is_absolute());
    let result = Command::new(executable).arg("--version").output().unwrap();
    assert!(result.status.success());
    assert_eq!(result.stdout, b"--version\n");
}
