use super::*;

#[tokio::test]
async fn failed_update_keeps_installed_cli_and_can_be_retried() {
    let directory = tempfile::tempdir().unwrap();
    let node = Arc::new(node_install::installer(directory.path()).unwrap());
    let executable = node_install::executable(&node);
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, "#!/bin/sh\necho offline >&2\nexit 1\n").unwrap();
    crate::tool_install::set_executable(&executable).unwrap();
    let integration = ConvexIntegration::new(directory.path(), node).unwrap();
    std::fs::create_dir_all(
        integration
            .root
            .join(&integration.version)
            .join("node_modules"),
    )
    .unwrap();
    assert!(integration.install_or_update().await.is_err());
    assert!(!integration.ready().await);
    let previous = integration.root.join("1.0.0");
    std::fs::create_dir_all(previous.join("node_modules/convex/bin")).unwrap();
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

    let (_, lease) = integration.mcp_command().await.unwrap();
    std::fs::write(
        &executable,
        "#!/bin/sh\nmkdir -p node_modules/convex/bin\necho installed > node_modules/convex/bin/main.js\n",
    ).unwrap();
    integration.install_or_update().await.unwrap();
    assert_eq!(integration.state(), SoftwareState::Installed);
    assert_eq!(
        integration.install_dir(),
        integration.root.join(&integration.version)
    );
    assert!(integration.bin_dir().join("convex").is_file());

    assert!(integration.uninstall().await.is_err());
    assert_eq!(
        integration.install_dir(),
        integration.root.join(&integration.version)
    );
    assert!(integration.install_dir().join(CLI).is_file());
    drop(lease);
    integration.uninstall().await.unwrap();
    assert_eq!(integration.state(), SoftwareState::NotInstalled);
    assert!(!previous.exists());
}

#[tokio::test]
async fn launcher_uses_managed_node_despite_inherited_path() {
    let directory = tempfile::Builder::new()
        .prefix("convex ' test ")
        .tempdir()
        .unwrap();
    let node = Arc::new(node_install::installer(directory.path()).unwrap());
    let executable = node_install::executable(&node);
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n").unwrap();
    crate::tool_install::set_executable(&executable).unwrap();
    let integration = ConvexIntegration::new(directory.path(), node).unwrap();
    let destination = integration.root.join(&integration.version);
    std::fs::create_dir_all(destination.join("node_modules/convex/bin")).unwrap();
    std::fs::write(destination.join(CLI), "cli").unwrap();
    integration
        .write_launchers(&destination, &destination)
        .unwrap();

    let bad_bin = directory.path().join("bad bin");
    std::fs::create_dir(&bad_bin).unwrap();
    std::fs::write(bad_bin.join("node"), "#!/bin/sh\nexit 99\n").unwrap();
    crate::tool_install::set_executable(&bad_bin.join("node")).unwrap();
    let output = Command::new(integration.bin_dir().join("convex"))
        .arg("argument with spaces")
        .env("PATH", bad_bin)
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        format!(
            "{}\nargument with spaces\n",
            destination.join(CLI).display()
        )
    );
    assert_eq!(std::fs::read_dir(integration.bin_dir()).unwrap().count(), 1);
}
