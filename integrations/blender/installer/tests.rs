use super::*;

#[tokio::test]
async fn extension_setup_and_managed_profile_lifecycle() {
    let data = tempfile::tempdir().unwrap();
    let blender = BlenderIntegration::new(data.path()).unwrap();
    assert!(blender.environment().is_empty());
    std::fs::create_dir_all(blender.bin_dir()).unwrap();
    std::fs::write(
        blender
            .bin_dir()
            .join(format!("blender{}", std::env::consts::EXE_SUFFIX)),
        "native app",
    )
    .unwrap();

    assert_eq!(blender.state(), SoftwareState::NotInstalled);
    assert!(!blender.ready().await);
    let environment = blender.environment();
    assert!(environment.contains(&(
        "BLENDER_USER_CONFIG".into(),
        blender.resources.join("config").into_os_string(),
    )));

    std::fs::create_dir_all(&blender.resources).unwrap();
    let marker = blender.resources.join(SETUP_MARKER);
    std::fs::write(&marker, "previous extension pin").unwrap();
    assert_eq!(blender.state(), SoftwareState::UpdateAvailable);
    assert!(!blender.ready().await);

    std::fs::write(marker, &blender.addon.checksum.sha256).unwrap();
    assert_eq!(blender.state(), SoftwareState::Installed);
    assert!(blender.ready().await);

    let preferences = blender.resources.join("config/userpref.blend");
    std::fs::create_dir_all(preferences.parent().unwrap()).unwrap();
    std::fs::write(&preferences, "saved preferences").unwrap();
    let native_root = blender
        .bin_dir()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf();
    let previous = native_root.join("1.0.0/bin");
    std::fs::create_dir_all(&previous).unwrap();
    std::fs::write(previous.join("blender"), "old native app").unwrap();
    blender.install_or_update().await.unwrap();
    assert!(!previous.exists());
    assert_eq!(
        std::fs::read_to_string(&preferences).unwrap(),
        "saved preferences"
    );
    drop(blender);
    let blender = BlenderIntegration::new(data.path()).unwrap();
    crate::tool_install::remove_owned_contents(&native_root).unwrap();
    assert_eq!(
        std::fs::read_to_string(&preferences).unwrap(),
        "saved preferences"
    );

    blender.uninstall().await.unwrap();
    assert_eq!(blender.state(), SoftwareState::NotInstalled);
    assert!(blender.environment().is_empty());
    assert!(!blender.resources.exists());
}
