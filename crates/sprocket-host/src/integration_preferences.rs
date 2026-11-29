use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::Host;
use crate::integration;
use crate::native_auth::NativeAuthManager;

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

async fn apply_preferences(
    native_auth: &NativeAuthManager,
    user_id: &str,
    generation: u64,
    preferences: &[IntegrationPreference],
) {
    native_auth
        .apply_if_current_account(user_id, generation, || {
            sprocket_workspace::github::set_enabled(enabled(preferences, "github"));
        })
        .await;
}

impl Host {
    pub async fn integration_preferences(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Vec<IntegrationPreference>> {
        let generation = self.native_auth.account_generation().await;
        let client = self.convex_client_for(user_id).await?;
        let preferences: Vec<IntegrationPreference> =
            client.query(LIST_PREFERENCES, BTreeMap::new()).await?;
        apply_preferences(&self.native_auth, user_id, generation, &preferences).await;
        Ok(preferences)
    }

    pub async fn set_integration_enabled(
        &self,
        user_id: &str,
        id: &str,
        enabled: bool,
    ) -> anyhow::Result<Vec<IntegrationPreference>> {
        let generation = self.native_auth.account_generation().await;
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
        apply_preferences(&self.native_auth, user_id, generation, &preferences).await;
        Ok(preferences)
    }
}

#[cfg(test)]
mod tests;
