use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::Host;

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
        .is_none_or(|preference| preference.enabled)
}

impl Host {
    pub async fn integration_preferences(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Vec<IntegrationPreference>> {
        self.convex_client_for(user_id)
            .await?
            .query(LIST_PREFERENCES, BTreeMap::new())
            .await
    }

    pub async fn set_integration_enabled(
        &self,
        user_id: &str,
        id: &str,
        enabled: bool,
    ) -> anyhow::Result<()> {
        let _: serde_json::Value = self
            .convex_client_for(user_id)
            .await?
            .mutate(
                "integrations:setEnabled",
                BTreeMap::from([
                    ("id".into(), id.to_owned().into()),
                    ("enabled".into(), enabled.into()),
                ]),
            )
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
