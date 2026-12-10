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
use crate::integration::{Installer, Software};
use crate::tool_install::{IntegrationTool, SoftwareState, ToolInstall};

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
    gh: IntegrationTool,
    sign_ins: Arc<DeviceSignIns>,
    lifecycle: tokio::sync::Mutex<()>,
}

impl GitHubIntegration {
    pub(crate) fn load(data_dir: &Path) -> anyhow::Result<Arc<Self>> {
        let gh = crate::gh_install::installer(data_dir)?;
        github::use_pinned_gh(crate::gh_install::executable(&gh));
        let path = data_dir.join(FILE_NAME);
        match read(&path) {
            Ok(settings) => github::apply_settings(settings),
            Err(error) => tracing::warn!(
                "ignoring unreadable GitHub settings at {}: {error:#}",
                path.display()
            ),
        }
        Ok(Arc::new(Self {
            path,
            write_lock: tokio::sync::Mutex::new(()),
            gh,
            sign_ins: Arc::default(),
            lifecycle: tokio::sync::Mutex::new(()),
        }))
    }

    pub(crate) fn bin_dir(&self) -> PathBuf {
        self.gh.bin_dir()
    }

    pub async fn status(&self) -> GitHubIntegrationStatus {
        GitHubIntegrationStatus {
            install: self.gh.software_state().into(),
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
        let _guard = self.lifecycle.lock().await;
        if !self.gh.software_state().is_available() {
            return SignInStatus::Failed {
                error: "The GitHub CLI isn't installed yet.".to_string(),
            };
        }
        let command = gh_command(&[
            "auth",
            "login",
            "--hostname",
            host,
            "--web",
            "--git-protocol",
            "https",
            "--skip-ssh-key",
            "--clipboard=false",
        ]);
        let github = Arc::clone(self);
        let signed_in_host = host.to_string();
        self.sign_ins
            .start(host, command, move |result| async move {
                if result.is_ok()
                    && let Err(error) = github.remember_host(&signed_in_host, true).await
                {
                    tracing::warn!("Couldn't save the GitHub host {signed_in_host}: {error:#}");
                }
            })
    }

    pub fn cancel_sign_in(&self, host: &str) -> SignInStatus {
        self.sign_ins.cancel(host)
    }

    pub async fn sign_out(&self, host: &str) -> anyhow::Result<()> {
        let mut command = gh_command(&["auth", "logout", "--hostname", host]);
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
}

fn read(path: &Path) -> anyhow::Result<GitHubSettings> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(GitHubSettings::default()),
        Err(error) => Err(error.into()),
    }
}

impl Installer for GitHubIntegration {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(async move { self.gh.software_state() })
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            self.gh.software_state().is_available()
                && github::status::status()
                    .await
                    .hosts
                    .iter()
                    .any(|host| host.enabled && host.login.is_some())
        })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.gh.installed_version() })
    }
}

impl Software for GitHubIntegration {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(async move {
            let _guard = self.lifecycle.lock().await;
            self.sign_ins.cancel_all().await;
            self.gh.install_or_update().await?;
            github::use_pinned_gh(crate::gh_install::executable(&self.gh));
            Ok(())
        })
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(async move {
            let _guard = self.lifecycle.lock().await;
            self.sign_ins.cancel_all().await;
            self.gh.uninstall().await
        })
    }
}
