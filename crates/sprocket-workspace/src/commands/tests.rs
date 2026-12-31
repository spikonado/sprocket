use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use super::{
    CapturedOutput, CommandAction, CommandCompletion, CommandObservation, CommandOutput,
    CommandSession, CommandSessionManager,
};
use crate::async_tools::PollWindow;
use crate::cancellation::WorkspaceCancellation;
use crate::command_container::CommandContainer;
use crate::command_output::OutputChannel;
use crate::default_command_shell;
use crate::test_support::temp_workspace;
use tokio::sync::{Mutex, mpsc, watch};

static CURSORS: std::sync::Mutex<BTreeMap<String, u64>> = std::sync::Mutex::new(BTreeMap::new());

fn cursor(id: &str) -> u64 {
    CURSORS.lock().unwrap().get(id).copied().unwrap_or(0)
}

fn advance(id: &str, next_offset: u64) {
    CURSORS.lock().unwrap().insert(id.to_string(), next_offset);
}

async fn wait_for_log(path: &str, expected: &[u8]) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while fs::read(path).unwrap() != expected {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
}

struct StubSession {
    session: Arc<CommandSession>,
    completion: watch::Sender<Option<CommandCompletion>>,
    output: Arc<Mutex<CapturedOutput>>,
    history: super::CommandHistory,
    history_path: std::path::PathBuf,
}

impl StubSession {
    async fn append(&self, bytes: &[u8]) {
        self.output
            .lock()
            .await
            .append(OutputChannel::Stdout, bytes)
            .await
            .unwrap();
    }

    async fn archive(&self) {
        let preview = self.output.lock().await.full_preview();
        let mut history = self.history.clone();
        history.result = super::process::completion_output(&completed_ok(), preview);
        history.save(&self.history_path).await.unwrap();
        self.completion
            .send(Some(CommandCompletion {
                saved: true,
                ..completed_ok()
            }))
            .unwrap();
    }
}

fn completed_ok() -> CommandCompletion {
    CommandCompletion {
        exit_code: Some(0),
        success: true,
        timed_out: false,
        error: None,
        saved: false,
    }
}

async fn stub_session(root: &Path) -> StubSession {
    let output = CapturedOutput::create(&root.join("logs"), 20_000)
        .await
        .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let history = super::CommandHistory {
        command: "test".into(),
        title: None,
        workdir: root.to_string_lossy().into_owned(),
        max_output_chars: 20_000,
        result: CommandOutput {
            running: true,
            ..super::process::completion_output(
                &CommandCompletion::default(),
                output.preview_metadata(),
            )
        },
    };
    let (completion, completion_rx) = watch::channel(None);
    let (control, _controls) = mpsc::unbounded_channel();
    let (stdin, _requests) = mpsc::channel(1);
    let output = Arc::new(Mutex::new(output));
    StubSession {
        history_path: super::history_path(&root.join("logs"), &id).unwrap(),
        session: Arc::new(CommandSession {
            id,
            command: "test".into(),
            title: None,
            workdir: root.to_string_lossy().into_owned(),
            started_at: 0,
            control,
            stdin,
            completion: completion_rx,
            output: output.clone(),
            max_output_chars: 20_000,
            observation: Mutex::new(CommandObservation::default()),
        }),
        completion,
        output,
        history,
    }
}

async fn write(
    sessions: &CommandSessionManager,
    id: &str,
    chars: &str,
    yield_time_ms: u64,
) -> CommandOutput {
    control(sessions, id, CommandAction::Write, chars, yield_time_ms)
        .await
        .unwrap()
}

async fn control(
    sessions: &CommandSessionManager,
    id: &str,
    action: CommandAction,
    chars: &str,
    yield_time_ms: u64,
) -> anyhow::Result<CommandOutput> {
    let controlled = sessions
        .control_command(
            WorkspaceCancellation::new(),
            id,
            action,
            chars,
            yield_time_ms,
            cursor(id),
        )
        .await?;
    advance(id, controlled.next_offset);
    Ok(controlled.result)
}

async fn poll(sessions: &CommandSessionManager, id: &str, yield_time_ms: u64) -> CommandOutput {
    try_poll(sessions, id, yield_time_ms).await.unwrap()
}

async fn try_poll(
    sessions: &CommandSessionManager,
    id: &str,
    yield_time_ms: u64,
) -> anyhow::Result<CommandOutput> {
    let polled = sessions
        .poll_command(
            WorkspaceCancellation::new(),
            id,
            &PollWindow::after_ms(yield_time_ms),
            cursor(id),
        )
        .await?;
    advance(id, polled.next_offset);
    Ok(polled.result)
}

#[tokio::test]
async fn output_preserves_observed_stream_order() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    let output = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "printf 'starting\n'; sleep 0.1; printf 'failed\n' >&2; sleep 0.1; printf 'cleaning up\n'",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap();

    assert_eq!(output.result.output, "starting\nfailed\ncleaning up\n");
    assert_eq!(
        serde_json::to_value(&output).unwrap(),
        serde_json::json!({
            "sessionId": output.session_id,
            "nextOffset": output.next_offset,
            "exitCode": 0,
            "success": true,
            "running": false,
            "timedOut": false,
            "output": "starting\nfailed\ncleaning up\n",
            "completeLogPath": output.result.complete_log_path,
        })
    );
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn output_limit_keeps_head_and_tail() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs")).with_output_limits(
        super::CommandOutputLimits {
            max_output_chars: 22,
            ..Default::default()
        },
    );
    let output = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "printf abcdefghijklmnopqrstuvwxyz",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap();

    assert_eq!(output.result.output, "ab\n<1 line omitted>\nyz");
    assert_eq!(
        fs::read(&output.result.complete_log_path).unwrap(),
        b"abcdefghijklmnopqrstuvwxyz"
    );
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn large_output_survives_preview_limits_and_session_cleanup() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs")).with_output_limits(
        super::CommandOutputLimits {
            max_output_chars: 26,
            ..Default::default()
        },
    );
    let output = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "printf head; head -c 2100000 /dev/zero | tr '\\0' x; printf tail",
            ".",
            &default_command_shell(),
            Some(20_000),
            20_000,
        )
        .await
        .unwrap();

    assert!(output.result.success, "{output:?}");
    assert_eq!(output.result.output, "head\n<1 line omitted>\ntail");
    sessions.stop_all().await;
    drop(sessions);
    let bytes = fs::read(output.result.complete_log_path).unwrap();
    assert_eq!(bytes.len(), 2_100_008);
    assert!(bytes.starts_with(b"head"));
    assert!(bytes[4..2_100_004].iter().all(|byte| *byte == b'x'));
    assert!(bytes.ends_with(b"tail"));
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn preview_truncation_does_not_discard_prior_increments() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs")).with_output_limits(
        super::CommandOutputLimits {
            max_output_chars: 4,
            ..Default::default()
        },
    );
    let started = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "read start; printf abcdefghij; read value; printf klmnopqrst",
            ".",
            &default_command_shell(),
            Some(5_000),
            0,
        )
        .await
        .unwrap();
    let id = started.session_id.unwrap();
    write(&sessions, &id, "start\n", 0).await;
    wait_for_log(&started.result.complete_log_path, b"abcdefghij").await;
    let first = poll(&sessions, &id, 0).await;
    assert!(first.running);
    assert_eq!(first.output, "\n<1 line omitted>\n");
    let finished = write(&sessions, &id, "go\n", 5_000).await;
    assert_eq!(finished.output, "\n<1 line omitted>\n");
    assert_eq!(finished.complete_log_path, first.complete_log_path);
    assert_eq!(
        fs::read(&finished.complete_log_path).unwrap(),
        b"abcdefghijklmnopqrst"
    );
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn unavailable_log_directory_prevents_command_side_effects() {
    let root = temp_workspace();
    let log_directory = root.join("not-a-directory");
    fs::write(&log_directory, "file").unwrap();
    let sessions = CommandSessionManager::new(root.clone(), log_directory);
    let error = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "touch ran",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("log directory"));
    assert!(!root.join("ran").exists());
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn low_disk_space_prevents_command_side_effects() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs")).with_output_limits(
        super::CommandOutputLimits {
            min_free_disk_bytes: u64::MAX,
            ..Default::default()
        },
    );
    let error = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "touch ran",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("free-space reserve"));
    assert!(!root.join("ran").exists());
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn log_quota_terminates_capture_instead_of_reporting_success() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs")).with_output_limits(
        super::CommandOutputLimits {
            max_log_bytes: 4,
            ..Default::default()
        },
    );
    let output = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "printf output; read value",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap();
    assert!(!output.result.success);
    assert!(!output.result.running);
    assert!(!output.result.timed_out);
    let error = output.result.error.unwrap();
    assert!(error.contains("command was stopped") && error.contains("log quota"));
    assert!(
        fs::read(output.result.complete_log_path)
            .unwrap()
            .is_empty()
    );
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn reads_from_the_same_cursor_return_the_same_output() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    let started = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "read value; printf '%s' \"$value\"",
            ".",
            &default_command_shell(),
            Some(5_000),
            0,
        )
        .await
        .unwrap();
    let id = started.session_id.unwrap();
    let window = PollWindow::after_ms(5_000);
    let (finished, concurrent) = tokio::join!(
        sessions.control_command(
            WorkspaceCancellation::new(),
            &id,
            CommandAction::Write,
            "done\n",
            5_000,
            0,
        ),
        sessions.poll_command(WorkspaceCancellation::new(), &id, &window, 0),
    );
    let finished = finished.unwrap();
    let concurrent = concurrent.unwrap();
    assert_eq!(finished.result.output, "done");
    assert_eq!(concurrent.result.output, "done");
    assert_eq!(finished.next_offset, concurrent.next_offset);
    advance(&id, finished.next_offset);
    let repeated = poll(&sessions, &id, 10_000).await;

    assert!(!repeated.running);
    assert!(repeated.output.is_empty());
    assert_eq!(repeated.exit_code, finished.result.exit_code);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn exec_command_reports_the_shell_and_workdir_when_spawn_fails() {
    let root = temp_workspace();
    let shell = root.join("missing-shell");
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    let error = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "echo hello",
            ".",
            shell.to_str().unwrap(),
            Some(5_000),
            5_000,
        )
        .await
        .expect_err("a missing shell must not fall back to another executable");

    assert!(error.to_string().contains(shell.to_str().unwrap()));
    assert!(error.to_string().contains(root.to_str().unwrap()));
    assert_eq!(
        error.downcast_ref::<std::io::Error>().unwrap().kind(),
        std::io::ErrorKind::NotFound
    );
    let next = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "echo started",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap();
    let records = fs::read_dir(root.join("logs/sessions"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect::<Vec<_>>();
    assert_eq!(
        records,
        vec![std::ffi::OsString::from(format!(
            "{}.json",
            next.session_id.unwrap()
        ))]
    );
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn failed_process_launch_removes_unstarted_logs_and_history() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().to_path_buf();
    let logs = root.join("logs");
    let sessions = CommandSessionManager::new(root, logs.clone()).with_lifetime_guard_factory(
        || -> anyhow::Result<()> { anyhow::bail!("host unavailable") },
    );
    let error = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            "echo ready",
            ".",
            &default_command_shell(),
            Some(5_000),
            5_000,
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("host unavailable"));
    let entries = fs::read_dir(&logs)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect::<Vec<_>>();
    assert_eq!(entries, vec![std::ffi::OsString::from("sessions")]);
    assert_eq!(fs::read_dir(logs.join("sessions")).unwrap().count(), 0);
}

#[tokio::test]
async fn cleanup_releases_only_unobserved_saved_sessions() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    let running = stub_session(&root).await;
    let running_id = running.session.id.clone();
    sessions
        .sessions
        .lock()
        .await
        .insert(running_id.clone(), running.session.clone());
    let observed = stub_session(&root).await;
    let observed_id = observed.session.id.clone();
    observed.archive().await;
    sessions
        .sessions
        .lock()
        .await
        .insert(observed_id.clone(), observed.session.clone());
    let completed = stub_session(&root).await;
    let completed_id = completed.session.id.clone();
    completed.append(b"unreturned").await;
    completed.archive().await;
    sessions
        .sessions
        .lock()
        .await
        .insert(completed_id.clone(), completed.session);
    let unsaved = stub_session(&root).await;
    let unsaved_id = unsaved.session.id.clone();
    unsaved.history.save(&unsaved.history_path).await.unwrap();
    unsaved
        .completion
        .send(Some(CommandCompletion {
            success: false,
            error: Some("failed to save command result: disk full".into()),
            ..completed_ok()
        }))
        .unwrap();
    sessions
        .sessions
        .lock()
        .await
        .insert(unsaved_id.clone(), unsaved.session);
    sessions.prune_completed().await;
    let retained = sessions.sessions.lock().await;
    assert_eq!(retained.len(), 3);
    assert!(retained.contains_key(&running_id));
    assert!(retained.contains_key(&observed_id));
    assert!(retained.contains_key(&unsaved_id));
    drop(retained);
    assert_eq!(poll(&sessions, &completed_id, 0).await.output, "unreturned");
    assert_eq!(
        poll(&sessions, &unsaved_id, 0).await.error.as_deref(),
        Some("failed to save command result: disk full")
    );
    drop(observed);
    sessions.prune_completed().await;
    assert!(!sessions.sessions.lock().await.contains_key(&observed_id));
    sessions.stop_all().await;
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn interrupted_session_output_is_returned_once() {
    let root = temp_workspace();
    let stub = stub_session(&root).await;
    stub.append(b"before restart\n").await;
    stub.history.save(&stub.history_path).await.unwrap();

    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    let first = poll(&sessions, &stub.session.id, 270_000).await;
    assert_eq!(first.output, "before restart\n");
    assert!(!first.running);
    assert!(first.error.unwrap().contains("interrupted"));
    assert_eq!(poll(&sessions, &stub.session.id, 270_000).await.output, "");
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn stop_all_keeps_unreturned_output_for_later_polls() {
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    let completed = stub_session(&root).await;
    let id = completed.session.id.clone();
    sessions
        .sessions
        .lock()
        .await
        .insert(id.clone(), completed.session.clone());
    completed.append(b"returned").await;
    assert_eq!(poll(&sessions, &id, 0).await.output, "returned");
    completed.append(b" unreturned").await;
    completed.archive().await;
    sessions.stop_all().await;
    drop(sessions);

    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"));
    assert_eq!(poll(&sessions, &id, 270_000).await.output, " unreturned");
    assert_eq!(poll(&sessions, &id, 270_000).await.output, "");
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn container_kill_stops_processes_that_left_the_process_group() {
    let container = match CommandContainer::create() {
        Ok(Some(container)) => container,
        Ok(None) => return,
        Err(error) => {
            eprintln!("skipping, this machine can't contain commands: {error:#}");
            return;
        }
    };
    let root = temp_workspace();
    let sessions = CommandSessionManager::new(root.clone(), root.join("logs"))
        .with_container(Some(container.clone()));
    #[cfg(unix)]
    let (shell, command) = (
        default_command_shell(),
        "setsid sleep 30 >/dev/null 2>&1 </dev/null & echo $! > pid.txt",
    );
    // Windows defaults to Git Bash when it's installed, as on CI.
    #[cfg(windows)]
    let (shell, command) = (
        "powershell.exe".to_string(),
        "Set-Content -Path pid.txt -Value (Start-Process -FilePath ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden -PassThru).Id",
    );
    let finished = sessions
        .exec_command(
            WorkspaceCancellation::new(),
            command,
            ".",
            &shell,
            None,
            // A cold PowerShell on Windows CI can take over 10 seconds to start.
            30_000,
        )
        .await
        .unwrap()
        .result;
    assert!(finished.success, "{finished:?}");

    let pid: u32 = fs::read_to_string(root.join("pid.txt"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(
        process_is_alive(pid),
        "the escaped job lives on after its shell exits"
    );

    container.kill().await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while process_is_alive(pid) {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("container kill must stop the escaped job");
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
fn process_is_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid as i32, 0) == 0 }
}

#[cfg(windows)]
fn process_is_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    // SAFETY: the handle is checked for null and closed after the zero-timeout wait.
    unsafe {
        let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if process.is_null() {
            return false;
        }
        let alive = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
        CloseHandle(process);
        alive
    }
}
