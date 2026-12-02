use super::*;

#[tokio::test]
async fn native_app_without_extension_setup_is_not_ready() {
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
        blender.resources_dir().join("config").into_os_string(),
    )));

    std::fs::create_dir_all(blender.resources_dir()).unwrap();
    let marker = blender.resources_dir().join(SETUP_MARKER);
    std::fs::write(&marker, "previous extension pin").unwrap();
    assert_eq!(blender.state(), SoftwareState::UpdateAvailable);
    assert!(!blender.ready().await);

    std::fs::write(marker, &blender.addon.checksum.sha256).unwrap();
    assert_eq!(blender.state(), SoftwareState::Installed);
    assert!(blender.ready().await);

    blender.uninstall().await.unwrap();
    assert_eq!(blender.state(), SoftwareState::NotInstalled);
    assert!(blender.environment().is_empty());
}
