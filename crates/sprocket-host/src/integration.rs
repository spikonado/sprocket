use std::sync::LazyLock;

use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};

use crate::Host;
use crate::device_sign_in::SignInPrompt;
use crate::mcp_store::{McpConnector, McpServer, McpTransport};
use crate::tool_install::SoftwareState;

pub const BUILT_IN_PREFIX: &str = "built-in:";
pub const BUILT_IN_LOCAL_PREFIX: &str = "built-in:local:";

/// Software the user installs and removes from Settings.
pub trait Software: Send + Sync {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState>;
    fn ready(&self) -> BoxFuture<'_, bool>;
    fn version(&self) -> BoxFuture<'_, Option<String>>;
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
    pub login: Option<Login>,
}

/// The CLI commands that check for and create the account an integration needs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    /// Exits successfully when the CLI is already signed in.
    pub check: Vec<String>,
    /// What `check` prints when signed in, for a CLI whose check exits successfully either way.
    pub signed_in_output: Option<String>,
    /// `check` reads only local state, so it misses a sign-out made elsewhere. Install then runs
    /// `steps` even when `check` passes, which signs in again without a prompt when still valid.
    #[serde(default)]
    pub check_is_local: bool,
    /// Run in order. An argument of `{ticket}` or `{code}` is filled in as `prompt` describes.
    pub steps: Vec<Vec<String>>,
    #[serde(default)]
    pub prompt: LoginPrompt,
    /// A line `steps` print once the user's part is done while they keep working.
    pub finishing_output: Option<String>,
    /// Signs out, so removing the integration leaves no account linked to this computer.
    pub logout: Option<Vec<String>>,
}

/// What the login steps print for the user to act on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoginPrompt {
    /// A URL to approve, often with a code to enter there.
    #[default]
    Link,
    /// A URL whose page shows a code that the user pastes back into the CLI.
    PastedCode,
    /// QR codes to scan with a phone, each one replacing the one before.
    Qr,
    /// A slash command to send in a chat app, which replies with a code. Later steps get the
    /// command's argument as `{ticket}` and the code the user pastes back as `{code}`.
    SlashCommand,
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SetupState {
    NotInstalled,
    Installing,
    SigningIn { prompt: Option<SignInPrompt> },
    Installed,
    Failed { error: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleStatus {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    #[serde(flatten)]
    pub state: SetupState,
    pub update_available: bool,
    pub version: Option<String>,
}

impl Host {
    pub(crate) fn software(&self, bundle: &Bundle) -> Option<&dyn Software> {
        let installer = bundle.installer.as_deref()?;
        match installer {
            "blender" => Some(self.blender.as_ref()),
            "cloudflare" => Some(self.cloudflare.as_ref()),
            "convex" => Some(self.convex_integration.as_ref()),
            "github" => Some(self.github.as_ref()),
            "godot" => Some(self.godot.as_ref()),
            "azure" => Some(self.azure.as_ref()),
            "google-cloud" => Some(self.google_cloud.as_ref()),
            "kicad" => Some(self.kicad.as_ref()),
            "pcb-simulation" => Some(self.pcb_simulation.as_ref()),
            "posthog" => Some(self.posthog.as_ref()),
            "solidcraft" => Some(self.solidcraft.as_ref()),
            _ => self
                .cli_integrations
                .get(installer)
                .map(|cli| cli.as_ref() as &dyn Software),
        }
    }
}

#[cfg(test)]
mod tests;
