use std::process::Stdio;
use std::time::Duration;

use anyhow::Context;
use tokio::process::Command;

use super::IntegrationLogin;

pub(super) async fn login(mut command: Command) -> anyhow::Result<IntegrationLogin> {
    let mut region = Command::new(command.as_std().get_program());
    super::configure(&mut region, "aws");
    region
        .args(["configure", "get", "region"])
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(30), region.output())
        .await
        .context("AWS region check timed out")?
        .context("could not read AWS region")?;
    let configured_region = String::from_utf8(output.stdout).context("invalid AWS region")?;
    let region = ["AWS_REGION", "AWS_DEFAULT_REGION"]
        .into_iter()
        .find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty()))
        .unwrap_or_else(|| {
            if output.status.success() && !configured_region.trim().is_empty() {
                configured_region.trim().to_string()
            } else {
                "us-east-1".to_string()
            }
        });
    // An explicit sign-in region avoids the CLI's terminal-only region setup prompt.
    command.args(["login", "--remote", "--region", &region]);
    Ok(IntegrationLogin {
        command,
        initial_prompt: None,
    })
}

#[cfg(test)]
mod tests;
