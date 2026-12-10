use std::process::Stdio;
use std::time::Duration;

use anyhow::Context;
use sprocket_workspace::github::hide_console_window;
use tokio::process::Command;

use crate::Host;
use crate::device_sign_in::SignInStatus;

mod aws;
mod stripe;

#[derive(Debug)]
pub(crate) struct IntegrationLogin {
    pub command: Command,
    pub initial_prompt: Option<SignInStatus>,
}

impl Host {
    pub(crate) async fn integration_login_command(
        &self,
        id: &str,
    ) -> anyhow::Result<Option<IntegrationLogin>> {
        let Some(status_args) = status_args(id) else {
            return Ok(None);
        };
        let mut status = self.integration_account_command(id)?;
        configure(&mut status, id);
        if id == "google-cloud" {
            status.env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1");
        }
        status
            .args(status_args)
            .stdin(Stdio::null())
            .kill_on_drop(true);
        let output = tokio::time::timeout(Duration::from_secs(30), status.output())
            .await
            .with_context(|| format!("{id} account check timed out"))?
            .with_context(|| format!("could not check {id} account"))?;
        if is_authenticated(id, output.status.success(), &output.stdout) {
            return Ok(None);
        }
        let mut command = self.integration_account_command(id)?;
        configure(&mut command, id);
        let mut login = if id == "aws" {
            aws::login(command).await?
        } else if id == "stripe" {
            stripe::login(command).await?
        } else {
            command.args(login_args(id));
            IntegrationLogin {
                command,
                initial_prompt: None,
            }
        };
        configure(&mut login.command, id);
        Ok(Some(login))
    }

    fn integration_account_command(&self, id: &str) -> anyhow::Result<Command> {
        match id {
            "cloudflare" => self.cloudflare.command(),
            "convex" => self.convex_integration.command(),
            "aws" => self.aws.command(),
            "azure" => self.azure.command(),
            "google-cloud" => self.google_cloud.command(),
            _ => self
                .cli_integrations
                .get(id)
                .with_context(|| format!("no managed CLI for {id}"))?
                .command(),
        }
    }
}

fn status_args(id: &str) -> Option<&'static [&'static str]> {
    Some(match id {
        "cloudflare" => &["whoami", "--json"],
        "convex" => &["login", "status"],
        "aws" => &["sts", "get-caller-identity", "--output", "json"],
        "azure" => &["account", "show"],
        "google-cloud" => &[
            "auth",
            "list",
            "--filter=status:ACTIVE",
            "--format=value(account)",
        ],
        "supabase" => &["projects", "list", "--output", "json"],
        "fly" => &["auth", "whoami"],
        "railway" => &["whoami"],
        "stripe" => &["get", "/v1/account"],
        _ => return None,
    })
}

fn login_args(id: &str) -> &'static [&'static str] {
    match id {
        "cloudflare" => &["login", "--device", "--browser=false"],
        "convex" => &[
            "login",
            "--no-open",
            "--login-flow",
            "poll",
            "--device-name",
            "Sprocket",
            "--accept-opt-ins",
        ],
        "azure" => &["login", "--use-device-code"],
        // gcloud reads a pasted authorization code. Supabase requires a PTY for its code flow;
        // with piped stdin, it reads an access token until EOF instead.
        "google-cloud" => &["auth", "login", "--no-launch-browser"],
        "supabase" => &["login", "--no-browser"],
        "fly" => &["auth", "login"],
        "railway" => &["login", "--browserless"],
        _ => &[],
    }
}

fn is_authenticated(id: &str, success: bool, stdout: &[u8]) -> bool {
    if !success {
        return false;
    }
    match id {
        "cloudflare" => serde_json::from_slice::<serde_json::Value>(stdout)
            .ok()
            .and_then(|value| value.get("loggedIn").and_then(|value| value.as_bool()))
            .unwrap_or(false),
        "google-cloud" => !stdout.iter().all(u8::is_ascii_whitespace),
        _ => true,
    }
}

fn configure(command: &mut Command, id: &str) {
    hide_console_window(command);
    command.env("NO_COLOR", "1");
    match id {
        "cloudflare" => {
            command.env("WRANGLER_SEND_METRICS", "false");
        }
        "azure" => {
            command.env("AZURE_CORE_COLLECT_TELEMETRY", "0");
        }
        "aws" => {
            command
                .env("AWS_PAGER", "")
                .env("AWS_CLI_AUTO_PROMPT", "off");
        }
        "google-cloud" => {
            command.env("CLOUDSDK_CORE_DISABLE_PROMPTS", "0");
        }
        "fly" => {
            command.env("BROWSER", "sprocket-no-browser");
            for name in [
                "CI",
                "GITHUB_ACTIONS",
                "CONTINUOUS_INTEGRATION",
                "BUILD_NUMBER",
                "RUN_ID",
            ] {
                command.env_remove(name);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests;
