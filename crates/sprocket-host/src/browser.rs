use std::collections::HashSet;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use futures::StreamExt;
use futures::stream::BoxStream;
use serde::{Deserialize, Serialize};
use sprocket_workspace::WorkspaceCancellation;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};
use tokio::sync::{Mutex, watch};
use tokio::task::JoinHandle;

use crate::browser_install::{AGENT_BROWSER_USE_SYSTEM_CA, BrowserInstaller};
use crate::tool_install::prepend_path;

const DASHBOARD_STOPPED: &str = "The browser dashboard stopped. Retry setup to restart it.";
const SESSION_POLL_INTERVAL: Duration = Duration::from_secs(1);
const SESSION_LIST_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStatus {
    pub state: &'static str,
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSessionStatus {
    pub active: bool,
}

struct Dashboard {
    child: Child,
    port: u16,
}

enum DashboardState {
    Stopped,
    Installing,
    Ready { port: u16 },
    Error(String),
}

impl From<&DashboardState> for BrowserStatus {
    fn from(state: &DashboardState) -> Self {
        match state {
            DashboardState::Stopped | DashboardState::Installing => Self {
                state: "installing",
                error: None,
            },
            DashboardState::Ready { .. } => Self {
                state: "ready",
                error: None,
            },
            DashboardState::Error(error) => Self {
                state: "error",
                error: Some(error.clone()),
            },
        }
    }
}

enum Supervisor {
    Idle,
    Running(JoinHandle<()>),
    ShutDown,
}

pub struct BrowserManager {
    installer: BrowserInstaller,
    signed_in_profile: PathBuf,
    state: watch::Sender<DashboardState>,
    supervisor: std::sync::Mutex<Supervisor>,
    sessions: watch::Sender<Option<HashSet<String>>>,
    session_poller: std::sync::Mutex<Supervisor>,
    dashboard_client: reqwest::Client,
    shutdown: WorkspaceCancellation,
}

impl BrowserManager {
    pub fn new(data_dir: PathBuf) -> anyhow::Result<Arc<Self>> {
        Ok(Arc::new(Self {
            installer: BrowserInstaller::new(&data_dir)?,
            signed_in_profile: data_dir.join("browser-profile"),
            state: watch::Sender::new(DashboardState::Stopped),
            supervisor: std::sync::Mutex::new(Supervisor::Idle),
            sessions: watch::Sender::new(None),
            session_poller: std::sync::Mutex::new(Supervisor::Idle),
            dashboard_client: reqwest::Client::builder()
                .no_proxy()
                .retry(reqwest::retry::never())
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .build()?,
            shutdown: WorkspaceCancellation::new(),
        }))
    }

    pub fn dashboard_client(&self) -> &reqwest::Client {
        &self.dashboard_client
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.installer.bin_dir()
    }

    pub fn prepare_tools(self: &Arc<Self>) {
        let manager = Arc::clone(self);
        tokio::spawn(async move {
            tokio::select! {
                result = manager.installer.ensure_ready() => {
                    if let Err(error) = result {
                        tracing::warn!("agent-browser setup failed: {error:#}");
                    }
                }
                _ = manager.shutdown.cancelled() => {}
            }
        });
    }

    pub fn status_events(&self) -> BoxStream<'static, BrowserStatus> {
        let mut receiver = self.state.subscribe();
        receiver.mark_changed();
        futures::stream::unfold(receiver, |mut receiver| async move {
            receiver.changed().await.ok()?;
            let status = BrowserStatus::from(&*receiver.borrow_and_update());
            Some((status, receiver))
        })
        .boxed()
    }

    pub fn session_events(
        self: &Arc<Self>,
        session: String,
    ) -> BoxStream<'static, BrowserSessionStatus> {
        self.session_events_with_interval(session, SESSION_POLL_INTERVAL)
    }

    fn session_events_with_interval(
        self: &Arc<Self>,
        session: String,
        poll_interval: Duration,
    ) -> BoxStream<'static, BrowserSessionStatus> {
        let mut poller = self
            .session_poller
            .lock()
            .expect("browser session poller lock");
        let mut receiver = self.sessions.subscribe();
        receiver.mark_changed();
        if matches!(*poller, Supervisor::Idle) && !self.shutdown.is_cancelled() {
            let manager = Arc::clone(self);
            *poller = Supervisor::Running(tokio::spawn(async move {
                manager.poll_sessions(poll_interval).await;
            }));
        }
        let shutdown = self.shutdown.clone();
        futures::stream::unfold(
            (receiver, session, None::<bool>, shutdown),
            move |(mut receiver, session, mut previous, shutdown)| async move {
                loop {
                    tokio::select! {
                        biased;
                        _ = shutdown.cancelled() => return None,
                        changed = receiver.changed() => changed.ok()?,
                    }
                    let active = receiver
                        .borrow_and_update()
                        .as_ref()
                        .map(|sessions| sessions.contains(&session));
                    let Some(active) = active else {
                        continue;
                    };
                    if previous != Some(active) {
                        previous = Some(active);
                        return Some((
                            BrowserSessionStatus { active },
                            (receiver, session, previous, shutdown),
                        ));
                    }
                }
            },
        )
        .boxed()
    }

    async fn poll_sessions(&self, poll_interval: Duration) {
        loop {
            let sessions = tokio::select! {
                biased;
                _ = self.shutdown.cancelled() => return,
                sessions = self.list_sessions() => sessions,
            };
            self.sessions.send_if_modified(|current| {
                if current.as_ref() == Some(&sessions) {
                    return false;
                }
                *current = Some(sessions);
                true
            });
            tokio::select! {
                _ = self.shutdown.cancelled() => return,
                _ = tokio::time::sleep(poll_interval) => {}
            }
            let mut poller = self
                .session_poller
                .lock()
                .expect("browser session poller lock");
            if self.shutdown.is_cancelled() {
                return;
            }
            if self.sessions.receiver_count() == 0 {
                self.sessions.send_replace(None);
                *poller = Supervisor::Idle;
                return;
            }
        }
    }

    async fn list_sessions(&self) -> HashSet<String> {
        #[derive(Deserialize)]
        struct SessionListResponse {
            success: bool,
            data: Option<SessionListData>,
        }
        #[derive(Deserialize)]
        struct SessionListData {
            sessions: Vec<String>,
        }

        let Some(cli) = self.installer.cli_path() else {
            return HashSet::new();
        };
        let mut command = Command::new(cli);
        command
            .args(["session", "list", "--json"])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        let Ok(Ok(output)) = tokio::time::timeout(SESSION_LIST_TIMEOUT, command.output()).await
        else {
            return HashSet::new();
        };
        if !output.status.success() {
            return HashSet::new();
        }
        serde_json::from_slice::<SessionListResponse>(&output.stdout)
            .ok()
            .filter(|response| response.success)
            .and_then(|response| response.data)
            .map(|data| data.sessions.into_iter().collect())
            .unwrap_or_default()
    }

    pub fn start(self: &Arc<Self>) -> BrowserStatus {
        if self.shutdown.is_cancelled() {
            return BrowserStatus {
                state: "error",
                error: Some("Sprocket is shutting down".into()),
            };
        }
        let launch = self.state.send_if_modified(|state| {
            let idle = matches!(state, DashboardState::Stopped | DashboardState::Error(_));
            if idle {
                *state = DashboardState::Installing;
            }
            idle
        });
        if launch {
            let manager = Arc::clone(self);
            tokio::spawn(async move {
                let result = tokio::select! {
                    result = manager.launch_dashboard() => result,
                    _ = manager.shutdown.cancelled() => return,
                };
                match result {
                    Ok(dashboard) => manager.supervise(dashboard),
                    Err(error) => manager.replace_state_if(
                        |state| matches!(state, DashboardState::Installing),
                        DashboardState::Error(format!("{error:#}")),
                    ),
                }
            });
        }
        BrowserStatus::from(&*self.state.borrow())
    }

    fn replace_state_if(
        &self,
        expected: impl FnOnce(&DashboardState) -> bool,
        next: DashboardState,
    ) {
        self.state.send_if_modified(|state| {
            let replace = expected(state);
            if replace {
                *state = next;
            }
            replace
        });
    }

    fn supervise(self: &Arc<Self>, dashboard: Dashboard) {
        let Dashboard { mut child, port } = dashboard;
        let mut supervisor = self.supervisor.lock().expect("browser supervisor lock");
        if matches!(*supervisor, Supervisor::ShutDown) {
            return;
        }
        self.state.send_replace(DashboardState::Ready { port });
        let manager = Arc::clone(self);
        let task = tokio::spawn(async move {
            let exited = tokio::select! {
                _ = child.wait() => true,
                _ = manager.shutdown.cancelled() => false,
            };
            if exited {
                manager.replace_state_if(
                    |state| matches!(state, DashboardState::Ready { port: current } if *current == port),
                    DashboardState::Error(DASHBOARD_STOPPED.into()),
                );
            } else {
                let _ = child.kill().await;
            }
        });
        if let Supervisor::Running(previous) =
            std::mem::replace(&mut *supervisor, Supervisor::Running(task))
        {
            previous.abort();
        }
    }

    async fn launch_dashboard(&self) -> anyhow::Result<Dashboard> {
        let cli = self.installer.ensure_ready().await?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        drop(listener);
        let mut command = Command::new(cli);
        command
            .envs(self.environment())
            .env("AGENT_BROWSER_DASHBOARD", "1")
            .env("AGENT_BROWSER_DASHBOARD_PORT", port.to_string())
            .env_remove("AGENT_BROWSER_DASHBOARD_ALLOWED_ORIGINS")
            .env_remove("AGENT_BROWSER_DASHBOARD_ACCESS_TOKEN")
            .env_remove("AI_GATEWAY_API_KEY")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().context("start agent-browser dashboard")?;
        let mut stderr = child.stderr.take().context("dashboard stderr")?;
        let errors = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&errors);
        let drain = tokio::spawn(async move {
            let mut chunk = [0; 4096];
            while let Ok(read) = stderr.read(&mut chunk).await {
                if read == 0 {
                    break;
                }
                let mut errors = captured.lock().await;
                let retained = read.min(8192usize.saturating_sub(errors.len()));
                errors.extend_from_slice(&chunk[..retained]);
            }
        });
        for _ in 0..50 {
            if let Some(status) = child.try_wait()? {
                let _ = tokio::time::timeout(Duration::from_secs(1), drain).await;
                bail!(
                    "agent-browser dashboard exited: {status}: {}",
                    String::from_utf8_lossy(&errors.lock().await[..])
                );
            }
            if self
                .dashboard_client
                .get(format!("http://127.0.0.1:{port}/"))
                .timeout(Duration::from_secs(1))
                .send()
                .await
                .is_ok_and(|response| response.status().is_success())
            {
                return Ok(Dashboard { child, port });
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        bail!(
            "agent-browser dashboard did not become ready: {}",
            String::from_utf8_lossy(&errors.lock().await[..])
        );
    }

    pub fn port(&self) -> anyhow::Result<u16> {
        if let DashboardState::Ready { port } = *self.state.borrow() {
            return Ok(port);
        }
        bail!("Browser dashboard is not ready. Retry setup.")
    }

    pub fn environment(&self) -> Vec<(OsString, OsString)> {
        prepend_path(
            vec![
                (
                    "AGENT_BROWSER_SKILLS_DIR".into(),
                    self.installer.skills_directory().into_os_string(),
                ),
                (AGENT_BROWSER_USE_SYSTEM_CA.into(), "1".into()),
                (
                    "AGENT_BROWSER_ARGS".into(),
                    "--disable-blink-features=AutomationControlled".into(),
                ),
                (
                    "SPROCKET_BROWSER_PROFILE".into(),
                    self.signed_in_profile.clone().into_os_string(),
                ),
            ],
            [self.bin_dir()],
        )
    }

    pub async fn shutdown(&self) {
        self.shutdown.cancel();
        let poller = std::mem::replace(
            &mut *self
                .session_poller
                .lock()
                .expect("browser session poller lock"),
            Supervisor::ShutDown,
        );
        let supervisor = std::mem::replace(
            &mut *self.supervisor.lock().expect("browser supervisor lock"),
            Supervisor::ShutDown,
        );
        self.state.send_replace(DashboardState::Stopped);
        if let Supervisor::Running(task) = supervisor {
            let _ = task.await;
        }
        if let Supervisor::Running(task) = poller {
            let _ = task.await;
        }
    }

    #[cfg(all(any(test, feature = "test-support"), unix))]
    pub fn use_test_dashboard(self: &Arc<Self>, port: u16) {
        let child = Command::new("sh")
            .args(["-c", "sleep 60"])
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        self.supervise(Dashboard { child, port });
    }
}

#[cfg(all(test, unix))]
mod tests;
