use super::*;
use std::os::unix::fs::PermissionsExt;

#[tokio::test]
async fn reuses_a_running_dashboard_and_reports_its_exit() {
    let directory = tempfile::tempdir().unwrap();
    let manager = BrowserManager::new(directory.path().into()).unwrap();
    let mut statuses = manager.status_events();
    assert_eq!(statuses.next().await.unwrap().state, "installing");
    manager.use_test_dashboard(1234);
    assert_eq!(manager.start().state, "ready");
    assert_eq!(manager.port().unwrap(), 1234);
    assert_eq!(statuses.next().await.unwrap().state, "ready");

    let exiting = Command::new("true").kill_on_drop(true).spawn().unwrap();
    manager.supervise(Dashboard {
        child: exiting,
        port: 1235,
    });
    let status = loop {
        let status = statuses.next().await.unwrap();
        if status.state == "error" {
            break status;
        }
    };
    assert_eq!(status.error.as_deref(), Some(DASHBOARD_STOPPED));
    assert!(manager.port().is_err());
    manager.shutdown().await;
    assert_eq!(statuses.next().await.unwrap().state, "installing");
}

#[tokio::test]
async fn tracks_when_a_browser_session_opens_and_closes() {
    let directory = tempfile::tempdir().unwrap();
    let manager = BrowserManager::new(directory.path().into()).unwrap();
    let state_file = directory.path().join("sessions.json");
    std::fs::write(&state_file, r#"{"success":true,"data":{"sessions":[]}}"#).unwrap();

    let bin_dir = manager.bin_dir();
    std::fs::create_dir_all(&bin_dir).unwrap();
    let cli = bin_dir.join("agent-browser");
    std::fs::write(
        &cli,
        format!("#!/bin/sh\ncat \"{}\"\n", state_file.display()),
    )
    .unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut events =
        manager.session_events_with_interval("thread-1".into(), Duration::from_millis(10));
    assert_eq!(
        events.next().await,
        Some(BrowserSessionStatus { active: false })
    );

    std::fs::write(
        &state_file,
        r#"{"success":true,"data":{"sessions":["other","thread-1"]}}"#,
    )
    .unwrap();
    assert_eq!(
        events.next().await,
        Some(BrowserSessionStatus { active: true })
    );

    std::fs::write(
        &state_file,
        r#"{"success":true,"data":{"sessions":["other"]}}"#,
    )
    .unwrap();
    assert_eq!(
        events.next().await,
        Some(BrowserSessionStatus { active: false })
    );

    manager.shutdown().await;
    assert_eq!(events.next().await, None);
}

#[tokio::test]
async fn shares_session_polling_and_stops_when_subscribers_leave() {
    let directory = tempfile::tempdir().unwrap();
    let manager = BrowserManager::new(directory.path().into()).unwrap();
    let calls = directory.path().join("calls");
    let bin_dir = manager.bin_dir();
    std::fs::create_dir_all(&bin_dir).unwrap();
    let cli = bin_dir.join("agent-browser");
    std::fs::write(
        &cli,
        format!(
            "#!/bin/sh\necho call >> \"{}\"\necho '{{\"success\":true,\"data\":{{\"sessions\":[\"thread-1\"]}}}}'\n",
            calls.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();

    let interval = Duration::from_secs(60);
    let mut first = manager.session_events_with_interval("thread-1".into(), interval);
    let mut second = manager.session_events_with_interval("thread-2".into(), interval);
    assert_eq!(
        first.next().await,
        Some(BrowserSessionStatus { active: true })
    );
    assert_eq!(
        second.next().await,
        Some(BrowserSessionStatus { active: false })
    );
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "call\n");

    tokio::time::pause();
    drop(first);
    drop(second);
    tokio::time::timeout(interval * 2, async {
        loop {
            if matches!(*manager.session_poller.lock().unwrap(), Supervisor::Idle) {
                break;
            }
            tokio::time::sleep(interval / 2).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "call\n");
    tokio::time::resume();

    let mut restarted = manager.session_events_with_interval("thread-1".into(), interval);
    assert_eq!(
        restarted.next().await,
        Some(BrowserSessionStatus { active: true })
    );
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "call\ncall\n");
    manager.shutdown().await;
    assert_eq!(restarted.next().await, None);
}
