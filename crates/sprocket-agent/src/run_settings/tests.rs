use super::*;
use crate::types::CompletionProvider::{Chatgpt, Claude, Openrouter, Spikonado};

fn catalog() -> ModelCatalog {
    let mut catalog: ModelCatalog = serde_json::from_value(serde_json::json!({
        "defaultModelId": "default",
        "models": [
            {"id": "default", "aliases": ["legacy-default"], "label": "Default", "provider": "anthropic", "reasoningEfforts": ["medium", "high"], "defaultReasoningEffort": "high", "serviceTiers": ["standard", "fast"]},
            {"id": "pro", "label": "Pro", "provider": "anthropic", "reasoningEfforts": ["max"], "defaultReasoningEffort": "max", "serviceTiers": ["standard"]},
            {"id": "gpt", "label": "GPT", "provider": "openai", "reasoningEfforts": ["low", "xhigh"], "defaultReasoningEffort": "xhigh", "serviceTiers": ["standard"], "byokServiceTiers": ["standard", "fast", "ultrafast"]}
        ]
    }))
    .unwrap();
    catalog.models[0].route.provider_model_ids = [
        ("anthropic", "claude-default".to_string()),
        ("openrouter", "anthropic/default".to_string()),
    ]
    .into();
    catalog
}

fn saved(model: &str, reasoning: &str, fast: bool) -> ModelSettings {
    ModelSettings {
        model: model.into(),
        reasoning: reasoning.into(),
        service_tier: if fast { "fast" } else { "standard" }.into(),
        provider: Spikonado,
    }
}

fn resolve(
    providers: &[CompletionProvider],
    saved: Option<ModelSettings>,
    overrides: SettingsOverrides,
) -> anyhow::Result<ModelSettings> {
    resolve_settings(&catalog(), providers, saved.as_ref(), &overrides)
}

fn model(id: &str) -> SettingsOverrides {
    SettingsOverrides {
        model: Some(id.into()),
        ..Default::default()
    }
}

#[test]
fn claude_subscription_routes_without_models_dev_data() {
    let mut catalog = catalog();
    let model = &mut catalog.models[0];
    model.id = "claude-opus-5-5".into();
    model.route.provider_model_ids.clear();
    let resolved = resolve_settings(
        &catalog,
        &[Claude],
        None,
        &SettingsOverrides {
            model: Some("legacy-default".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(resolved.provider, Claude);
    assert_eq!(resolved.service_tier, "standard");
    assert_eq!(
        Claude.model_id(&resolved.model, &catalog.models[0].route),
        Some("claude-opus-5-5")
    );
}

#[test]
fn follow_ups_replace_disabled_or_incompatible_providers() {
    let disabled = resolve(
        &[Chatgpt],
        Some(saved("gpt", "xhigh", false)),
        Default::default(),
    )
    .unwrap();
    assert_eq!(disabled.provider, Chatgpt);

    let mut settings = saved("gpt", "xhigh", false);
    settings.provider = Chatgpt;
    let changed_model = resolve(
        &[Chatgpt, Openrouter, Spikonado],
        Some(settings),
        model("default"),
    )
    .unwrap();
    assert_eq!(changed_model.provider, Openrouter);
}
