#![cfg(unix)]

use super::*;
use crate::device_sign_in::SignInPrompt;

fn host(data_dir: &Path) -> Host {
    Host::load(crate::HostConfig {
        data_dir: data_dir.into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap()
}

/// Installs a fake CLI at its pinned version, so setup skips the download.
fn seed_cli(data_dir: &Path, id: &str, binary: &str, script: &str) -> PathBuf {
    #[derive(serde::Deserialize)]
    struct Release {
        version: String,
    }
    let releases = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../integrations/{id}/releases.json")),
    )
    .unwrap();
    let release: Release = serde_json::from_str(&releases).unwrap();
    let tool_dir = data_dir.join("tools").join(binary);
    let bin = tool_dir.join(release.version).join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join(binary), format!("#!/bin/sh\n{script}\n")).unwrap();
    crate::tool_install::set_executable(&bin.join(binary)).unwrap();
    tool_dir
}

fn seed_railway(data_dir: &Path, script: &str) -> PathBuf {
    seed_cli(data_dir, "railway", "railway", script)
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
async fn request_after_the_cli_signs_out_uninstalls_it() {
    let directory = tempfile::tempdir().unwrap();
    let session = directory.path().join("session");
    std::fs::write(&session, []).unwrap();
    seed_railway(
        directory.path(),
        &format!("case \"$1\" in\nwhoami) test -e {session:?};;\n*) exit 1;;\nesac"),
    );
    let host = host(directory.path());
    host.start_integration_setup("railway").await.unwrap();
    assert_eq!(settled(&host, "railway").await, SetupState::Installed);

    host.uninstall_if_signed_out("railway").await.unwrap();
    assert_eq!(settled(&host, "railway").await, SetupState::Installed);

    // The passed check stays cached, as it would after a token expires.
    std::fs::remove_file(&session).unwrap();
    host.uninstall_if_signed_out("railway").await.unwrap();
    assert_eq!(settled(&host, "railway").await, SetupState::NotInstalled);
}

#[tokio::test]
async fn local_session_still_signs_in_and_cancel_signs_out() {
    let directory = tempfile::tempdir().unwrap();
    let scanned = directory.path().join("scanned");
    let logged_out = directory.path().join("logged-out");
    seed_cli(
        directory.path(),
        "whatsapp",
        "wacli",
        &format!(
            "case \"$*\" in\n*'auth status') echo '{{\"data\":{{\"authenticated\":true}}}}';;\n'auth logout') touch {logged_out:?};;\nauth*) echo https://wa.me/settings/linked_devices#ref; while [ ! -e {scanned:?} ]; do sleep 0.02; done; echo Connected. >&2; exec sleep 30;;\nesac"
        ),
    );
    let host = host(directory.path());

    host.start_integration_setup("whatsapp").await.unwrap();

    let qr = SignInPrompt::Qr {
        qr: "https://wa.me/settings/linked_devices#ref".into(),
    };
    wait_for_prompt(&host, "whatsapp", &qr).await;
    std::fs::write(&scanned, []).unwrap();
    wait_for_prompt(&host, "whatsapp", &SignInPrompt::Finishing).await;
    host.cancel_integration_sign_in("whatsapp");
    assert_eq!(settled(&host, "whatsapp").await, SetupState::NotInstalled);
    assert!(logged_out.exists());
}

#[tokio::test]
async fn sign_in_that_exits_signed_out_fails_and_uninstalls() {
    let directory = tempfile::tempdir().unwrap();
    seed_cli(
        directory.path(),
        "whatsapp",
        "wacli",
        "case \"$*\" in\n*'auth status') echo '{\"data\":{\"authenticated\":false}}';;\n*) echo Authenticated.;;\nesac",
    );
    let host = host(directory.path());

    host.start_integration_setup("whatsapp").await.unwrap();

    assert_eq!(
        settled(&host, "whatsapp").await,
        SetupState::Failed {
            error: "Signing in to WhatsApp didn't finish. Try again.".to_string()
        }
    );
    assert!(!host.integration_setups.marker("whatsapp").exists());
}

#[tokio::test]
async fn slash_command_sign_in_passes_the_ticket_and_pasted_code() {
    let directory = tempfile::tempdir().unwrap();
    let signed_in = directory.path().join("signed-in");
    seed_cli(
        directory.path(),
        "slack",
        "slack",
        &format!(
            "case \"$*\" in\n'auth list') if [ -e {signed_in:?} ]; then echo 'Acme (Team ID: T123)'; fi;;\n'login --no-prompt') echo; echo '/slackauthticket TICKET1'; echo;;\n'login --ticket TICKET1 --challenge abc-123') touch {signed_in:?};;\n*) exit 1;;\nesac"
        ),
    );
    let host = host(directory.path());

    host.start_integration_setup("slack").await.unwrap();

    let slash_command = SignInPrompt::SlashCommand {
        command: "/slackauthticket TICKET1".into(),
    };
    wait_for_prompt(&host, "slack", &slash_command).await;
    host.submit_integration_code("slack", "abc-123").unwrap();
    assert_eq!(settled(&host, "slack").await, SetupState::Installed);
}

async fn wait_for_prompt(host: &Host, id: &str, expected: &SignInPrompt) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while !matches!(
            host.integration_bundle_status(id).await.unwrap().state,
            SetupState::SigningIn { prompt: Some(ref prompt) } if prompt == expected
        ) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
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
