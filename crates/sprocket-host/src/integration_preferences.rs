use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::Host;
use crate::integration;

const LIST_PREFERENCES: &str = "integrations:listMine";

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct IntegrationPreference {
    pub id: String,
    pub enabled: bool,
}

pub(crate) fn enabled(preferences: &[IntegrationPreference], id: &str) -> bool {
    preferences
        .iter()
        .find(|preference| preference.id == id)
        .map_or_else(
            || !integration::bundle(id).is_some_and(|bundle| bundle.installer.is_some()),
            |preference| preference.enabled,
        )
}

fn apply_preferences(preferences: &[IntegrationPreference]) {
    sprocket_workspace::github::set_enabled(enabled(preferences, "github"));
}

impl Host {
    pub async fn integration_preferences(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Vec<IntegrationPreference>> {
        let client = self.convex_client_for(user_id).await?;
        let adopted: bool = client
            .query("integrations:isAdopted", BTreeMap::new())
            .await?;
        let preferences: Vec<IntegrationPreference> =
            if adopted {
                client.query(LIST_PREFERENCES, BTreeMap::new()).await?
            } else {
                let mut entries = Vec::new();
                for bundle in integration::bundles()
                    .iter()
                    .filter(|bundle| bundle.installer.is_some())
                {
                    let installed = match self.integration_installer(bundle) {
                        Some(installer) => installer.version().await.is_some(),
                        None => false,
                    };
                    entries.push(IntegrationPreference {
                        id: bundle.id.clone(),
                        enabled: installed
                            && (bundle.id != "github"
                                || !sprocket_workspace::github::settings().disabled),
                    });
                }
                entries.extend(self.mcp.run(|store| store.list()).await?.into_iter().map(
                    |server| IntegrationPreference {
                        id: server.connector.id,
                        enabled: true,
                    },
                ));
                entries.extend(crate::service_hub::remote_preferences(self, user_id).await?);
                client
                    .mutate(
                        "integrations:adopt",
                        BTreeMap::from([(
                            "entries".into(),
                            convex::Value::try_from(serde_json::to_value(entries)?)?,
                        )]),
                    )
                    .await?
            };
        apply_preferences(&preferences);
        Ok(preferences)
    }

    pub async fn set_integration_enabled(
        &self,
        user_id: &str,
        id: &str,
        enabled: bool,
    ) -> anyhow::Result<Vec<IntegrationPreference>> {
        self.integration_preferences(user_id).await?;
        let client = self.convex_client_for(user_id).await?;
        let _: serde_json::Value = client
            .mutate(
                "integrations:setEnabled",
                BTreeMap::from([
                    ("id".into(), id.to_owned().into()),
                    ("enabled".into(), enabled.into()),
                ]),
            )
            .await?;
        let preferences: Vec<IntegrationPreference> =
            client.query(LIST_PREFERENCES, BTreeMap::new()).await?;
        apply_preferences(&preferences);
        Ok(preferences)
    }
}
