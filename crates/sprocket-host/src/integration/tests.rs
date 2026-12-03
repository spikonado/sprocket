use super::*;

#[test]
fn manual_lifecycle_resolves_only_user_managed_installers() {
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
        "blender",
        "convex",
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
    for id in ["github", "atlassian", "unknown"] {
        assert!(host.software_installer(id).is_err(), "{id}");
    }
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

#[test]
fn external_cloud_cli_status_reflects_the_tool_environment() {
    let directory = tempfile::tempdir().unwrap();
    let environment = vec![("PATH".into(), directory.path().as_os_str().to_owned())];
    let aws = bundle("aws").unwrap();
    assert_eq!(
        external_cli_status(aws, &environment).state,
        SetupState::NotInstalled
    );

    let binary = directory
        .path()
        .join(if cfg!(windows) { "aws.exe" } else { "aws" });
    std::fs::write(&binary, "test").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    assert_eq!(
        external_cli_status(aws, &environment).state,
        SetupState::Installed
    );
}
