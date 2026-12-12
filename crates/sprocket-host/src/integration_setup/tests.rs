#![cfg(unix)]

use super::*;

fn host(data_dir: &Path) -> Host {
    Host::load(crate::HostConfig {
        data_dir: data_dir.into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap()
}

/// Installs a fake Railway CLI at the pinned version, so setup skips the download.
fn seed_railway(data_dir: &Path, script: &str) -> PathBuf {
    #[derive(serde::Deserialize)]
    struct Release {
        version: String,
    }
    let release: Release = serde_json::from_str(include_str!(
        "../../../../integrations/railway/releases.json"
    ))
    .unwrap();
    let tool_dir = data_dir.join("tools/railway");
    let bin = tool_dir.join(release.version).join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join("railway"), format!("#!/bin/sh\n{script}\n")).unwrap();
    crate::tool_install::set_executable(&bin.join("railway")).unwrap();
    tool_dir
}

async fn settled(host: &Host, id: &str) -> SetupState {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let status = host.integration_bundle_status(id).await.unwrap();
            if !matches!(
                status.state,
                SetupState::Installing | SetupState::SigningIn { .. }
            ) {
                return status.state;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn failed_sign_in_uninstalls_and_reports_the_cli_error() {
    let directory = tempfile::tempdir().unwrap();
    let tool_dir = seed_railway(
        directory.path(),
        "case \"$1\" in\nwhoami) exit 1;;\nlogin) echo https://railway.com/activate?user_code=AB12-CD34; echo 'login refused' >&2; exit 1;;\nesac",
    );
    let host = host(directory.path());

    host.start_integration_setup("railway").await.unwrap();

    assert_eq!(
        settled(&host, "railway").await,
        SetupState::Failed {
            error: "login refused".to_string()
        }
    );
    assert!(
        !tool_dir.join("bin").exists()
            && std::fs::read_dir(&tool_dir).unwrap().all(|entry| !entry
                .unwrap()
                .path()
                .join("bin/railway")
                .exists())
    );
    assert!(!host.integration_setups.marker("railway").exists());
}

#[tokio::test]
async fn signed_in_cli_skips_sign_in_and_becomes_ready() {
    let directory = tempfile::tempdir().unwrap();
    seed_railway(
        directory.path(),
        "case \"$1\" in\nwhoami) exit 0;;\n*) exit 1;;\nesac",
    );
    let host = host(directory.path());

    host.start_integration_setup("railway").await.unwrap();

    assert_eq!(settled(&host, "railway").await, SetupState::Installed);
    assert!(host.integration_ready(bundle("railway").unwrap()).await);
}

#[tokio::test]
async fn updating_a_signed_out_cli_keeps_it_installed() {
    let directory = tempfile::tempdir().unwrap();
    seed_railway(
        directory.path(),
        "case \"$1\" in\nlogin) echo https://railway.com/activate?user_code=AB12-CD34; sleep 30;;\n*) exit 1;;\nesac",
    );
    let host = host(directory.path());

    host.start_integration_update("railway").await.unwrap();

    assert_eq!(settled(&host, "railway").await, SetupState::Installed);
    assert!(!host.integration_setups.marker("railway").exists());
}

#[tokio::test]
async fn restart_uninstalls_an_interrupted_sign_in() {
    let directory = tempfile::tempdir().unwrap();
    let tool_dir = seed_railway(directory.path(), "exit 1");
    let host = host(directory.path());
    std::fs::create_dir_all(&host.integration_setups.markers).unwrap();
    std::fs::write(host.integration_setups.marker("railway"), []).unwrap();

    host.recover_integration_setups();
    assert!(
        !host.integration_setups.claim("railway", &host.lifetime),
        "an Install during recovery could be removed by it"
    );
    assert!(
        host.request_restart().is_err(),
        "a restart during recovery would leave it unfinished"
    );

    assert_eq!(settled(&host, "railway").await, SetupState::NotInstalled);
    assert!(!host.integration_setups.marker("railway").exists());
    assert!(
        std::fs::read_dir(&tool_dir).unwrap().all(|entry| !entry
            .unwrap()
            .path()
            .join("bin/railway")
            .exists())
    );
}
