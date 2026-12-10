use std::ffi::OsStr;
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, ensure};
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

use super::{IntegrationLogin, SignInStatus};

const INITIATE_TIMEOUT: Duration = Duration::from_secs(30);
const OUTPUT_LIMIT: usize = 64 * 1024;

#[derive(Deserialize)]
struct LoginResponse {
    browser_url: String,
    verification_code: String,
    next_step: String,
}

pub(super) async fn login(command: Command) -> anyhow::Result<IntegrationLogin> {
    initiate(command, INITIATE_TIMEOUT).await
}

async fn initiate(mut command: Command, timeout: Duration) -> anyhow::Result<IntegrationLogin> {
    let executable = command.as_std().get_program().to_os_string();
    command
        .args(["login", "--non-interactive"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = tokio::time::timeout(timeout, async {
        let mut child = command.spawn().context("could not initiate Stripe login")?;
        let stdout = child.stdout.take().context("Stripe stdout is not piped")?;
        let stderr = child.stderr.take().context("Stripe stderr is not piped")?;
        tokio::try_join!(read_limited(stdout), read_limited(stderr), async {
            child
                .wait()
                .await
                .context("could not wait for Stripe login")
        })
    })
    .await
    .context("Stripe login initiation timed out")??;
    let (stdout, stderr, status) = output;
    ensure!(
        status.success(),
        "Stripe login initiation failed ({status}): {}",
        String::from_utf8_lossy(&stderr)
    );
    parse_login(&executable, &stdout)
}

async fn read_limited(reader: impl AsyncRead + Unpin) -> anyhow::Result<Vec<u8>> {
    let mut output = Vec::new();
    reader
        .take((OUTPUT_LIMIT + 1) as u64)
        .read_to_end(&mut output)
        .await?;
    ensure!(
        output.len() <= OUTPUT_LIMIT,
        "Stripe login output is too large"
    );
    Ok(output)
}

fn parse_login(executable: &OsStr, stdout: &[u8]) -> anyhow::Result<IntegrationLogin> {
    let response: LoginResponse =
        serde_json::from_slice(stdout).context("invalid Stripe login response")?;
    validate_url(&response.browser_url)?;
    ensure!(
        !response.verification_code.chars().any(char::is_control),
        "invalid Stripe verification code"
    );
    let mut command = Command::new(executable);
    command.args(completion_args(&response.next_step)?);
    Ok(IntegrationLogin {
        command,
        initial_prompt: Some(SignInStatus::Waiting {
            url: response.browser_url,
            code: (!response.verification_code.is_empty()).then_some(response.verification_code),
        }),
    })
}

fn completion_args(next_step: &str) -> anyhow::Result<Vec<&str>> {
    match next_step {
        "stripe login --complete-device" => Ok(vec!["login", "--complete-device"]),
        "stripe login --complete-reauth" => Ok(vec!["login", "--complete-reauth"]),
        _ => {
            let url = next_step
                .strip_prefix("stripe login --complete '")
                .and_then(|value| value.strip_suffix('\''))
                .filter(|value| !value.contains('\''))
                .context("unsupported Stripe login next_step")?;
            validate_url(url)?;
            Ok(vec!["login", "--complete", url])
        }
    }
}

fn validate_url(value: &str) -> anyhow::Result<()> {
    ensure!(
        !value.chars().any(|c| c.is_whitespace() || c.is_control()),
        "invalid Stripe login URL"
    );
    let url = url::Url::parse(value).context("invalid Stripe login URL")?;
    ensure!(
        url.scheme() == "https" && url.host_str().is_some(),
        "Stripe login URL must use HTTPS"
    );
    Ok(())
}

#[cfg(test)]
mod tests;
