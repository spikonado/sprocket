use super::*;

#[test]
fn startup_continues_after_the_stderr_reader_closes() {
    const CHILD_ENV: &str = "SPROCKET_TEST_STARTUP_BROKEN_STDERR";
    if std::env::var_os(CHILD_ENV).is_some() {
        let startup = StartupInfo {
            listen_url: "http://127.0.0.1:7731".into(),
            web_ui_enabled: true,
            workspace_path: None,
        };
        startup.print_startup(None);
        startup.print_startup(Some("http://localhost:5173"));
        return;
    }

    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "tests::startup_continues_after_the_stderr_reader_closes",
            "--nocapture",
        ])
        .env(CHILD_ENV, "1")
        .stderr(writer)
        .status()
        .unwrap();
    assert!(status.success(), "startup exited with {status}");
}

#[test]
fn browser_launch_url_encodes_the_workspace() {
    assert_eq!(
        browser_launch_url("http://localhost:5173/", Some("/robot & tools")),
        "http://localhost:5173/#workspace=%2Frobot+%26+tools"
    );
}

#[test]
fn browser_launch_url_contains_no_pairing_material() {
    assert_eq!(
        browser_launch_url("http://127.0.0.1:17731", None),
        "http://127.0.0.1:17731"
    );
}
