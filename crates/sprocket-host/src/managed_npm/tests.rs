use super::*;

const PACKAGE_JSON: &str = r#"{"dependencies":{"fixture":"1.2.3"}}"#;
const PACKAGE_LOCK: &str = r#"{"lockfileVersion":3}"#;
const CLI: &str = "node_modules/fixture/bin/main.js";

fn installer(directory: &Path, node: Arc<PinnedTool>) -> ManagedNpmInstaller {
    ManagedNpmInstaller::new(
        directory,
        "fixture",
        "bin/main.js",
        PACKAGE_JSON,
        PACKAGE_LOCK,
        node,
        InstallScripts::Ignore,
    )
    .unwrap()
}

#[tokio::test]
async fn retries_failed_install_and_preserves_existing_version() {
    let directory = tempfile::tempdir().unwrap();
    let node = Arc::new(node_install::installer(directory.path()).unwrap());
    let executable = node_install::executable(&node);
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, "#!/bin/sh\necho offline >&2\nexit 1\n").unwrap();
    set_executable(&executable).unwrap();
    let integration = installer(directory.path(), Arc::clone(&node));

    let previous = integration.root.join("1.0.0");
    std::fs::create_dir_all(previous.join("node_modules/fixture/bin")).unwrap();
    std::fs::write(previous.join(CLI), "previous CLI").unwrap();
    integration.write_launchers(&previous, &previous).unwrap();
    assert!(integration.install_or_update().await.is_err());
    assert!(matches!(integration.state(), SoftwareState::Retry { .. }));
    assert!(integration.ready().await);
    assert_eq!(integration.install_dir(), previous);
    assert_eq!(
        std::fs::read_to_string(previous.join(CLI)).unwrap(),
        "previous CLI"
    );

    std::fs::write(
        &executable,
        "#!/bin/sh\nmkdir -p node_modules/fixture/bin\necho installed > node_modules/fixture/bin/main.js\n",
    )
    .unwrap();
    integration.install_or_update().await.unwrap();
    assert_eq!(integration.state(), SoftwareState::Installed);
    assert!(integration.bin_dir().join("fixture").is_file());
    integration.uninstall().await.unwrap();
    assert_eq!(integration.state(), SoftwareState::NotInstalled);
    assert!(!previous.exists());
}

#[tokio::test]
async fn launcher_uses_managed_node_and_preserves_arguments() {
    let directory = tempfile::Builder::new()
        .prefix("managed npm ' test ")
        .tempdir()
        .unwrap();
    let node = Arc::new(node_install::installer(directory.path()).unwrap());
    let executable = node_install::executable(&node);
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n").unwrap();
    set_executable(&executable).unwrap();
    let integration = installer(directory.path(), node);
    let installed = integration.root.join(&integration.version);
    std::fs::create_dir_all(installed.join("node_modules/fixture/bin")).unwrap();
    std::fs::write(installed.join(CLI), "cli").unwrap();
    integration.write_launchers(&installed, &installed).unwrap();

    let bad_bin = directory.path().join("bad bin");
    std::fs::create_dir(&bad_bin).unwrap();
    std::fs::write(bad_bin.join("node"), "#!/bin/sh\nexit 99\n").unwrap();
    set_executable(&bad_bin.join("node")).unwrap();
    let output = Command::new(integration.bin_dir().join("fixture"))
        .arg("argument with spaces")
        .env("PATH", bad_bin)
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        format!("{}\nargument with spaces\n", installed.join(CLI).display())
    );
}
