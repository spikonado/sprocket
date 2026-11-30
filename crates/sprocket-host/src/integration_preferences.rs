use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::Host;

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
            .query("integrations:listMine", BTreeMap::new())
            .await
    }
}

#[cfg(test)]
mod tests;
