use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use tokio::process::Command;

use super::{CredentialSource, GitHubError, PUBLIC_HOST, hide_console_window, read_settings};

const GH_AUTH_TIMEOUT: Duration = Duration::from_secs(10);
const TOKEN_TTL: Duration = Duration::from_secs(5 * 60);
const MISSING_TOKEN_TTL: Duration = Duration::from_secs(10);
const TOKEN_VARIABLES: [&str; 4] = [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
];

type TokenCache = HashMap<String, (Option<String>, Instant)>;

static TOKENS: LazyLock<Mutex<TokenCache>> = LazyLock::new(Default::default);

static PINNED_GH: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Runs `gh` from `executable` once it's installed, instead of the one on the `PATH`.
pub fn use_pinned_gh(executable: PathBuf) {
    *PINNED_GH
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(executable);
}

pub(super) struct ResolvedCredential {
    pub token: String,
    pub source: CredentialSource,
}

pub(super) async fn resolve(host: &str) -> Result<ResolvedCredential, GitHubError> {
    {
        let settings = read_settings();
        if settings.disabled || settings.disabled_hosts.contains(host) {
            return Err(GitHubError::Disabled(host.to_string()));
        }
    }
    resolve_login(host).await
}

pub(super) async fn resolve_login(host: &str) -> Result<ResolvedCredential, GitHubError> {
    if let Some(token) = env_token(host, |name| std::env::var(name).ok()) {
        return Ok(ResolvedCredential {
            token,
            source: CredentialSource::Environment,
        });
    }
    cached_gh_token(host)
        .await
        .map(|token| ResolvedCredential {
            token,
            source: CredentialSource::GitHubCli,
        })
        .ok_or_else(|| GitHubError::NoCredential(host.to_string()))
}

pub(super) fn forget_cached(host: &str) {
    lock_tokens().remove(host);
}

pub(super) fn clear_cache() {
    lock_tokens().clear();
}

pub(super) async fn gh_output(args: &[&str]) -> Option<String> {
    let output = tokio::time::timeout(GH_AUTH_TIMEOUT, gh_command(args).output())
        .await
        .ok()?
        .ok()?;
    String::from_utf8(output.stdout).ok()
}

fn is_github_dot_com(host: &str) -> bool {
    host == PUBLIC_HOST || host.ends_with(".ghe.com")
}

async fn cached_gh_token(host: &str) -> Option<String> {
    if let Some((token, expires)) = lock_tokens().get(host)
        && *expires > Instant::now()
    {
        return token.clone();
    }
    let token = gh_auth_token(host).await;
    let ttl = if token.is_some() {
        TOKEN_TTL
    } else {
        MISSING_TOKEN_TTL
    };
    lock_tokens().insert(host.to_string(), (token.clone(), Instant::now() + ttl));
    token
}

fn lock_tokens() -> std::sync::MutexGuard<'static, TokenCache> {
    TOKENS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn env_token(host: &str, var: impl Fn(&str) -> Option<String>) -> Option<String> {
    let read = |name: &str| {
        var(name)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    if is_github_dot_com(host) {
        return read("GH_TOKEN").or_else(|| read("GITHUB_TOKEN"));
    }
    if !read("GH_HOST").is_some_and(|configured| configured.eq_ignore_ascii_case(host)) {
        return None;
    }
    read("GH_ENTERPRISE_TOKEN").or_else(|| read("GITHUB_ENTERPRISE_TOKEN"))
}

async fn gh_auth_token(host: &str) -> Option<String> {
    let token = gh_output(&["auth", "token", "--hostname", host]).await?;
    let token = token.trim().to_string();
    (!token.is_empty()).then_some(token)
}

/// Runs the pinned `gh` without prompts or the environment's tokens; callers that read
/// stderr pipe it themselves.
pub fn gh_command(args: &[&str]) -> Command {
    let pinned = PINNED_GH
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let program = pinned
        .filter(|executable| executable.is_file())
        .unwrap_or_else(|| PathBuf::from("gh"));
    let mut command = Command::new(program);
    command
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env_remove("GH_DEBUG")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // `gh` would otherwise hand any enterprise host the environment's token.
    for name in TOKEN_VARIABLES {
        command.env_remove(name);
    }
    hide_console_window(&mut command);
    command
}

#[cfg(test)]
mod tests;
