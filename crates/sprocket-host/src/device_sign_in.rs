use std::collections::HashMap;
use std::future::Future;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::Context;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

use crate::integration::LoginPrompt;

/// Device codes from every supported CLI expire well before this.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// The CLI's error can still be in the pipes when its exit is noticed.
const FINAL_OUTPUT_WAIT: Duration = Duration::from_millis(500);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SignInStatus {
    Idle,
    Starting,
    Waiting {
        #[serde(flatten)]
        prompt: SignInPrompt,
    },
    Failed {
        error: String,
    },
}

/// What the user acts on to finish signing in, or that nothing is left for them to do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SignInPrompt {
    #[serde(rename_all = "camelCase")]
    Link {
        url: String,
        code: Option<String>,
        accepts_code: bool,
    },
    Qr {
        qr: String,
    },
    /// The user's part is done and the CLI is still working, such as syncing after a scan.
    Finishing,
}

impl SignInStatus {
    pub(crate) fn is_running(&self) -> bool {
        matches!(self, Self::Starting | Self::Waiting { .. })
    }
}

type SharedStdin = Arc<tokio::sync::Mutex<Option<ChildStdin>>>;

struct Session {
    id: u64,
    status: SignInStatus,
    cancel: Option<oneshot::Sender<()>>,
    stdin: SharedStdin,
    task: tokio::task::JoinHandle<()>,
}

/// Runs CLI logins that print a URL and often a code, such as `gh auth login --web`, or QR
/// codes to scan, so the user can finish them from any device. A login can take several
/// commands in sequence, and can read an authorization code the user pastes back.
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
        steps: Vec<Command>,
        prompt: LoginPrompt,
        finishing_output: Option<&'static str>,
        finished: impl FnOnce(Result<(), String>) -> F + Send + 'static,
    ) -> SignInStatus {
        let mut sessions = self.lock();
        if let Some(session) = sessions.get(key)
            && session.status.is_running()
        {
            return session.status.clone();
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (cancel, canceled) = oneshot::channel();
        let stdin = SharedStdin::default();
        let runner = Arc::clone(self);
        let watch = Watch {
            key: key.to_string(),
            id,
            prompt,
            finishing_output,
            stdin: Arc::clone(&stdin),
        };
        let task = tokio::spawn(async move {
            let result = runner.run(&watch, steps, canceled).await;
            finished(result.clone()).await;
            match result {
                Ok(()) => runner.remove(&watch.key, id),
                Err(error) if error == CANCELED => runner.remove(&watch.key, id),
                Err(error) => runner.update(&watch.key, id, SignInStatus::Failed { error }),
            }
        });
        let status = SignInStatus::Starting;
        sessions.insert(
            key.to_string(),
            Session {
                id,
                status: status.clone(),
                cancel: Some(cancel),
                stdin,
                task,
            },
        );
        status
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

    /// Sends an authorization code the user copied from the provider's page.
    pub async fn submit_code(&self, key: &str, code: &str) -> anyhow::Result<()> {
        let code = code.trim();
        anyhow::ensure!(
            !code.is_empty() && !code.chars().any(char::is_control),
            "Enter the code from the sign-in page."
        );
        let stdin = self
            .lock()
            .get(key)
            .filter(|session| {
                matches!(
                    session.status,
                    SignInStatus::Waiting {
                        prompt: SignInPrompt::Link {
                            accepts_code: true,
                            ..
                        }
                    }
                )
            })
            .map(|session| Arc::clone(&session.stdin))
            .context("This sign-in isn't waiting for a code.")?;
        let mut stdin = stdin.lock().await;
        let pipe = stdin
            .as_mut()
            .context("This sign-in isn't waiting for a code.")?;
        pipe.write_all(format!("{code}\n").as_bytes()).await?;
        pipe.flush().await?;
        Ok(())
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

    async fn run(
        &self,
        watch: &Watch,
        steps: Vec<Command>,
        mut canceled: oneshot::Receiver<()>,
    ) -> Result<(), String> {
        let mut prompt = Prompt::default();
        let all_steps = async {
            for command in steps {
                self.step(watch, command, &mut prompt, &mut canceled)
                    .await?;
            }
            Ok(())
        };
        tokio::time::timeout(SIGN_IN_TIMEOUT, all_steps)
            .await
            .unwrap_or_else(|_| Err("Signing in timed out. Try again.".to_string()))
    }

    async fn step(
        &self,
        watch: &Watch,
        mut command: Command,
        prompt: &mut Prompt,
        canceled: &mut oneshot::Receiver<()>,
    ) -> Result<(), String> {
        let mut child = command
            .env("NO_COLOR", "1")
            .stdin(if watch.prompt == LoginPrompt::PastedCode {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Couldn't start signing in: {error}"))?;
        *watch.stdin.lock().await = child.stdin.take();
        let (lines, mut output) = mpsc::unbounded_channel();
        if let Some(stdout) = child.stdout.take() {
            tokio::spawn(forward_lines(stdout, lines.clone()));
        }
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(forward_lines(stderr, lines));
        }
        let mut last_line = None;
        let mut read = |line: String| {
            if let Some(prompt) = prompt.read(watch, &line) {
                self.update(&watch.key, watch.id, SignInStatus::Waiting { prompt });
            }
            keep_last_line(&mut last_line, &line);
        };
        let exit = loop {
            tokio::select! {
                Some(line) = output.recv() => read(line),
                exit = child.wait() => break exit,
                _ = &mut *canceled => {
                    let _ = child.kill().await;
                    return Err(CANCELED.to_string());
                }
            }
        };
        watch.stdin.lock().await.take();
        // A step can exit right after printing the URL that the next step waits on.
        while let Ok(Some(line)) = tokio::time::timeout(FINAL_OUTPUT_WAIT, output.recv()).await {
            read(line);
        }
        match exit {
            Ok(status) if status.success() => Ok(()),
            Ok(status) => {
                Err(last_line.unwrap_or_else(|| format!("Signing in exited with {status}.")))
            }
            Err(error) => Err(format!("Signing in failed: {error}")),
        }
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

pub const CANCELED: &str = "Signing in canceled.";

struct Watch {
    key: String,
    id: u64,
    prompt: LoginPrompt,
    finishing_output: Option<&'static str>,
    stdin: SharedStdin,
}

fn keep_last_line(last_line: &mut Option<String>, line: &str) {
    let line = line.trim();
    if !line.is_empty() {
        *last_line = Some(line.to_string());
    }
}

async fn forward_lines(stream: impl AsyncRead + Unpin, lines: mpsc::UnboundedSender<String>) {
    let mut reader = BufReader::new(stream).lines();
    while let Ok(Some(line)) = reader.next_line().await {
        if lines.send(line).is_err() {
            return;
        }
    }
}

#[derive(Default)]
struct Prompt {
    url: Option<String>,
    code: Option<String>,
    /// The last word read was "code", so the next word may be the code itself.
    after_code_word: bool,
    finishing: bool,
}

impl Prompt {
    /// Returns the prompt to show when `line` changes what the user should do.
    fn read(&mut self, watch: &Watch, line: &str) -> Option<SignInPrompt> {
        let line = line.trim();
        if self.finishing {
            return None;
        }
        if watch.finishing_output == Some(line) {
            self.finishing = true;
            return Some(SignInPrompt::Finishing);
        }
        if watch.prompt == LoginPrompt::Qr {
            return line.starts_with("https://").then(|| SignInPrompt::Qr {
                qr: line.to_string(),
            });
        }
        if !self.read_link(line) {
            return None;
        }
        Some(SignInPrompt::Link {
            url: self.url.clone()?,
            code: self.code.clone(),
            accepts_code: watch.prompt == LoginPrompt::PastedCode,
        })
    }

    /// Reads the first URL and a code that follows the word "code", as in gh's
    /// "one-time code: XXXX-XXXX" or Wrangler's "enter the code:" with the code on a later line.
    /// A URL's `user_code` parameter also counts. Returns whether anything changed.
    fn read_link(&mut self, line: &str) -> bool {
        let mut changed = false;
        for word in line.split_whitespace() {
            let word = word.trim_matches(|character: char| "\"'`,.;()".contains(character));
            let after_code_word = std::mem::take(&mut self.after_code_word);
            if self.url.is_none() && word.starts_with("https://") {
                if self.code.is_none() {
                    self.code = url::Url::parse(word).ok().and_then(|url| {
                        url.query_pairs()
                            .find(|(name, _)| name == "user_code")
                            .map(|(_, code)| code.into_owned())
                    });
                }
                self.url = Some(word.to_string());
                changed = true;
            } else if self.code.is_none() {
                let bare = word.trim_end_matches(':');
                if bare.eq_ignore_ascii_case("code") || after_code_word && matches!(bare, "" | "is")
                {
                    self.after_code_word = true;
                } else if after_code_word && is_code(word) {
                    self.code = Some(word.to_string());
                    changed = true;
                }
            }
        }
        changed
    }
}

/// Device codes mix uppercase letters or digits, so prose such as "code provided" doesn't match.
fn is_code(word: &str) -> bool {
    (4..=20).contains(&word.len())
        && word
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
        && word
            .chars()
            .any(|character| character.is_ascii_uppercase() || character.is_ascii_digit())
}

#[cfg(test)]
mod tests;
