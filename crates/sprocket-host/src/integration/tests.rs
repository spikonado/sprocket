use super::*;

#[tokio::test]
async fn manual_lifecycle_resolves_only_user_managed_installers() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();

    for id in [
        "aws",
        "blender",
        "cloudflare",
        "convex",
        "github",
        "godot",
        "kicad",
        "vercel",
        "solidcraft",
        "supabase",
        "fly",
        "railway",
        "stripe",
    ] {
        assert!(host.software_installer(id).is_ok(), "{id}");
    }
    for id in ["atlassian", "unknown"] {
        assert!(host.software_installer(id).is_err(), "{id}");
    }

    assert_eq!(
        host.integration_software_status("github")
            .await
            .unwrap()
            .state,
        SetupState::NotInstalled
    );
    let gh = crate::gh_install::installer(directory.path()).unwrap();
    let executable = crate::gh_install::executable(&gh);
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, b"existing gh").unwrap();
    let settings = directory.path().join("github-settings.json");
    let saved_settings = br#"{"signedInHosts":["ghe.example.com"]}"#;
    std::fs::write(&settings, saved_settings).unwrap();

    host.install_integration("github").await.unwrap();
    let status = host.integration_software_status("github").await.unwrap();
    assert_eq!(status.state, SetupState::Installed);
    assert_eq!(status.version.as_deref(), Some(gh.version()));
    assert_eq!(std::fs::read(&executable).unwrap(), b"existing gh");

    host.uninstall_integration("github").await.unwrap();
    assert_eq!(
        host.integration_software_status("github")
            .await
            .unwrap()
            .state,
        SetupState::NotInstalled
    );
    assert!(!executable.exists());
    assert_eq!(std::fs::read(settings).unwrap(), saved_settings);
}

#[tokio::test]
async fn bundle_status_does_not_wait_for_account_readiness() {
    struct SlowAuthInstaller;

    impl Installer for SlowAuthInstaller {
        fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
            Box::pin(async { SoftwareState::Installed })
        }

        fn ready(&self) -> BoxFuture<'_, bool> {
            panic!("bundle_status must not check account readiness")
        }

        fn version(&self) -> BoxFuture<'_, Option<String>> {
            Box::pin(async { Some("1.0.0".to_string()) })
        }
    }

    let status = bundle_status(bundle("vercel").unwrap(), &SlowAuthInstaller).await;
    assert_eq!(status.state, SetupState::Installed);
    assert_eq!(status.version.as_deref(), Some("1.0.0"));
}
