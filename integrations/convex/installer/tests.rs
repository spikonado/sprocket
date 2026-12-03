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
    let previous = integration.root.join("1.0.0");
    std::fs::create_dir_all(previous.join("node_modules/convex/bin")).unwrap();
    std::fs::write(previous.join(CLI), "previous CLI").unwrap();

    assert!(integration.install_or_update().await.is_err());
    assert!(matches!(integration.state(), SoftwareState::Retry { .. }));
    assert_eq!(integration.install_dir(), previous);
    assert_eq!(
        std::fs::read_to_string(previous.join(CLI)).unwrap(),
        "previous CLI"
    );

    std::fs::write(
        &executable,
        "#!/bin/sh\nmkdir -p node_modules/convex/bin node_modules/.bin\necho installed > node_modules/convex/bin/main.js\nln -s ../convex/bin/main.js node_modules/.bin/convex\n",
    ).unwrap();
    integration.install_or_update().await.unwrap();
    assert_eq!(integration.state(), SoftwareState::Installed);
    assert_eq!(
        integration.install_dir(),
        integration.root.join(&integration.version)
    );
    assert_eq!(
        std::fs::read_to_string(integration.bin_dir().join("convex")).unwrap(),
        "installed\n"
    );

    integration.uninstall().await.unwrap();
    assert_eq!(integration.state(), SoftwareState::NotInstalled);
    assert!(!previous.exists());
}
