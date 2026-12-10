use super::*;

fn host(directory: &Path) -> Host {
    Host::load(crate::HostConfig {
        data_dir: directory.into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap()
}

async fn pending(host: &Host, id: &str, status: SetupStatus) -> String {
    let token = uuid::Uuid::new_v4().to_string();
    let setup = IntegrationSetup {
        id: token.clone(),
        status,
    };
    let (changes, _) = watch::channel(setup.clone());
    let mut entries = host.integration_setups.entries.lock().await;
    entries.insert(
        id.into(),
        Entry {
            setup,
            execution: Execution::Running {
                cancel: CancellationToken::new(),
                changes,
            },
        },
    );
    host.integration_setups.save(&entries).unwrap();
    token
}

#[tokio::test]
async fn interrupted_setup_is_removed_on_host_restart_without_a_browser() {
    let directory = tempfile::tempdir().unwrap();
    let first = host(directory.path());
    let tool = crate::gh_install::installer(directory.path()).unwrap();
    let executable = crate::gh_install::executable(&tool);
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, b"unfinished install").unwrap();
    pending(
        &first,
        "github",
        SetupStatus::Waiting {
            url: "https://github.com/login/device".into(),
            code: None,
            input_prompt: None,
        },
    )
    .await;
    drop(first);

    let restarted = host(directory.path());
    let recovery = restarted.recover_integration_setups();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(setup) = restarted.integration_setup("github").await
                && matches!(setup.status, SetupStatus::Failed { .. })
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    recovery.abort();
    assert!(!executable.exists());
    assert!(
        host(directory.path())
            .integration_setup("github")
            .await
            .is_none()
    );
}

#[tokio::test]
async fn only_the_current_attempt_can_commit_after_remote_authorization() {
    let directory = tempfile::tempdir().unwrap();
    let host = host(directory.path());
    let first = pending(&host, "cloudflare", SetupStatus::AwaitingRemote).await;
    let current = pending(&host, "cloudflare", SetupStatus::SigningIn).await;
    assert!(
        host.complete_integration_setup("cloudflare", &first)
            .await
            .is_err()
    );
    assert!(
        host.cancel_integration_setup("cloudflare", &first)
            .await
            .is_err()
    );
    assert!(
        host.complete_integration_setup("cloudflare", &current)
            .await
            .is_err()
    );
    host.integration_setups
        .update("cloudflare", SetupStatus::AwaitingRemote)
        .await
        .unwrap();
    let completed = host
        .complete_integration_setup("cloudflare", &current)
        .await
        .unwrap();
    assert!(matches!(completed.status, SetupStatus::Completed));
    assert!(matches!(
        host.cancel_integration_setup("cloudflare", &current)
            .await
            .unwrap()
            .status,
        SetupStatus::Completed
    ));
    assert!(!host.integration_setups.active("cloudflare").await);
    assert!(
        IntegrationSetups::load(directory.path())
            .unwrap()
            .entries
            .lock()
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn cancellation_cannot_be_overridden_by_a_late_oauth_completion() {
    let directory = tempfile::tempdir().unwrap();
    let host = host(directory.path());
    let token = pending(&host, "cloudflare", SetupStatus::AwaitingRemote).await;
    {
        let entries = host.integration_setups.entries.lock().await;
        let Execution::Running { cancel, .. } = &entries["cloudflare"].execution else {
            panic!("running setup");
        };
        cancel.cancel();
    }
    assert!(
        host.complete_integration_setup("cloudflare", &token)
            .await
            .is_err()
    );
    assert!(host.integration_setups.active("cloudflare").await);
}

#[tokio::test]
async fn failed_cli_login_rolls_back_software_without_a_frontend_polling() {
    let directory = tempfile::tempdir().unwrap();
    let host = host(directory.path());
    let entrypoint = host
        .cloudflare
        .bin_dir()
        .parent()
        .unwrap()
        .join("node_modules/wrangler/bin/wrangler.js");
    std::fs::create_dir_all(entrypoint.parent().unwrap()).unwrap();
    std::fs::write(&entrypoint, b"fake cached CLI").unwrap();
    // The cached package exists, but its managed Node executable cannot launch sign-in.
    host.start_integration_setup("cloudflare").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(setup) = host.integration_setup("cloudflare").await
                && matches!(setup.status, SetupStatus::Failed { .. })
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(!entrypoint.exists());
    assert!(!host.integration_setups.active("cloudflare").await);
}
