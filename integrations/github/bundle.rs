use futures::future::BoxFuture;

use crate::github_connector::GitHubConnector;
use crate::integration::Installer;
use crate::tool_install::SoftwareState;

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
            matches!(
                self.software_state().await,
                SoftwareState::Installed | SoftwareState::UpdateAvailable
            ) && self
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
