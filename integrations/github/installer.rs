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
use crate::integration::Installer;
use crate::tool_install::{PinnedTool, SoftwareState, ToolInstall};

const FILE_NAME: &str = "github-settings.json";
const SIGN_OUT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubConnectorStatus {
    pub install: ToolInstall,
    #[serde(flatten)]
    pub github: GitHubStatus,
}

pub struct GitHubConnector {
    path: PathBuf,
    write_lock: tokio::sync::Mutex<()>,
    lifecycle: tokio::sync::Mutex<()>,
    gh: Arc<PinnedTool>,
    sign_ins: Arc<DeviceSignIns>,
}

impl GitHubConnector {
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
            lifecycle: tokio::sync::Mutex::new(()),
            gh,
            sign_ins: Arc::default(),
        })
    }

    pub async fn status(&self) -> GitHubConnectorStatus {
        self.use_installed_gh();
        GitHubConnectorStatus {
            install: self.gh.install_state().await,
            github: github::status::status().await,
        }
    }

    pub async fn software_state(&self) -> SoftwareState {
        self.gh.software_state().await
    }

    pub async fn install_or_update(&self) -> anyhow::Result<()> {
        let _guard = self.lifecycle.lock().await;
        self.sign_ins.cancel_all().await;
        let mut result = self.gh.install_or_update().await;
        if let Err(error) = result {
            result = Err(match self.remove_settings().await {
                Ok(()) => error,
                Err(cleanup) => {
                    let error = error.context(format!("Settings cleanup failed: {cleanup:#}"));
                    self.gh.set_failure(Some(format!("{error:#}")));
                    error
                }
            });
        }
        self.use_installed_gh();
        github::forget_cached_credentials();
        result
    }

    pub async fn uninstall(&self) -> anyhow::Result<()> {
        let _guard = self.lifecycle.lock().await;
        self.sign_ins.cancel_all().await;
        let software = self.gh.uninstall().await;
        let settings = self.remove_settings().await;
        self.use_installed_gh();
        software.and(settings)
    }

    pub fn installed_version(&self) -> Option<String> {
        self.gh.installed_version()
    }

    fn use_installed_gh(&self) {
        github::use_pinned_gh(crate::gh_install::executable(&self.gh));
    }

    async fn remove_settings(&self) -> anyhow::Result<()> {
        let _guard = self.write_lock.lock().await;
        match tokio::fs::remove_file(&self.path).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        github::apply_settings(GitHubSettings::default());
        github::forget_cached_credentials();
        Ok(())
    }

    async fn setup_failed(&self, mut error: String) {
        if let Err(cleanup) = self.remove_settings().await {
            error.push_str(&format!(". Settings cleanup failed: {cleanup:#}"));
        }
        self.gh.setup_failed(error).await;
        self.use_installed_gh();
        github::forget_cached_credentials();
    }

    pub async fn update(&self, change: impl FnOnce(&mut GitHubSettings)) -> anyhow::Result<()> {
        let _guard = self.write_lock.lock().await;
        let mut settings = read(&self.path)?;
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
        self.start_login(host, false).await
    }

    pub async fn start_setup_sign_in(self: &Arc<Self>, host: &str) -> SignInStatus {
        self.start_login(host, true).await
    }

    async fn start_login(self: &Arc<Self>, host: &str, setup: bool) -> SignInStatus {
        let _guard = self.lifecycle.lock().await;
        if !self.software_state().await.is_available() {
            return SignInStatus::Failed {
                error: "The GitHub CLI isn't installed yet.".to_string(),
            };
        }
        self.use_installed_gh();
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
        let connector = Arc::clone(self);
        let signed_in_host = host.to_string();
        self.sign_ins
            .start(host, command, move |result| async move {
                let result = match result {
                    Ok(()) => connector.remember_host(&signed_in_host, true).await,
                    Err(error) => Err(anyhow::anyhow!(error)),
                };
                if let Err(error) = result {
                    if setup {
                        connector.setup_failed(format!("{error:#}")).await;
                    } else {
                        tracing::warn!("GitHub sign-in for {signed_in_host} failed: {error:#}");
                    }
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

impl Installer for GitHubConnector {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(GitHubConnector::software_state(self))
    }

    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(GitHubConnector::install_or_update(self))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(GitHubConnector::uninstall(self))
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            self.software_state().await.is_available()
                && self
                    .status()
                    .await
                    .github
                    .hosts
                    .iter()
                    .any(|host| host.enabled && host.login.is_some())
        })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.installed_version() })
    }
}
