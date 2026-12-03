use std::collections::BTreeMap;
use std::time::Duration;

use anyhow::Context;
use convex::Value;
use serde::Deserialize;
use sprocket_agent::{
    CompletionProvider, ModelSettings, SettingsOverrides, model_catalog, resolve_settings,
};
use sprocket_host::Host;
use sprocket_host::transcript_client::{THREAD_NOT_FOUND, UserConvexClient};

const RESOLVE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThreadSettings {
    pub repository_key: String,
    selected_model: String,
    reasoning_effort: String,
    service_tier: String,
    #[serde(default)]
    completion_provider: CompletionProvider,
}

impl ThreadSettings {
    pub(crate) fn into_model_settings(self) -> ModelSettings {
        ModelSettings {
            model: self.selected_model,
            reasoning: self.reasoning_effort,
            service_tier: self.service_tier,
            provider: self.completion_provider,
        }
    }
}

pub(crate) async fn thread_settings(
    rpc: &UserConvexClient,
    thread_id: &str,
) -> anyhow::Result<ThreadSettings> {
    let args = BTreeMap::from([("threadId".into(), Value::String(thread_id.to_owned()))]);
    tokio::time::timeout(
        RESOLVE_TIMEOUT,
        rpc.query::<Option<ThreadSettings>>("threads:getByThreadId", args),
    )
    .await
    .context("timed out reading the thread")??
    .context(THREAD_NOT_FOUND)
}

pub(crate) fn gateway_url() -> anyhow::Result<String> {
    let url = std::env::var("PUBLIC_MODEL_GATEWAY_URL")
        .ok()
        .filter(|url| !url.trim().is_empty())
        .or_else(|| {
            crate::repo_env::compile_time_env_var("PUBLIC_MODEL_GATEWAY_URL").map(str::to_owned)
        })
        .filter(|url| !url.trim().is_empty())
        .context("PUBLIC_MODEL_GATEWAY_URL must be set for model discovery")?;
    Ok(url.trim().trim_end_matches('/').to_owned())
}

pub(crate) async fn convex_client(host: &Host, user_id: &str) -> anyhow::Result<UserConvexClient> {
    host.native_auth.require_user(user_id).await?;
    host.convex_client_for(user_id).await
}

pub(crate) async fn resolve(
    rpc: &UserConvexClient,
    saved: Option<&ModelSettings>,
    overrides: &SettingsOverrides,
) -> anyhow::Result<ModelSettings> {
    let providers = rpc.query::<Vec<CompletionProvider>>(
        "uiPreferences:getMyEnabledProviders",
        BTreeMap::from([(
            "knownProviders".to_string(),
            CompletionProvider::known_providers_arg(),
        )]),
    );
    let catalog = async { model_catalog(&gateway_url()?).await };
    let (providers, catalog) = tokio::time::timeout(RESOLVE_TIMEOUT, async {
        tokio::try_join!(providers, catalog)
    })
    .await
    .context("timed out choosing run settings")??;
    resolve_settings(&catalog, &providers, saved, overrides)
}

#[cfg(test)]
mod tests;
