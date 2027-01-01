use super::*;

use crate::integration::Software;

#[tokio::test]
async fn uninstall_stops_all_local_mcp_processes_before_removing_software() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let installed = directory
        .path()
        .join("tools/convex/1.0.0/node_modules/convex/bin/main.js");
    std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
    std::fs::write(&installed, "installed CLI").unwrap();
    let mut processes = Vec::new();
    for _ in 0..2 {
        #[cfg(unix)]
        let mut command = tokio::process::Command::new("sh");
        #[cfg(unix)]
        command.args(["-c", "exec sleep 300"]);
        #[cfg(windows)]
        let mut command = tokio::process::Command::new("cmd.exe");
        #[cfg(windows)]
        command.args(["/C", "ping -n 300 127.0.0.1 > nul"]);
        let (process, _transport) = spawn_process(command).unwrap();
        let process = Arc::new(tokio::sync::Mutex::new(process));
        host.local_mcp_processes
            .lock("built-in:local:convex")
            .await
            .register(&process);
        processes.push(process);
    }

    host.uninstall_integration("convex").await.unwrap();

    for process in processes {
        assert!(process.lock().await.child.try_wait().unwrap().is_some());
    }
    assert!(!installed.exists());
    assert!(!host.convex_integration.ready().await);
}

#[tokio::test(start_paused = true)]
async fn stdio_connect_times_out_waiting_for_the_process_gate() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let server = host.mcp.get("built-in:local:solidcraft").unwrap();
    let _gate = host.local_mcp_processes.lock(&server.connector.id).await;
    let connect = McpClient::connect(&host, &server);
    tokio::pin!(connect);
    assert!(matches!(
        futures::poll!(&mut connect),
        std::task::Poll::Pending
    ));
    tokio::time::advance(REQUEST_TIMEOUT).await;
    let error = match connect.await {
        Ok(_) => panic!("connect succeeded while the process gate was held"),
        Err(error) => error,
    };
    let message = error.to_string();
    assert!(
        message.contains("process gate"),
        "expected a process-gate timeout, got {message}"
    );
    assert!(
        !message.contains("did not connect"),
        "handshake timeout should not start until the process gate is free: {message}"
    );
}
