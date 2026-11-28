use futures::future::BoxFuture;

use crate::integration::Installer;
use crate::tool_install::SoftwareState;
use crate::vercel_connector::{Account, VercelConnector};

impl Installer for VercelConnector {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(VercelConnector::software_state(self))
    }

    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(VercelConnector::install_or_update(self))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(VercelConnector::uninstall(self))
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move {
            matches!(
                self.software_state().await,
                SoftwareState::Installed | SoftwareState::UpdateAvailable
            ) && matches!(self.status().await.account, Account::SignedIn { .. })
        })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.installed_version() })
    }
}
