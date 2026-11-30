use std::sync::LazyLock;

use futures::future::{BoxFuture, join_all};
use serde::{Deserialize, Serialize};

use crate::Host;
use crate::tool_install::SoftwareState;

pub const BUILT_IN_PREFIX: &str = "built-in:";

pub trait Installer: Send + Sync {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState>;
    fn ready(&self) -> BoxFuture<'_, bool>;
    fn version(&self) -> BoxFuture<'_, Option<String>>;
}

/// An installer whose software the user installs and removes from Settings.
pub trait Software: Installer {
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>>;
    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>>;
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    /// The bare catalog ID from the manifest.
    pub id: String,
    #[serde(skip)]
    pub integration_id: String,
    pub name: String,
    pub description: String,
    pub components: Vec<Component>,
    pub installer: Option<String>,
}

impl Bundle {
    pub fn cli_commands(&self) -> impl Iterator<Item = &str> {
        self.components
            .iter()
            .filter_map(|component| match component {
                Component::Cli { command } => Some(command.as_str()),
                _ => None,
            })
    }

    pub fn mcp_server_id(&self) -> Option<String> {
        self.components
            .iter()
            .find_map(|component| match component {
                Component::Mcp { id, .. } => Some(format!("{BUILT_IN_PREFIX}{id}")),
                _ => None,
            })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Component {
    Cli { command: String },
    Mcp { id: String, url: String },
    Skill { name: String },
}

pub fn bundles() -> &'static [Bundle] {
    static BUNDLES: LazyLock<Vec<Bundle>> = LazyLock::new(|| {
        sprocket_workspace::INTEGRATION_MANIFESTS
            .iter()
            .map(|json| {
                let mut bundle: Bundle =
                    serde_json::from_str(json).expect("reviewed integration manifest");
                bundle.integration_id = format!("{BUILT_IN_PREFIX}{}", bundle.id);
                bundle
            })
            .collect()
    });
    &BUNDLES
}

/// Looks up a manifest by its bare catalog ID.
pub fn bundle(id: &str) -> Option<&'static Bundle> {
    bundles().iter().find(|bundle| bundle.id == id)
}

pub fn built_in(integration_id: &str) -> Option<&'static Bundle> {
    bundles()
        .iter()
        .find(|bundle| bundle.integration_id == integration_id)
}

pub fn built_in_with_server(server_id: &str) -> Option<&'static Bundle> {
    bundles()
        .iter()
        .find(|bundle| bundle.mcp_server_id().as_deref() == Some(server_id))
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SetupState {
    NotInstalled,
    Installing,
    NeedsAuth,
    Ready,
    Failed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleStatus {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub state: SetupState,
    pub error: Option<String>,
    pub update_available: bool,
    pub version: Option<String>,
}

impl Host {
    pub(crate) fn integration_installer(&self, bundle: &Bundle) -> Option<&dyn Installer> {
        match bundle.installer.as_deref()? {
            "github" => Some(self.github.as_ref()),
            installer => self
                .software(installer)
                .map(|software| software as &dyn Installer),
        }
    }

    fn software(&self, installer: &str) -> Option<&dyn Software> {
        match installer {
            "vercel" => Some(self.vercel.as_ref()),
            "kicad" => Some(self.kicad.as_ref()),
            _ => None,
        }
    }

    pub async fn integration_ready(&self, id: &str) -> bool {
        if let Some(installer) = bundle(id).and_then(|bundle| self.integration_installer(bundle)) {
            installer.ready().await
        } else {
            false
        }
    }

    pub async fn integration_bundle_statuses(&self) -> Vec<BundleStatus> {
        join_all(
            bundles()
                .iter()
                .filter(|bundle| bundle.installer.is_some())
                .map(|bundle| self.bundle_status(bundle)),
        )
        .await
    }

    pub async fn integration_bundle_status(&self, id: &str) -> anyhow::Result<BundleStatus> {
        let bundle = bundle(id)
            .filter(|bundle| self.integration_installer(bundle).is_some())
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local installer."))?;
        Ok(self.bundle_status(bundle).await)
    }

    /// Checks that `id` has software to install before the caller reports it as installing.
    pub async fn integration_software_status(&self, id: &str) -> anyhow::Result<BundleStatus> {
        self.software_installer(id)?;
        self.integration_bundle_status(id).await
    }

    async fn bundle_status(&self, bundle: &'static Bundle) -> BundleStatus {
        let installer = self
            .integration_installer(bundle)
            .expect("local integration installer");
        let software = installer.software_state().await;
        let update_available = matches!(software, SoftwareState::UpdateAvailable);
        let (state, error) = match software {
            SoftwareState::NotInstalled => (SetupState::NotInstalled, None),
            SoftwareState::Installing => (SetupState::Installing, None),
            SoftwareState::Retry { error } => (SetupState::Failed, Some(error)),
            SoftwareState::Installed | SoftwareState::UpdateAvailable => {
                if installer.ready().await {
                    (SetupState::Ready, None)
                } else {
                    (SetupState::NeedsAuth, None)
                }
            }
        };
        BundleStatus {
            id: &bundle.id,
            name: &bundle.name,
            description: &bundle.description,
            state,
            error,
            update_available,
            version: installer.version().await,
        }
    }

    pub async fn install_integration(&self, id: &str) -> anyhow::Result<()> {
        self.software_installer(id)?.install_or_update().await
    }

    pub async fn uninstall_integration(&self, id: &str) -> anyhow::Result<()> {
        self.software_installer(id)?.uninstall().await
    }

    fn software_installer(&self, id: &str) -> anyhow::Result<&dyn Software> {
        bundle(id)
            .and_then(|bundle| self.software(bundle.installer.as_deref()?))
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local software."))
    }
}

#[cfg(test)]
mod tests;
