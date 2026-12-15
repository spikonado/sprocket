use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, ensure};
use futures::future::BoxFuture;
use serde::Serialize;
use sprocket_workspace::github::status::GitHubStatus;
use sprocket_workspace::github::{self, GitHubSettings, PUBLIC_HOST, gh_command};

use crate::device_sign_in::{DeviceSignIns, SignInStatus};
use crate::integration::{LoginPrompt, Software};
use crate::tool_install::{PinnedTool, SoftwareState, ToolInstall};

const FILE_NAME: &str = "github-settings.json";
const SIGN_OUT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIntegrationStatus {
    pub install: ToolInstall,
    #[serde(flatten)]
    pub github: GitHubStatus,
}

pub struct GitHubIntegration {
    path: PathBuf,
    write_lock: tokio::sync::Mutex<()>,
    gh: Arc<PinnedTool>,
    sign_ins: Arc<DeviceSignIns>,
}

impl GitHubIntegration {
    pub(crate) fn load(data_dir: &Path, gh: Arc<PinnedTool>) -> Arc<Self> {
        let path = data_dir.join(FILE_NAME);
        match read(&path) {
            Ok(settings) => github::apply_settings(settings),
            Err(error) => tracing::warn!(
                "ignoring unreadable GitHub settings at {}: {error:#}",
                path.display()
            ),
        }
        Arc::new(Self {
            path,
            write_lock: tokio::sync::Mutex::new(()),
            gh,
            sign_ins: Arc::default(),
        })
    }

    pub async fn status(&self) -> GitHubIntegrationStatus {
        GitHubIntegrationStatus {
            install: self.gh.install_state().await,
            github: github::status::status().await,
        }
    }

    pub async fn update(&self, change: impl FnOnce(&mut GitHubSettings)) -> anyhow::Result<()> {
        let _guard = self.write_lock.lock().await;
        let mut settings = github::settings();
        change(&mut settings);
        let bytes = serde_json::to_vec_pretty(&settings)?;
        let path = self.path.clone();
        tokio::task::spawn_blocking(move || crate::profile::write_private_file(&path, &bytes))
            .await??;
        github::apply_settings(settings);
        Ok(())
    }

    pub fn sign_in_status(&self, host: &str) -> SignInStatus {
        self.sign_ins.status(host)
    }

    pub async fn start_sign_in(self: &Arc<Self>, host: &str) -> SignInStatus {
        if self.gh.install_state().await != ToolInstall::Installed {
            return SignInStatus::Failed {
                error: "The GitHub CLI isn't installed yet.".to_string(),
            };
        }
        let args = [
            "auth",
            "login",
            "--hostname",
            host,
            "--web",
            "--git-protocol",
            "https",
            "--skip-ssh-key",
            "--clipboard=false",
        ]
        .map(String::from);
        let github = Arc::clone(self);
        let signed_in_host = host.to_string();
        self.sign_ins.start(
            host,
            vec![args.into()],
            |args| Ok(gh_command(&args.iter().map(String::as_str).collect::<Vec<_>>())),
            LoginPrompt::Link,
            None,
            move |result| async move {
                if result.is_ok()
                    && let Err(error) = github.remember_host(&signed_in_host, true).await
                {
                    tracing::warn!("Couldn't save the GitHub host {signed_in_host}: {error:#}");
                }
            },
        )
    }

    pub fn cancel_sign_in(&self, host: &str) -> SignInStatus {
        self.sign_ins.cancel(host)
    }

    /// Signs out `user`, which gh needs when the host has more than one account.
    pub async fn sign_out(&self, host: &str, user: Option<&str>) -> anyhow::Result<()> {
        let mut args = vec!["auth", "logout", "--hostname", host];
        if let Some(user) = user {
            args.extend(["--user", user]);
        }
        let mut command = gh_command(&args);
        let output =
            tokio::time::timeout(SIGN_OUT_TIMEOUT, command.stderr(Stdio::piped()).output())
                .await
                .context("gh auth logout timed out")??;
        ensure!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
        self.remember_host(host, false).await
    }

    async fn remember_host(&self, host: &str, signed_in: bool) -> anyhow::Result<()> {
        github::forget_cached_credentials();
        if host == PUBLIC_HOST {
            return Ok(());
        }
        self.update(|settings| {
            if signed_in {
                settings.signed_in_hosts.insert(host.to_string());
            } else {
                settings.signed_in_hosts.remove(host);
            }
        })
        .await
    }

    async fn signed_in(&self) -> bool {
        github::status::status()
            .await
            .hosts
            .iter()
            .any(|host| host.enabled && host.login.is_some())
    }
}

fn read(path: &Path) -> anyhow::Result<GitHubSettings> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(GitHubSettings::default()),
        Err(error) => Err(error.into()),
    }
}

/// The host keeps `gh` installed for git, so this integration counts as installed once
/// `gh` is signed in to a GitHub host, and uninstalling signs it out.
impl Software for GitHubIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move {
            match self.gh.install_state().await {
                ToolInstall::Installing => SoftwareState::Installing,
                ToolInstall::Failed { error } => SoftwareState::Retry { error },
                // A gh account on a host the user turned off still counts, so its switch stays
                // reachable.
                ToolInstall::Installed
                    if github::status::cli_accounts()
                        .await
                        .is_ok_and(|accounts| !accounts.is_empty())
                        || self.signed_in().await =>
                {
                    SoftwareState::Installed
                }
                ToolInstall::Installed | ToolInstall::NotInstalled => SoftwareState::NotInstalled,
            }
        })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            self.gh.install_state().await == ToolInstall::Installed && self.signed_in().await
        })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            crate::gh_install::executable(&self.gh)
                .is_file()
                .then(|| self.gh.version().to_string())
        })
    }

    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(self.gh.ensure_installed())
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(async move {
            self.sign_ins.cancel_all().await;
            for (host, login) in github::status::cli_accounts().await? {
                self.sign_out(&host, Some(&login)).await?;
            }
            ensure!(
                !self.signed_in().await,
                "GitHub is still signed in through GH_TOKEN, GITHUB_TOKEN or an Enterprise token \
                 set where Sprocket runs. Remove it there to uninstall GitHub."
            );
            Ok(())
        })
    }
}
