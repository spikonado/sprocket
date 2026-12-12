use anyhow::Context;

use crate::catalog::ModelCatalog;
use crate::types::CompletionProvider;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelSettings {
    pub model: String,
    pub reasoning: String,
    pub service_tier: String,
    pub provider: CompletionProvider,
}

#[derive(Clone, Debug, Default)]
pub struct SettingsOverrides {
    pub model: Option<String>,
    pub reasoning: Option<String>,
    pub service_tier: Option<String>,
}

pub fn resolve_settings(
    catalog: &ModelCatalog,
    providers: &[CompletionProvider],
    saved: Option<&ModelSettings>,
    overrides: &SettingsOverrides,
) -> anyhow::Result<ModelSettings> {
    let find = |id: &str| catalog.find_model(id);
    let saved_provider = saved.map(|saved| saved.provider);
    let tier = overrides
        .service_tier
        .as_deref()
        .or_else(|| saved.map(|s| s.service_tier.as_str()))
        .unwrap_or("standard");
    let saved = saved.filter(|saved| find(&saved.model).is_some());
    let model_id = overrides
        .model
        .as_deref()
        .or(saved.map(|saved| saved.model.as_str()))
        .unwrap_or(catalog.default_model_id.as_str());
    let model = find(model_id).with_context(|| {
        let ids: Vec<&str> = catalog
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect();
        format!(
            "model {model_id} is not in the model catalog; choose one of: {}",
            ids.join(", ")
        )
    })?;
    let provider = saved_provider
        .filter(|provider| providers.contains(provider))
        .into_iter()
        .chain(providers.iter().copied())
        .find(|provider| model.supports_tier(*provider, tier))
        .with_context(|| {
            if providers
                .iter()
                .any(|provider| provider.serves(&model.route))
            {
                format!("No enabled provider offers this model at the {tier} service tier.")
            } else {
                "No enabled provider offers this model.".into()
            }
        })?;
    let reasoning = match &overrides.reasoning {
        Some(reasoning) => {
            anyhow::ensure!(
                model.reasoning_efforts.contains(reasoning),
                "reasoning level {reasoning} is unavailable for {model_id}; choose one of: {}",
                model.reasoning_efforts.join(", ")
            );
            reasoning
        }
        None => saved
            .filter(|saved| {
                find(&saved.model).is_some_and(|saved_model| saved_model.id == model.id)
            })
            .map(|saved| &saved.reasoning)
            .filter(|reasoning| model.reasoning_efforts.contains(reasoning))
            .unwrap_or(&model.default_reasoning_effort),
    };
    Ok(ModelSettings {
        model: model.id.clone(),
        reasoning: reasoning.clone(),
        service_tier: tier.to_string(),
        provider,
    })
}

#[cfg(test)]
mod tests;
