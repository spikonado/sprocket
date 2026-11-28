use std::sync::LazyLock;

use futures::future::{BoxFuture, join_all};
use serde::{Deserialize, Serialize};

use crate::Host;
use crate::integration_preferences::IntegrationPreference;
use crate::kicad_connector::{ConnectorState, ConnectorStatus};
use crate::tool_install::SoftwareState;

pub trait Installer: Send + Sync {
    fn software_state(&self) -> BoxFuture<'_, SoftwareState>;
    fn install_or_update(&self) -> BoxFuture<'_, anyhow::Result<()>>;
    fn uninstall(&self) -> BoxFuture<'_, anyhow::Result<()>>;
    fn ready(&self) -> BoxFuture<'_, bool>;
    fn version(&self) -> BoxFuture<'_, Option<String>>;
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    pub id: String,
    pub name: String,
    pub description: String,
    pub components: Vec<Component>,
    pub installer: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Component {
    Cli { command: String, guidance: String },
    Mcp { url: String },
    Skill { name: String },
    Software { name: String },
}

pub fn bundles() -> &'static [Bundle] {
    static BUNDLES: LazyLock<Vec<Bundle>> = LazyLock::new(|| {
        sprocket_workspace::INTEGRATION_MANIFESTS
            .iter()
            .map(|json| serde_json::from_str(json).expect("reviewed integration manifest"))
            .collect()
    });
    &BUNDLES
}

pub fn bundle(id: &str) -> Option<&'static Bundle> {
    bundles().iter().find(|bundle| bundle.id == id)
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
    pub components: &'static [Component],
    pub enabled: bool,
    pub state: SetupState,
    pub error: Option<String>,
    pub update_available: bool,
    pub version: Option<String>,
}

impl Host {
    pub(crate) fn integration_installer(&self, bundle: &Bundle) -> Option<&dyn Installer> {
        match bundle.installer.as_deref()? {
            "github" => Some(self.github.as_ref()),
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

    pub async fn integration_bundle_statuses(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Vec<BundleStatus>> {
        let preferences = self.integration_preferences(user_id).await?;
        Ok(join_all(
            bundles()
                .iter()
                .filter(|bundle| bundle.installer.is_some())
                .map(|bundle| self.bundle_status(bundle, &preferences)),
        )
        .await)
    }

    pub async fn integration_bundle_status(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<BundleStatus> {
        let bundle = bundle(id)
            .filter(|bundle| self.integration_installer(bundle).is_some())
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local installer."))?;
        let preferences = self.integration_preferences(user_id).await?;
        Ok(self.bundle_status(bundle, &preferences).await)
    }

    async fn bundle_status(
        &self,
        bundle: &'static Bundle,
        preferences: &[IntegrationPreference],
    ) -> BundleStatus {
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
            components: &bundle.components,
            enabled: preferences
                .iter()
                .find(|preference| preference.id == bundle.id)
                .is_some_and(|preference| preference.enabled),
            state,
            error,
            update_available,
            version: installer.version().await,
        }
    }

    pub async fn install_integration(&self, id: &str) -> anyhow::Result<()> {
        let installer = bundle(id)
            .and_then(|bundle| self.integration_installer(bundle))
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local installer."))?;
        installer.install_or_update().await
    }

    pub async fn uninstall_integration(&self, id: &str) -> anyhow::Result<()> {
        let installer = bundle(id)
            .and_then(|bundle| self.integration_installer(bundle))
            .ok_or_else(|| anyhow::anyhow!("Integration '{id}' has no local installer."))?;
        installer.uninstall().await
    }

    pub async fn integration_update_statuses(&self) -> Vec<ConnectorStatus> {
        join_all(
            bundles()
                .iter()
                .filter(|bundle| bundle.installer.is_some())
                .map(|bundle| async move {
                    let installer = self
                        .integration_installer(bundle)
                        .expect("local integration installer");
                    let software = installer.software_state().await;
                    let update_available = matches!(software, SoftwareState::UpdateAvailable);
                    let (state, error) = match software {
                        SoftwareState::NotInstalled => (ConnectorState::NotInstalled, None),
                        SoftwareState::Installing => (ConnectorState::Installing, None),
                        SoftwareState::Retry { error } => (ConnectorState::Failed, Some(error)),
                        SoftwareState::Installed | SoftwareState::UpdateAvailable => {
                            (ConnectorState::Installed, None)
                        }
                    };
                    ConnectorStatus {
                        id: &bundle.id,
                        name: &bundle.name,
                        state,
                        error,
                        update_available,
                        kicad_version: if bundle.id == "kicad" {
                            self.kicad.kicad_version()
                        } else {
                            None
                        },
                    }
                }),
        )
        .await
    }
}
