use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, anyhow};
use rig::catalog::{Catalog, ModelFacts};
use rig::providers::registry::ProviderId;
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::types::{
    CatalogModelCapabilities, CompletionProvider, ContextBudget, DirectApiPricing, ModelRoute,
    ProviderHandoff, RunSnapshot, UsagePricing, gateway_api_v1_url,
};

const GATEWAY_PROTOCOL_VERSION: u64 = 1;
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const FETCH_ATTEMPTS: u32 = 3;
const REFRESH_EVERY: Duration = Duration::from_secs(10 * 60);

/// Rig reads a model's limits and features by the name a request sends, so a provider that
/// names `model` differently carries its catalog entry under `id`.
pub(crate) fn facts_under_id(vendor: &str, model: &str, id: &str) -> Option<ModelFacts> {
    let found = Catalog::builtin().get(ProviderId::catalog(vendor)?, model)?;
    let mut spec = found.spec.clone();
    spec.id = id.to_string();
    Some(ModelFacts::new(spec))
}

#[derive(Debug, serde::Deserialize)]
struct GatewayModelsResponse {
    sprocket: GatewaySprocketCatalog,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct GatewaySprocketCatalog {
    protocol_version: u64,
    default_model_id: String,
    models: Vec<GatewayCatalogModel>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct GatewayCatalogModel {
    id: String,
    #[serde(default)]
    aliases: Vec<String>,
    label: String,
    #[serde(flatten)]
    route: ModelRoute,
    supports_images: bool,
    reasoning_efforts: Vec<String>,
    default_reasoning_effort: String,
    service_tiers: Vec<String>,
    #[serde(default = "crate::types::standard_tiers")]
    byok_service_tiers: Vec<String>,
    context_window_tokens: u64,
    #[serde(rename = "autoCompactTokenLimit")]
    auto_handoff_token_limit: u64,
    #[serde(default)]
    cache_write_ttl: Option<String>,
    #[serde(default)]
    direct_api_pricing: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalog {
    pub default_model_id: String,
    pub models: Vec<CatalogModel>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub id: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub label: String,
    #[serde(flatten)]
    pub route: ModelRoute,
    pub reasoning_efforts: Vec<String>,
    pub default_reasoning_effort: String,
    pub service_tiers: Vec<String>,
    #[serde(default = "crate::types::standard_tiers")]
    pub byok_service_tiers: Vec<String>,
}

impl CatalogModel {
    pub fn supports_tier(&self, provider: CompletionProvider, tier: &str) -> bool {
        provider.supports_service_tier(
            &self.id,
            &self.route,
            tier,
            &self.service_tiers,
            &self.byok_service_tiers,
        )
    }
}

impl ModelCatalog {
    pub fn find_model(&self, model_id: &str) -> Option<&CatalogModel> {
        self.models
            .iter()
            .find(|model| model.id == model_id)
            .or_else(|| {
                self.models
                    .iter()
                    .find(|model| model.aliases.iter().any(|alias| alias == model_id))
            })
    }

    pub fn canonical_model_id<'a>(&'a self, model_id: &'a str) -> &'a str {
        self.find_model(model_id)
            .map_or(model_id, |model| model.id.as_str())
    }
}

impl GatewaySprocketCatalog {
    fn find_model(&self, model_id: &str) -> Option<&GatewayCatalogModel> {
        self.models
            .iter()
            .find(|model| model.id == model_id)
            .or_else(|| {
                self.models
                    .iter()
                    .find(|model| model.aliases.iter().any(|alias| alias == model_id))
            })
    }

    fn canonical_model_id<'a>(&'a self, model_id: &'a str) -> &'a str {
        self.find_model(model_id)
            .map_or(model_id, |model| model.id.as_str())
    }
}

pub(crate) struct SubagentModelChoice {
    pub(crate) id: String,
    pub(crate) reasoning_efforts: Vec<String>,
    pub(crate) service_tiers: Vec<String>,
}

fn subagent_model_choices(
    catalog: &GatewaySprocketCatalog,
    enabled_providers: &[CompletionProvider],
    restrict_to_model: Option<&str>,
) -> Vec<SubagentModelChoice> {
    let restricted_id = restrict_to_model.map(|id| catalog.canonical_model_id(id));
    catalog
        .models
        .iter()
        .filter(|model| {
            enabled_providers
                .iter()
                .any(|provider| provider.serves(&model.route))
                && restricted_id.is_none_or(|parent_id| model.id == parent_id)
        })
        .map(|model| SubagentModelChoice {
            id: model.id.clone(),
            reasoning_efforts: model.reasoning_efforts.clone(),
            service_tiers: model
                .service_tiers
                .iter()
                .chain(&model.byok_service_tiers)
                .filter(|tier| {
                    enabled_providers.iter().any(|provider| {
                        provider.supports_service_tier(
                            &model.id,
                            &model.route,
                            tier,
                            &model.service_tiers,
                            &model.byok_service_tiers,
                        )
                    })
                })
                .fold(Vec::new(), |mut tiers, tier| {
                    if !tiers.contains(tier) {
                        tiers.push(tier.clone());
                    }
                    tiers
                }),
        })
        .collect()
}

fn parse_catalog(catalog: &Value) -> anyhow::Result<GatewaySprocketCatalog> {
    let payload =
        GatewayModelsResponse::deserialize(catalog).context("AI gateway catalog was not valid")?;
    if payload.sprocket.protocol_version != GATEWAY_PROTOCOL_VERSION {
        anyhow::bail!(
            "unsupported AI gateway protocol version {}",
            payload.sprocket.protocol_version
        );
    }
    Ok(payload.sprocket)
}

/// Each attempt opens its own connection, so a stalled one isn't reused.
async fn request_catalog(gateway_url: &str) -> anyhow::Result<Value> {
    let catalog = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .build()?
        .get(format!("{}/models", gateway_api_v1_url(gateway_url)))
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    parse_catalog(&catalog)?;
    Ok(catalog)
}

async fn download_catalog(gateway_url: &str) -> anyhow::Result<Arc<Value>> {
    let mut attempt = 1;
    loop {
        match request_catalog(gateway_url).await {
            Ok(catalog) => return Ok(Arc::new(catalog)),
            Err(error) if attempt < FETCH_ATTEMPTS => {
                tracing::warn!("AI gateway catalog fetch failed; retrying: {error:#}");
                attempt += 1;
            }
            // Runs report only the outermost message, so it carries the cause.
            Err(error) => anyhow::bail!("failed to fetch AI gateway catalog: {error:#}"),
        }
    }
}

pub struct ModelGateway {
    url: String,
    saved: Mutex<Option<Arc<Value>>>,
}

impl ModelGateway {
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            saved: Mutex::default(),
        }
    }

    pub(crate) fn url(&self) -> &str {
        &self.url
    }

    /// The lock is released during a download, so callers don't queue behind each other's
    /// failing attempts.
    async fn saved_catalog(&self) -> anyhow::Result<Arc<Value>> {
        if let Some(catalog) = self.saved.lock().await.clone() {
            return Ok(catalog);
        }
        match self.refresh_catalog().await {
            // Another caller may have saved one while this download was failing.
            Err(error) => self.saved.lock().await.clone().ok_or(error),
            downloaded => downloaded,
        }
    }

    async fn refresh_catalog(&self) -> anyhow::Result<Arc<Value>> {
        let catalog = download_catalog(&self.url).await?;
        *self.saved.lock().await = Some(Arc::clone(&catalog));
        Ok(catalog)
    }

    pub async fn keep_catalog_fresh(&self) {
        let mut result = self.saved_catalog().await;
        loop {
            if let Err(error) = result {
                tracing::warn!("{error:#}");
            }
            // Also renews the models.dev lookup here rather than during a run.
            crate::models_dev::resolve([]).await;
            tokio::time::sleep(REFRESH_EVERY).await;
            result = self.refresh_catalog().await;
        }
    }

    async fn current_catalog(&self) -> anyhow::Result<GatewaySprocketCatalog> {
        let mut catalog = parse_catalog(&*self.saved_catalog().await?)?;
        crate::models_dev::resolve(catalog.models.iter_mut().map(|model| &mut model.route)).await;
        Ok(catalog)
    }

    pub async fn model_catalog(&self) -> anyhow::Result<ModelCatalog> {
        let catalog = self.current_catalog().await?;
        Ok(ModelCatalog {
            default_model_id: catalog.default_model_id,
            models: catalog
                .models
                .into_iter()
                .map(|model| CatalogModel {
                    id: model.id,
                    aliases: model.aliases,
                    label: model.label,
                    route: model.route,
                    reasoning_efforts: model.reasoning_efforts,
                    default_reasoning_effort: model.default_reasoning_effort,
                    service_tiers: model.service_tiers,
                    byok_service_tiers: model.byok_service_tiers,
                })
                .collect(),
        })
    }

    /// The gateway's catalog JSON with `servedBy` added to each model, keeping the fields this
    /// crate doesn't read.
    pub async fn served_catalog(&self) -> anyhow::Result<Value> {
        let mut catalog = Value::clone(&*self.saved_catalog().await?);
        let models = catalog
            .pointer_mut("/sprocket/models")
            .and_then(Value::as_array_mut)
            .context("AI gateway catalog has no models")?;
        let mut routes = models
            .iter()
            .map(ModelRoute::deserialize)
            .collect::<Result<Vec<_>, _>>()
            .context("AI gateway catalog has an invalid model route")?;
        crate::models_dev::resolve(&mut routes).await;
        for (model, route) in models.iter_mut().zip(&routes) {
            let served_by: Vec<_> = CompletionProvider::ALL
                .into_iter()
                .filter(|provider| provider.serves(route))
                .collect();
            model
                .as_object_mut()
                .context("AI gateway catalog model is not an object")?
                .insert("servedBy".to_owned(), serde_json::to_value(served_by)?);
        }
        Ok(catalog)
    }
}

fn select_catalog_model(
    catalog: &GatewaySprocketCatalog,
    model_id: &str,
) -> anyhow::Result<CatalogModelCapabilities> {
    let model = catalog
        .find_model(model_id)
        .ok_or_else(|| anyhow!("model {model_id} is not in the AI gateway catalog"))?;
    Ok(CatalogModelCapabilities {
        model_id: model.id.clone(),
        label: model.label.clone(),
        route: model.route.clone(),
        context_budget: ContextBudget {
            context_window_tokens: model.context_window_tokens,
            auto_handoff_token_limit: model.auto_handoff_token_limit,
        },
        supports_images: model.supports_images,
        service_tiers: model.service_tiers.clone(),
        byok_service_tiers: model.byok_service_tiers.clone(),
        usage_pricing: UsagePricing {
            cache_write_ttl: model.cache_write_ttl.clone(),
            // Like the web catalog, a price shape this build can't read leaves the model unpriced.
            direct_api: model
                .direct_api_pricing
                .clone()
                .and_then(|pricing| DirectApiPricing::deserialize(pricing).ok()),
        },
    })
}

pub(crate) async fn catalog_models_for_run(
    gateway: &ModelGateway,
    run: &RunSnapshot,
    handoff: Option<ProviderHandoff>,
    enabled_providers: &[CompletionProvider],
    restrict_subagents_to_parent_model: bool,
) -> anyhow::Result<(
    CatalogModelCapabilities,
    anyhow::Result<Option<(ProviderHandoff, CatalogModelCapabilities)>>,
    Vec<SubagentModelChoice>,
)> {
    let catalog = gateway.current_catalog().await?;
    let selected = select_catalog_model(&catalog, &run.selected_model)?;
    let handoff = match handoff {
        Some(handoff) => select_handoff_model(
            &catalog,
            handoff,
            run.completion_provider,
            &selected.route.vendor,
        ),
        None => Ok(None),
    };
    let restrict_to_model =
        restrict_subagents_to_parent_model.then_some(run.selected_model.as_str());
    let subagent_models = subagent_model_choices(&catalog, enabled_providers, restrict_to_model);
    Ok((selected, handoff, subagent_models))
}

fn select_handoff_model(
    catalog: &GatewaySprocketCatalog,
    mut handoff: ProviderHandoff,
    target_provider: CompletionProvider,
    target_vendor: &str,
) -> anyhow::Result<Option<(ProviderHandoff, CatalogModelCapabilities)>> {
    let replaced_by_fallback = if let Some(model) = catalog.find_model(&handoff.selected_model) {
        handoff.selected_model = model.id.clone();
        false
    } else {
        let eligible = |model: &&GatewayCatalogModel| {
            handoff.completion_provider.supports_service_tier(
                &model.id,
                &model.route,
                &handoff.service_tier,
                &model.service_tiers,
                &model.byok_service_tiers,
            )
        };
        let model = catalog
            .models
            .iter()
            .filter(eligible)
            .find(|model| model.id == catalog.default_model_id)
            .or_else(|| catalog.models.iter().find(eligible))
            .ok_or_else(|| {
                anyhow!("no models are available for the previous completion provider")
            })?;
        handoff.selected_model = model.id.clone();
        if !model.reasoning_efforts.contains(&handoff.reasoning_effort) {
            handoff.reasoning_effort = model.default_reasoning_effort.clone();
        }
        true
    };
    let capabilities = select_catalog_model(catalog, &handoff.selected_model)?;
    anyhow::ensure!(
        handoff.completion_provider.supports_service_tier(
            &handoff.selected_model,
            &capabilities.route,
            &handoff.service_tier,
            &capabilities.service_tiers,
            &capabilities.byok_service_tiers
        ),
        "previous provider cannot serve the requested service tier"
    );
    Ok((replaced_by_fallback
        || handoff.completion_provider != target_provider
        || capabilities.route.vendor != target_vendor)
        .then_some((handoff, capabilities)))
}

#[cfg(test)]
mod tests;
