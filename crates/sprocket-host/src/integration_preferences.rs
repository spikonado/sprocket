use serde::{Deserialize, Serialize};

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

#[cfg(test)]
mod tests;
