#[cfg(target_os = "linux")]
#[test]
fn published_launcher_keeps_libraries_resources_and_relative_links() {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::process::Command;

    let data = tempfile::tempdir().unwrap();
    let source = data.path().join("source");
    let root = source.join("blender-test-linux-x64");
    fs::create_dir_all(root.join("lib")).unwrap();
    fs::create_dir_all(root.join("5.1/scripts")).unwrap();
    fs::write(
        root.join("blender"),
        "#!/bin/sh\nroot=$(dirname \"$(readlink -f \"$0\")\")\ncat \"$root/lib/libtest.so\" \"$root/5.1/scripts/test.py\"\nprintf '%s\\n' \"$@\"\n",
    )
    .unwrap();
    fs::set_permissions(root.join("blender"), fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(root.join("lib/libtest.so.1"), "library\n").unwrap();
    symlink("libtest.so.1", root.join("lib/libtest.so")).unwrap();
    fs::write(root.join("5.1/scripts/test.py"), "resource\n").unwrap();
    let archive = data.path().join("download");
    super::run(
        Command::new("tar")
            .arg("-cJf")
            .arg(&archive)
            .arg("-C")
            .arg(&source)
            .arg("blender-test-linux-x64"),
    )
    .unwrap();
    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    let executable = published.join("blender");
    assert!(!fs::read_link(&executable).unwrap().is_absolute());
    let result = Command::new(executable)
        .args(["--background", "a path with spaces", "one'quote"])
        .output()
        .unwrap();
    assert!(result.status.success());
    assert!(result.stderr.is_empty());
    assert_eq!(
        result.stdout,
        b"library\nresource\n--background\na path with spaces\none'quote\n"
    );
}

#[cfg(windows)]
#[test]
fn published_portable_package_keeps_libraries_and_resources_beside_executable() {
    use std::fs::{self, File};
    use std::io::Write;

    let data = tempfile::tempdir().unwrap();
    let archive = data.path().join("download");
    let mut zip = zip::ZipWriter::new(File::create(&archive).unwrap());
    let files = [
        ("blender.exe", "app"),
        ("python311.dll", "library"),
        ("5.1/scripts/test.py", "resource"),
    ];
    for (name, content) in files {
        zip.start_file(
            format!("blender-test-windows-x64/{name}"),
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    for (name, content) in files {
        assert_eq!(fs::read(published.join(name)).unwrap(), content.as_bytes());
    }
}

#[cfg(target_os = "macos")]
#[test]
fn published_dmg_keeps_bundle_and_relative_links_after_unmount() {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::process::Command;

    let data = tempfile::tempdir().unwrap();
    let source = data.path().join("source");
    let contents = source.join("Blender.app/Contents");
    fs::create_dir_all(contents.join("MacOS/lib")).unwrap();
    fs::create_dir_all(contents.join("Resources/5.1")).unwrap();
    fs::write(contents.join("MacOS/Blender"), "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(
        contents.join("MacOS/Blender"),
        fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    fs::write(contents.join("Resources/5.1/test.py"), "resource").unwrap();
    fs::write(contents.join("MacOS/lib/libtest.1.dylib"), "library").unwrap();
    symlink("libtest.1.dylib", contents.join("MacOS/lib/libtest.dylib")).unwrap();
    symlink("../Resources/5.1", contents.join("MacOS/resources")).unwrap();
    let archive = data.path().join("release.dmg");
    super::run(
        Command::new("hdiutil")
            .args(["create", "-format", "UDZO", "-volname", "Blender Test"])
            .arg("-srcfolder")
            .arg(&source)
            .arg(&archive),
    )
    .unwrap();
    let staging = data.path().join("staging");
    fs::create_dir(&staging).unwrap();
    super::unpack(&archive, &staging).unwrap();
    let published = data.path().join("user's private install");
    fs::rename(staging, &published).unwrap();

    let executable = published.join("blender");
    assert!(!fs::read_link(&executable).unwrap().is_absolute());
    assert!(Command::new(executable).status().unwrap().success());
    assert_eq!(
        fs::read(published.join("Blender.app/Contents/MacOS/resources/test.py")).unwrap(),
        b"resource"
    );
    assert_eq!(
        fs::read(published.join("Blender.app/Contents/MacOS/lib/libtest.dylib")).unwrap(),
        b"library"
    );
}
