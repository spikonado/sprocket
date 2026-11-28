#![cfg(unix)]

use super::*;

fn connector(data: &Path, login: &str) -> VercelConnector {
    let bin = data.join("tools/vercel/1.0.0/bin");
    std::fs::create_dir_all(&bin).unwrap();
    let executable = bin.join(VERCEL);
    std::fs::write(
        &executable,
        format!(
            "#!/bin/sh\ncase \"$1\" in\nwhoami) printf '{{\"username\":\"user\"}}';;\nlogin) {login};;\nesac\n"
        ),
    )
    .unwrap();
    set_executable(&executable).unwrap();
    VercelConnector {
        tool: Arc::new(
            PinnedTool::new_integration(
                data,
                "vercel",
                r#"{"version":"2.0.0","platforms":{}}"#,
                unpack,
            )
            .unwrap(),
        ),
        sign_ins: Arc::default(),
        lifecycle: tokio::sync::Mutex::new(()),
    }
}

async fn wait_for_login(connector: &VercelConnector) {
    tokio::time::timeout(Duration::from_secs(3), async {
        while connector.sign_in_status().is_running() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn old_cli_stays_available_but_failed_setup_login_removes_it() {
    let data = tempfile::tempdir().unwrap();
    let connector = connector(data.path(), "echo 'login refused' >&2; exit 1");
    let status = connector.status().await;
    assert_eq!(status.install, ToolInstall::Installed);
    assert_eq!(status.version, "1.0.0");
    assert!(matches!(status.account, Account::SignedIn { .. }));
    assert_eq!(
        connector.software_state().await,
        SoftwareState::UpdateAvailable
    );

    connector.start_sign_in().await;
    wait_for_login(&connector).await;
    assert_eq!(
        connector.software_state().await,
        SoftwareState::UpdateAvailable
    );
    assert!(connector.executable().is_file());

    connector.start_setup_sign_in().await;
    wait_for_login(&connector).await;
    assert!(matches!(
        connector.software_state().await,
        SoftwareState::Retry { .. }
    ));
    assert_eq!(connector.installed_version(), None);
    assert!(!data.path().join("tools/vercel/1.0.0").exists());
}

#[tokio::test]
async fn canceling_setup_login_finishes_cleanup_before_becoming_idle() {
    for uninstall in [false, true] {
        let data = tempfile::tempdir().unwrap();
        let connector = connector(data.path(), "exec sleep 60");
        connector.start_setup_sign_in().await;
        if uninstall {
            connector.uninstall().await.unwrap();
            assert_eq!(
                connector.software_state().await,
                SoftwareState::NotInstalled
            );
        } else {
            connector.cancel_sign_in();
            wait_for_login(&connector).await;
            assert!(matches!(
                connector.software_state().await,
                SoftwareState::Retry { .. }
            ));
        }
        assert_eq!(connector.sign_in_status(), SignInStatus::Idle);
        assert!(!data.path().join("tools/vercel/1.0.0").exists());
    }
}
