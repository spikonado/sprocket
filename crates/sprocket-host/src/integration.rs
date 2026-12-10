use std::sync::LazyLock;

use futures::future::{BoxFuture, join_all};
use serde::{Deserialize, Serialize};

use crate::Host;
use crate::mcp_store::{McpConnector, McpServer, McpTransport};
use crate::tool_install::SoftwareState;

pub const BUILT_IN_PREFIX: &str = "built-in:";
pub const BUILT_IN_LOCAL_PREFIX: &str = "built-in:local:";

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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    /// The bare catalog ID from the manifest.
    pub id: String,
    #[serde(skip)]
    pub integration_id: String,
    pub name: String,
    pub description: String,
    pub keywords: Vec<String>,
    pub components: Vec<Component>,
    pub installer: Option<String>,
}

impl Bundle {
    pub fn has_local_access(&self) -> bool {
        self.installer.is_some() || self.local_commands().next().is_some()
    }

    pub fn local_commands(&self) -> impl Iterator<Item = &str> {
        self.cli_commands().chain(self.local_mcp_command())
    }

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
            .any(|component| matches!(component, Component::Mcp { .. }))
            .then(|| self.integration_id.clone())
    }

    pub fn local_mcp_command(&self) -> Option<&str> {
        self.components
            .iter()
            .find_map(|component| match component {
                Component::Mcp {
                    transport: McpComponent::Local { command, .. },
                } => Some(command.as_str()),
                _ => None,
            })
    }

    pub fn has_local_mcp(&self) -> bool {
        self.local_mcp_command().is_some()
    }

    pub fn has_remote_mcp(&self) -> bool {
        self.components.iter().any(|component| {
            matches!(
                component,
                Component::Mcp {
                    transport: McpComponent::Remote { .. }
                }
            )
        })
    }

    pub fn local_mcp_server(&self) -> Option<McpServer> {
        self.components.iter().find_map(|component| {
            let Component::Mcp {
                transport: McpComponent::Local { command, args },
            } = component
            else {
                return None;
            };
            Some(McpServer {
                connector: McpConnector {
                    id: self.integration_id.clone(),
                    name: self.name.clone(),
                    transport: McpTransport::Stdio {
                        command: command.clone(),
                        args: args.clone(),
                        env: Vec::new(),
                    },
                },
                policies: Default::default(),
            })
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Component {
    Cli {
        command: String,
    },
    Mcp {
        #[serde(flatten)]
        transport: McpComponent,
    },
    Skill {
        name: String,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum McpComponent {
    Remote {
        url: String,
    },
    Local {
        command: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

pub fn bundles() -> &'static [Bundle] {
    static BUNDLES: LazyLock<Vec<Bundle>> = LazyLock::new(|| {
        sprocket_workspace::INTEGRATION_MANIFESTS
            .iter()
            .map(|json| {
                let mut bundle: Bundle =
                    serde_json::from_str(json).expect("reviewed integration manifest");
                let prefix = if bundle.has_local_mcp() {
                    BUILT_IN_LOCAL_PREFIX
                } else {
                    BUILT_IN_PREFIX
                };
                bundle.integration_id = format!("{prefix}{}", bundle.id);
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SetupState {
    NotInstalled,
    Installing,
    Installed,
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
        self.software(bundle.installer.as_deref()?)
            .map(|software| software as &dyn Installer)
    }

    fn software(&self, installer: &str) -> Option<&dyn Software> {
        match installer {
            "github" => Some(self.github.as_ref()),
            "blender" => Some(self.blender.as_ref()),
            "convex" => Some(self.convex_integration.as_ref()),
            "cloudflare" => Some(self.cloudflare.as_ref()),
            "godot" => Some(self.godot.as_ref()),
            "vercel" => Some(self.vercel.as_ref()),
            "aws" => Some(self.aws.as_ref()),
            "azure" => Some(self.azure.as_ref()),
            "google-cloud" => Some(self.google_cloud.as_ref()),
            "kicad" => Some(self.kicad.as_ref()),
            "solidcraft" => Some(self.solidcraft.as_ref()),
            _ => self
                .cli_integrations
                .get(installer)
                .map(|cli| cli.as_ref() as &dyn Software),
        }
    }

    pub async fn integration_bundle_statuses(&self) -> Vec<BundleStatus> {
        join_all(bundles().iter().filter_map(|bundle| {
            let installer = self.integration_installer(bundle)?;
            Some(bundle_status(bundle, installer))
        }))
        .await
    }

    pub async fn integration_bundle_status(&self, id: &str) -> anyhow::Result<BundleStatus> {
        let (bundle, installer) = bundle(id)
            .and_then(|bundle| Some((bundle, self.integration_installer(bundle)?)))
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local installer."))?;
        Ok(bundle_status(bundle, installer).await)
    }

    /// Checks that `id` has software to install before the caller reports it as installing.
    pub async fn integration_software_status(&self, id: &str) -> anyhow::Result<BundleStatus> {
        self.software_installer(id)?;
        self.integration_bundle_status(id).await
    }

    pub async fn install_integration(&self, id: &str) -> anyhow::Result<()> {
        let _operation = self.integration_setups.operation(id).await?;
        anyhow::ensure!(
            !self.integration_setups.active(id).await,
            "Integration setup is still running."
        );
        self.install_integration_software(id).await
    }

    pub(crate) async fn install_integration_software(&self, id: &str) -> anyhow::Result<()> {
        let software = self.software_installer(id)?;
        let bundle = bundle(id).expect("software installer has a bundle");
        let _processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
        software.install_or_update().await
    }

    pub async fn uninstall_integration(&self, id: &str) -> anyhow::Result<()> {
        let _operation = self.integration_setups.operation(id).await?;
        if self.integration_setups.active(id).await
            && let Some(setup) = self.integration_setup(id).await
        {
            self.cancel_integration_setup(id, &setup.id).await?;
        }
        self.uninstall_integration_software(id).await
    }

    pub(crate) async fn uninstall_integration_software(&self, id: &str) -> anyhow::Result<()> {
        let software = self.software_installer(id)?;
        let bundle = bundle(id).expect("software installer has a bundle");
        let mut processes = self.local_mcp_processes.lock(&bundle.integration_id).await;
        processes.stop().await?;
        software.uninstall().await
    }

    fn software_installer(&self, id: &str) -> anyhow::Result<&dyn Software> {
        bundle(id)
            .and_then(|bundle| self.software(bundle.installer.as_deref()?))
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local software."))
    }
}

async fn bundle_status(bundle: &'static Bundle, installer: &dyn Installer) -> BundleStatus {
    let software = installer.software_state().await;
    let update_available = matches!(software, SoftwareState::UpdateAvailable);
    let (state, error) = match software {
        SoftwareState::NotInstalled => (SetupState::NotInstalled, None),
        SoftwareState::Installing => (SetupState::Installing, None),
        SoftwareState::Retry { error } => (SetupState::Failed, Some(error)),
        SoftwareState::Installed | SoftwareState::UpdateAvailable => (SetupState::Installed, None),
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

#[cfg(test)]
mod tests;
