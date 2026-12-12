use super::*;
use crate::types::CompletionProvider::{
    Anthropic, Chatgpt, Claude, Openai, Openrouter, Spikonado, Vercel,
};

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
fn new_threads_use_the_catalog_default_on_the_first_serving_provider() {
    let resolved = resolve(&[Spikonado], None, Default::default()).unwrap();
    assert_eq!(
        resolved,
        ModelSettings {
            model: "default".into(),
            reasoning: "high".into(),
            service_tier: "standard".into(),
            provider: Spikonado,
        }
    );
    assert_eq!(
        resolve(&[Chatgpt, Spikonado], None, model("gpt"))
            .unwrap()
            .provider,
        Chatgpt
    );
    assert_eq!(
        resolve(&[Chatgpt, Spikonado], None, model("default"))
            .unwrap()
            .provider,
        Spikonado
    );
    assert_eq!(
        resolve(&[Vercel, Openrouter], None, model("default"))
            .unwrap()
            .provider,
        Openrouter
    );
    assert_eq!(
        resolve(&[Anthropic, Spikonado], None, model("gpt"))
            .unwrap()
            .provider,
        Spikonado
    );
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
fn follow_ups_keep_saved_settings() {
    for overrides in [
        SettingsOverrides::default(),
        SettingsOverrides {
            model: Some("default".into()),
            reasoning: Some("medium".into()),
            service_tier: Some("fast".into()),
        },
    ] {
        let settings = saved("default", "medium", true);
        let resolved = resolve(&[Anthropic, Spikonado], Some(settings.clone()), overrides).unwrap();
        assert_eq!(resolved, settings);
    }

    let legacy = saved("legacy-default", "medium", true);
    let resolved = resolve(&[Spikonado], Some(legacy), SettingsOverrides::default()).unwrap();
    assert_eq!(resolved, saved("default", "medium", true));

    let explicit_alias = resolve(&[Spikonado], None, model("legacy-default")).unwrap();
    assert_eq!(explicit_alias.model, "default");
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

#[test]
fn provider_selection_preserves_the_requested_tier() {
    let mut settings = saved("gpt", "xhigh", true);
    settings.provider = Spikonado;
    let resolved = resolve(&[Spikonado, Chatgpt], Some(settings), Default::default()).unwrap();
    assert_eq!(resolved.provider, Chatgpt);
    assert_eq!(resolved.service_tier, "fast");
    assert!(
        resolve(
            &[Spikonado],
            Some(saved("gpt", "xhigh", true)),
            Default::default()
        )
        .is_err()
    );
}

#[test]
fn removed_model_does_not_silently_downgrade_the_requested_tier() {
    let mut removed = saved("removed", "xhigh", true);
    removed.service_tier = "ultrafast".into();
    let error = resolve(&[Openai, Spikonado], Some(removed), Default::default()).unwrap_err();
    assert_eq!(
        error.to_string(),
        "No enabled provider offers this model at the ultrafast service tier."
    );
}

#[test]
fn a_model_change_resets_reasoning_and_keeps_supported_fast() {
    let resolved = resolve(
        &[Spikonado],
        Some(saved("gpt", "xhigh", true)),
        model("default"),
    );
    let resolved = resolved.unwrap();
    assert_eq!(resolved.reasoning, "high");
    assert_eq!(resolved.service_tier, "fast");
}

#[test]
fn removed_models_reset_reasoning_without_downgrading_tier() {
    let removed = resolve(
        &[Anthropic, Spikonado],
        Some(saved("removed", "max", true)),
        Default::default(),
    );
    let removed = removed.unwrap();
    assert_eq!(
        (removed.model.as_str(), removed.reasoning.as_str()),
        ("default", "high")
    );
    assert_eq!(removed.service_tier, "fast");
    assert_eq!(removed.provider, Spikonado);

    let no_fast_model = resolve(
        &[Spikonado],
        Some(saved("pro", "max", true)),
        Default::default(),
    );
    assert!(no_fast_model.is_err());

    let stale_reasoning = resolve(
        &[Spikonado],
        Some(saved("pro", "low", false)),
        Default::default(),
    );
    assert_eq!(stale_reasoning.unwrap().reasoning, "max");
}

#[test]
fn unsupported_explicit_choices_fail() {
    let missing = resolve(&[Spikonado], None, model("missing")).unwrap_err();
    assert!(
        missing
            .to_string()
            .ends_with("choose one of: default, pro, gpt")
    );
    let unserved = resolve(&[Chatgpt], None, model("default")).unwrap_err();
    assert_eq!(
        unserved.to_string(),
        "No enabled provider offers this model."
    );

    let reasoning = SettingsOverrides {
        reasoning: Some("low".into()),
        ..Default::default()
    };
    let reasoning = resolve(&[Spikonado], None, reasoning).unwrap_err();
    assert!(
        reasoning
            .to_string()
            .ends_with("choose one of: medium, high")
    );

    let fast = |model: &str| SettingsOverrides {
        model: Some(model.into()),
        service_tier: Some("fast".into()),
        ..Default::default()
    };
    assert!(resolve(&[Spikonado], None, fast("pro")).is_err());
    assert_eq!(
        resolve(&[Chatgpt], None, fast("gpt")).unwrap().service_tier,
        "fast"
    );
}
