use futures::future::BoxFuture;

use crate::integration::Installer;
use crate::kicad_connector::KiCadConnector;
use crate::tool_install::SoftwareState;

impl Installer for KiCadConnector {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState> {
        Box::pin(KiCadConnector::software_state(self))
    }

    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(KiCadConnector::install_or_update(self))
    }

    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>> {
        Box::pin(KiCadConnector::uninstall(self))
    }

    fn ready(&self) -> BoxFuture<'_, bool> {
        Box::pin(async move { self.installed_version().is_some() })
    }

    fn version(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.kicad_version() })
    }
}
