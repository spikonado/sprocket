use std::collections::HashMap;
use std::future::Future;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};

/// Device codes from GitHub and Vercel expire well before this.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// The CLI's error can still be in the pipes when its exit is noticed.
const FINAL_OUTPUT_WAIT: Duration = Duration::from_millis(500);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SignInStatus {
    Idle,
    Starting,
    Waiting { url: String, code: Option<String> },
    Failed { error: String },
}

impl SignInStatus {
    pub(crate) fn is_running(&self) -> bool {
        matches!(self, Self::Starting | Self::Waiting { .. })
    }
}

struct Session {
    id: u64,
    status: SignInStatus,
    cancel: Option<oneshot::Sender<()>>,
    task: tokio::task::JoinHandle<()>,
    input: Option<SessionInput>,
}

pub(crate) struct LoginInput {
    pub prompt: &'static str,
    pub marker: &'static str,
}

enum InputState {
    AwaitingPrompt(LoginInput),
    Requested(&'static str),
    Submitted,
}

struct SessionInput {
    sender: mpsc::UnboundedSender<String>,
    state: InputState,
}

/// Runs CLI logins that print a device URL and code, such as `gh auth login --web` and
/// `vercel login`, so the user can finish them from any device.
#[derive(Default)]
pub struct DeviceSignIns {
    sessions: Mutex<HashMap<String, Session>>,
    next_id: AtomicU64,
}

impl DeviceSignIns {
    pub fn status(&self, key: &str) -> SignInStatus {
        self.lock()
            .get(key)
            .map_or(SignInStatus::Idle, |session| session.status.clone())
    }

    pub fn start<F: Future<Output = ()> + Send + 'static>(
        self: &Arc<Self>,
        key: &str,
        command: Command,
        finished: impl FnOnce(Result<(), String>) -> F + Send + 'static,
    ) -> SignInStatus {
        self.start_login(key, command, None, None, finished)
    }

    pub(crate) fn start_login<F: Future<Output = ()> + Send + 'static>(
        self: &Arc<Self>,
        key: &str,
        mut command: Command,
        input: Option<LoginInput>,
        initial_prompt: Option<SignInStatus>,
        finished: impl FnOnce(Result<(), String>) -> F + Send + 'static,
    ) -> SignInStatus {
        let mut sessions = self.lock();
        if let Some(session) = sessions.get(key)
            && session.status.is_running()
        {
            return session.status.clone();
        }
        let spawned = command
            .env("NO_COLOR", "1")
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn();
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (cancel, canceled) = oneshot::channel();
        let (input_sender, input_receiver) = mpsc::unbounded_channel();
        let runner = Arc::clone(self);
        let key_owned = key.to_string();
        let task = tokio::spawn(async move {
            match spawned {
                Ok(child) => {
                    runner
                        .watch(key_owned, id, child, canceled, input_receiver, finished)
                        .await
                }
                Err(error) => {
                    let error = format!("Couldn't start signing in: {error}");
                    finished(Err(error.clone())).await;
                    runner.update(&key_owned, id, SignInStatus::Failed { error });
                }
            }
        });
        let status = initial_prompt.unwrap_or(SignInStatus::Starting);
        sessions.insert(
            key.to_string(),
            Session {
                id,
                status: status.clone(),
                cancel: Some(cancel),
                task,
                input: input.map(|input| SessionInput {
                    sender: input_sender,
                    state: if matches!(status, SignInStatus::Waiting { .. }) {
                        InputState::Requested(input.prompt)
                    } else {
                        InputState::AwaitingPrompt(input)
                    },
                }),
            },
        );
        status
    }

    pub(crate) fn input_prompt(&self, key: &str) -> Option<String> {
        let sessions = self.lock();
        let input = sessions.get(key)?.input.as_ref()?;
        match input.state {
            InputState::Requested(prompt) => Some(prompt.to_string()),
            _ => None,
        }
    }

    pub(crate) fn submit_input(&self, key: &str, value: &str) -> anyhow::Result<()> {
        anyhow::ensure!(
            !value.is_empty() && value.len() <= 16_384 && !value.chars().any(char::is_control),
            "Enter a valid sign-in code."
        );
        let mut sessions = self.lock();
        let input = sessions
            .get_mut(key)
            .and_then(|session| session.input.as_mut())
            .ok_or_else(|| anyhow::anyhow!("Sign-in is not waiting for a code."))?;
        anyhow::ensure!(
            matches!(input.state, InputState::Requested(_)),
            "Sign-in is not waiting for a code."
        );
        input
            .sender
            .send(format!("{value}\n"))
            .map_err(|_| anyhow::anyhow!("Sign-in has stopped."))?;
        input.state = InputState::Submitted;
        Ok(())
    }

    pub fn cancel(&self, key: &str) -> SignInStatus {
        let mut sessions = self.lock();
        if let Some(session) = sessions.get_mut(key)
            && session.status.is_running()
        {
            if let Some(cancel) = session.cancel.take() {
                let _ = cancel.send(());
            }
            return session.status.clone();
        }
        sessions.remove(key);
        SignInStatus::Idle
    }

    pub(crate) async fn cancel_all(&self) {
        let sessions: Vec<_> = self.lock().drain().map(|(_, session)| session).collect();
        for mut session in sessions {
            if let Some(cancel) = session.cancel.take() {
                let _ = cancel.send(());
            }
            if let Err(error) = session.task.await {
                tracing::warn!("Sign-in runner stopped: {error}");
            }
        }
    }

    pub(crate) async fn cancel_and_wait(&self, key: &str) {
        let session = self.lock().remove(key);
        if let Some(mut session) = session {
            if let Some(cancel) = session.cancel.take() {
                let _ = cancel.send(());
            }
            if let Err(error) = session.task.await {
                tracing::warn!("Sign-in runner stopped: {error}");
            }
        }
    }

    async fn watch<F: Future<Output = ()>>(
        self: Arc<Self>,
        key: String,
        id: u64,
        mut child: tokio::process::Child,
        mut canceled: oneshot::Receiver<()>,
        mut input: mpsc::UnboundedReceiver<String>,
        finished: impl FnOnce(Result<(), String>) -> F,
    ) {
        let (lines, mut output) = mpsc::unbounded_channel();
        if let Some(stdout) = child.stdout.take() {
            tokio::spawn(forward_lines(stdout, lines.clone()));
        }
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(forward_lines(stderr, lines));
        }
        // Child::wait closes its stdin handle. Code-entry flows must keep it open until submission.
        let mut stdin = child.stdin.take();
        let mut prompt = Prompt {
            provider: key.clone(),
            ..Prompt::default()
        };
        let mut last_line = None;
        let exit = tokio::time::timeout(SIGN_IN_TIMEOUT, async {
            loop {
                tokio::select! {
                    Some(line) = output.recv() => {
                        if let Some(session) = self.lock().get_mut(&key)
                            && session.id == id
                            && let Some(input) = &mut session.input
                            && let InputState::AwaitingPrompt(request) = &input.state
                            && line.to_ascii_lowercase().contains(request.marker)
                        {
                            input.state = InputState::Requested(request.prompt);
                        }
                        if prompt.read(&line) && let Some(status) = prompt.status() {
                            self.update(&key, id, status);
                        }
                        keep_last_line(&mut last_line, &line);
                    }
                    exit = child.wait() => return Some(exit),
                    Some(value) = input.recv() => {
                        if let Some(mut stdin) = stdin.take() {
                            if let Err(error) = stdin.write_all(value.as_bytes()).await {
                                keep_last_line(&mut last_line, &format!("Could not submit sign-in code: {error}"));
                                return None;
                            }
                            let _ = stdin.shutdown().await;
                        }
                    }
                    _ = &mut canceled => return None,
                }
            }
        })
        .await;
        let error = match exit {
            Ok(Some(Ok(status))) if status.success() => {
                finished(Ok(())).await;
                self.remove(&key, id);
                return;
            }
            Ok(Some(Ok(status))) => {
                while let Ok(Some(line)) =
                    tokio::time::timeout(FINAL_OUTPUT_WAIT, output.recv()).await
                {
                    keep_last_line(&mut last_line, &line);
                }
                last_line.unwrap_or_else(|| format!("Signing in exited with {status}."))
            }
            Ok(Some(Err(error))) => format!("Signing in failed: {error}"),
            Ok(None) => {
                let _ = child.kill().await;
                finished(Err("Signing in canceled.".to_string())).await;
                self.remove(&key, id);
                return;
            }
            Err(_) => "Signing in timed out. Try again.".to_string(),
        };
        let _ = child.kill().await;
        finished(Err(error.clone())).await;
        self.update(&key, id, SignInStatus::Failed { error });
    }

    fn update(&self, key: &str, id: u64, status: SignInStatus) {
        if let Some(session) = self.lock().get_mut(key)
            && session.id == id
        {
            session.status = status;
        }
    }

    fn remove(&self, key: &str, id: u64) {
        let mut sessions = self.lock();
        if sessions.get(key).is_some_and(|session| session.id == id) {
            sessions.remove(key);
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Session>> {
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn keep_last_line(last_line: &mut Option<String>, line: &str) {
    let line = line.trim();
    if !line.is_empty() {
        *last_line = Some(line.to_string());
    }
}

async fn forward_lines(mut stream: impl AsyncRead + Unpin, lines: mpsc::UnboundedSender<String>) {
    let mut chunk = [0; 4096];
    let mut pending = Vec::new();
    loop {
        tokio::select! {
            read = stream.read(&mut chunk) => {
                match read {
                    Ok(0) | Err(_) => {
                        if !pending.is_empty() { let _ = lines.send(String::from_utf8_lossy(&pending).into_owned()); }
                        return;
                    }
                    Ok(count) => pending.extend_from_slice(&chunk[..count]),
                }
                while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
                    let line: Vec<_> = pending.drain(..=end).collect();
                    if lines.send(String::from_utf8_lossy(&line).trim_end().to_string()).is_err() { return; }
                }
            }
            // Terminal prompts often have no newline. Wait for a quiet pipe before forwarding them.
            _ = tokio::time::sleep(Duration::from_millis(50)), if !pending.is_empty() => {
                if lines.send(String::from_utf8_lossy(&pending).into_owned()).is_err() { return; }
                pending.clear();
            }
        }
    }
}

#[derive(Default)]
struct Prompt {
    provider: String,
    awaiting_code: bool,
    url: Option<String>,
    code: Option<String>,
}

impl Prompt {
    /// Reads `gh`'s "one-time code: XXXX-XXXX" and URL lines, or a URL that carries
    /// the code as `user_code`, as `vercel login` prints. Returns whether anything changed.
    fn read(&mut self, line: &str) -> bool {
        let mut changed = false;
        if self.provider != "aws" && self.code.is_none() {
            let trimmed = line.trim();
            if self.awaiting_code
                && (4..=200).contains(&trimmed.len())
                && trimmed
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || character == '-')
            {
                self.code = Some(trimmed.to_string());
                changed = true;
            }
            let lower = line.to_ascii_lowercase();
            if let Some((position, _)) = lower.match_indices("code").next() {
                let rest = line[position + 4..].trim_start_matches([':', ' ']);
                let rest = rest
                    .strip_prefix("is:")
                    .or_else(|| rest.strip_prefix("is "))
                    .unwrap_or(rest)
                    .trim();
                self.awaiting_code = rest.is_empty();
                if let Some(code) = rest.split_whitespace().next()
                    && (4..=200).contains(&code.len())
                    && code
                        .chars()
                        .all(|character| character.is_ascii_alphanumeric() || character == '-')
                {
                    self.code = Some(code.to_string());
                    changed = true;
                }
            }
        }
        for word in line.split_whitespace() {
            let word = word.trim_end_matches(['.', ',', ')']);
            if self.url.is_none()
                && word.starts_with("https://")
                && is_login_url(&self.provider, word)
            {
                if self.code.is_none() {
                    self.code = url::Url::parse(word).ok().and_then(|url| {
                        url.query_pairs()
                            .find(|(name, _)| name == "user_code")
                            .map(|(_, code)| code.into_owned())
                    });
                }
                self.url = Some(word.to_string());
                changed = true;
            } else if self.code.is_none() && is_device_code(word) {
                self.code = Some(word.to_string());
                changed = true;
            }
        }
        changed
    }

    fn status(&self) -> Option<SignInStatus> {
        Some(SignInStatus::Waiting {
            url: self.url.clone()?,
            code: self.code.clone(),
        })
    }
}

fn is_login_url(provider: &str, value: &str) -> bool {
    if provider == "aws" {
        return url::Url::parse(value).is_ok_and(|url| {
            url.host_str().is_some_and(|host| {
                host == "signin.aws.amazon.com"
                    || host.ends_with(".signin.aws.amazon.com")
                    || host.ends_with(".signin.amazonaws.cn")
                    || host.ends_with(".signin.amazonaws-us-gov.com")
            })
        });
    }
    let hosts: &[&str] = match provider {
        "cloudflare" => &["dash.cloudflare.com"],
        "convex" => &["auth.convex.dev", "dashboard.convex.dev"],
        "azure" => &[
            "microsoft.com",
            "www.microsoft.com",
            "login.microsoft.com",
            "login.microsoftonline.com",
        ],
        "google-cloud" => &["accounts.google.com"],
        "supabase" => &["supabase.com"],
        "fly" => &["fly.io"],
        "railway" => &["railway.com", "railway.app"],
        "stripe" => &["dashboard.stripe.com"],
        _ => return true,
    };
    url::Url::parse(value)
        .ok()
        .and_then(|url| url.host_str().map(|host| hosts.contains(&host)))
        .unwrap_or(false)
}

fn is_device_code(word: &str) -> bool {
    let half = |part: &str| {
        part.len() == 4
            && part
                .chars()
                .all(|character| character.is_ascii_uppercase() || character.is_ascii_digit())
    };
    word.split_once('-')
        .is_some_and(|(first, second)| half(first) && half(second))
}

#[cfg(test)]
mod tests;
