use std::collections::HashMap;
use std::future::Future;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::Context;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::Command;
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
    /// A slash command to send in a chat app, which replies with a code to paste back.
    SlashCommand {
        command: String,
    },
    /// The user's part is done and the CLI is still working, such as syncing after a scan.
    Finishing,
}

impl SignInPrompt {
    fn accepts_code(&self) -> bool {
        matches!(
            self,
            Self::Link {
                accepts_code: true,
                ..
            } | Self::SlashCommand { .. }
        )
    }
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
    codes: mpsc::UnboundedSender<String>,
    task: tokio::task::JoinHandle<()>,
}

/// Runs CLI logins that print a URL and often a code, such as `gh auth login --web`, QR codes
/// to scan, or a slash command to send, so the user can finish them from any device. A login
/// can take several commands in sequence, and can take an authorization code the user pastes
/// back.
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
        steps: Vec<Vec<String>>,
        command: impl Fn(&[String]) -> anyhow::Result<Command> + Send + Sync + 'static,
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
        let (codes, submitted) = mpsc::unbounded_channel();
        let runner = Arc::clone(self);
        let watch = Watch {
            key: key.to_string(),
            id,
            prompt,
            finishing_output,
        };
        let inputs = Inputs {
            canceled,
            codes: submitted,
        };
        let task = tokio::spawn(async move {
            let result = runner.run(&watch, inputs, steps, command).await;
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
                codes,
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

    /// Passes on an authorization code the user copied from the provider.
    pub fn submit_code(&self, key: &str, code: &str) -> anyhow::Result<()> {
        let code = code.trim();
        anyhow::ensure!(
            !code.is_empty() && !code.chars().any(char::is_control),
            "Enter the sign-in code."
        );
        self.lock()
            .get(key)
            .filter(|session| {
                matches!(&session.status, SignInStatus::Waiting { prompt } if prompt.accepts_code())
            })
            .and_then(|session| session.codes.send(code.to_string()).ok())
            .context("This sign-in isn't waiting for a code.")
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
        mut inputs: Inputs,
        steps: Vec<Vec<String>>,
        command: impl Fn(&[String]) -> anyhow::Result<Command>,
    ) -> Result<(), String> {
        let mut prompt = Prompt::default();
        let all_steps = async {
            for args in steps {
                let args = self.fill_in(watch, &mut inputs, &prompt, args).await?;
                let command = command(&args)
                    .map_err(|error| format!("Couldn't start signing in: {error:#}"))?;
                self.step(watch, &mut inputs, command, &mut prompt).await?;
            }
            Ok(())
        };
        tokio::time::timeout(SIGN_IN_TIMEOUT, all_steps)
            .await
            .unwrap_or_else(|_| Err("Signing in timed out. Try again.".to_string()))
    }

    /// Replaces `{ticket}` with the slash command's argument and `{code}` with a code the user
    /// submits, waiting for one.
    async fn fill_in(
        &self,
        watch: &Watch,
        inputs: &mut Inputs,
        prompt: &Prompt,
        mut args: Vec<String>,
    ) -> Result<Vec<String>, String> {
        for arg in &mut args {
            match arg.as_str() {
                "{ticket}" => {
                    *arg = prompt
                        .ticket()
                        .ok_or_else(|| "Signing in didn't print a slash command.".to_string())?
                        .to_string();
                }
                "{code}" => {
                    *arg = tokio::select! {
                        Some(code) = inputs.codes.recv() => code,
                        _ = &mut inputs.canceled => return Err(CANCELED.to_string()),
                    };
                    self.update(
                        &watch.key,
                        watch.id,
                        SignInStatus::Waiting {
                            prompt: SignInPrompt::Finishing,
                        },
                    );
                }
                _ => {}
            }
        }
        Ok(args)
    }

    async fn step(
        &self,
        watch: &Watch,
        inputs: &mut Inputs,
        mut command: Command,
        prompt: &mut Prompt,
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
        let mut stdin = child.stdin.take();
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
                Some(code) = inputs.codes.recv(), if stdin.is_some() => {
                    if let Some(pipe) = &mut stdin {
                        // A CLI that stopped reading reports why when it exits.
                        let _ = pipe.write_all(format!("{code}\n").as_bytes()).await;
                    }
                }
                exit = child.wait() => break exit,
                _ = &mut inputs.canceled => {
                    let _ = child.kill().await;
                    return Err(CANCELED.to_string());
                }
            }
        };
        drop(stdin);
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
}

/// What the user sends a running login.
struct Inputs {
    canceled: oneshot::Receiver<()>,
    codes: mpsc::UnboundedReceiver<String>,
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
    slash_command: Option<String>,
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
        if watch.prompt == LoginPrompt::SlashCommand {
            if !is_slash_command(line) {
                return None;
            }
            self.slash_command = Some(line.to_string());
            return Some(SignInPrompt::SlashCommand {
                command: line.to_string(),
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

    fn ticket(&self) -> Option<&str> {
        self.slash_command
            .as_deref()?
            .split_once(' ')
            .map(|(_, ticket)| ticket.trim())
    }
}

/// Matches a command with an argument, such as `/slackauthticket abc123`, and not a file path.
fn is_slash_command(line: &str) -> bool {
    line.strip_prefix('/')
        .and_then(|line| line.split_once(' '))
        .is_some_and(|(name, argument)| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || character == '_')
                && !argument.trim().is_empty()
        })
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
