use std::time::{Duration, Instant};

use anyhow::anyhow;
use rig::ProviderError;
use rig::completion::{PromptError, Usage};
use rig::message::{AssistantContent, ToolName};
use serde_json::json;

use super::{
    HandoffOutcome, ModelCall, PendingHandoff, RunTotals, changed_defaults, handoff_properties,
    is_sprocket_fixable, model_call_properties, tools_called,
};
use crate::chatgpt::ChatGptNotConnected;
use crate::provider::provider_failures;
use crate::provider::test_support::coded_convex_error;
use crate::types::{CompletionProvider, UsagePricing};
use crate::usage::UsageSource;

#[test]
fn changed_defaults_lists_parameters_set_away_from_their_default() {
    let defaults = json!({ "chars": "", "yieldTimeMs": 10_000, "includeSettled": false });
    let args = r#"{"chars":"","yieldTimeMs":30000,"cmd":"ls"}"#;

    assert_eq!(
        changed_defaults(defaults.as_object(), args),
        ["yieldTimeMs"]
    );
}

#[test]
fn model_call_properties_describe_the_call() {
    let source = UsageSource {
        provider: CompletionProvider::Spikonado,
        model: "gpt-5".to_string(),
        fast: false,
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(Usage::new().input_tokens(120).output_tokens(30))
        .unwrap();
    let call = ModelCall {
        provider: CompletionProvider::Spikonado,
        model: "gpt-5",
        turn: Some(2),
        reasoning_effort: "high",
        fast_mode: true,
        usage: Some(&usage),
        cost_usd: Some(0.25),
        finish_reason: None,
        error: None,
        context_handoff: true,
        provider_fallback: false,
    };

    let started = Instant::now();
    let first_token = started + Duration::from_millis(250);
    let properties = model_call_properties(&call, Some(started), Some(first_token));

    assert_eq!(properties["provider"], "spikonado");
    assert_eq!(properties["turn"], 2);
    assert_eq!(properties["reasoning_effort"], "high");
    assert_eq!(properties["fast_mode"], true);
    assert_eq!(properties["input_tokens"], 120);
    assert_eq!(properties["output_tokens"], 30);
    assert_eq!(properties["cost_usd"], 0.25);
    assert_eq!(properties["context_handoff"], true);
    assert_eq!(properties["is_error"], false);
    assert_eq!(properties["time_to_first_token_seconds"], 0.25);

    let failed = ModelCall {
        usage: None,
        cost_usd: None,
        error: Some("connection reset".to_string()),
        ..call
    };
    let properties = model_call_properties(&failed, None, None);

    assert_eq!(properties["is_error"], true);
    assert_eq!(properties["error"], "connection reset");
    assert!(!properties.contains_key("time_to_first_token_seconds"));
}

#[test]
fn handoff_properties_total_the_writing_calls() {
    let source = UsageSource {
        provider: CompletionProvider::Claude,
        model: "claude-opus".to_string(),
        fast: false,
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(Usage::new().input_tokens(200_000).output_tokens(3_000))
        .unwrap();
    let call = |cost_usd| ModelCall {
        provider: source.provider,
        model: &source.model,
        turn: Some(1),
        reasoning_effort: "medium",
        fast_mode: false,
        usage: Some(&usage),
        cost_usd,
        finish_reason: None,
        error: None,
        context_handoff: true,
        provider_fallback: false,
    };
    let mut handoff = PendingHandoff::new(posthog_rs::Event::new("context_handoff", "user-1"));
    handoff.record_call(&call(Some(0.5)));
    handoff.record_call(&call(Some(0.25)));

    let properties = handoff_properties(&handoff, &HandoffOutcome::Resumed);

    assert_eq!(properties["outcome"], "resumed");
    assert_eq!(properties["model_calls"], 2);
    assert_eq!(properties["cost_usd"], 0.75);
    assert_eq!(properties["provider"], "claude");

    handoff.record_call(&ModelCall {
        usage: None,
        ..call(None)
    });
    let error = anyhow!("the agent called a tool").context("Context handoff failed");
    let properties = handoff_properties(&handoff, &HandoffOutcome::Failed { error: &error });

    assert!(!properties.contains_key("cost_usd"));
    assert_eq!(
        properties["error"],
        "Context handoff failed: the agent called a tool"
    );
}

#[test]
fn tools_called_lists_each_call_in_order() {
    let call =
        |name: &str| AssistantContent::tool_call("", ToolName::new(name).unwrap(), json!({}));
    let content = [
        AssistantContent::text("checking"),
        call("exec_cmd"),
        call("apply_patch"),
        call("exec_cmd"),
    ];

    assert_eq!(
        tools_called(&content),
        ["exec_cmd", "apply_patch", "exec_cmd"]
    );
}

#[test]
fn only_sprocket_failures_are_reportable() {
    assert!(is_sprocket_fixable(&anyhow!(
        "Agent stream ended without a final response."
    )));
    assert!(!is_sprocket_fixable(
        &anyhow!(PromptError::Report(ProviderError::Truncated.report()))
            .context("Context handoff failed.")
    ));
    assert!(!is_sprocket_fixable(&anyhow::Error::new(
        ChatGptNotConnected
    )));
    assert!(!is_sprocket_fixable(&coded_convex_error(
        "USAGE_LIMIT_REACHED"
    )));
    let not_configured = || {
        (
            CompletionProvider::Claude,
            coded_convex_error("PROVIDER_NOT_CONFIGURED"),
        )
    };
    assert!(!is_sprocket_fixable(&provider_failures(vec![
        not_configured(),
        (
            CompletionProvider::Chatgpt,
            anyhow!(PromptError::Report(ProviderError::Truncated.report())),
        ),
    ])));
    assert!(is_sprocket_fixable(&provider_failures(vec![
        not_configured(),
        (
            CompletionProvider::Openai,
            anyhow!("Agent stream ended without a final response."),
        ),
    ])));
}

#[test]
fn run_totals_summarize_priced_and_unpriced_calls() {
    let source = UsageSource {
        provider: CompletionProvider::Spikonado,
        model: "gpt-5".to_string(),
        fast: false,
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(
            Usage::new()
                .input_tokens(100)
                .output_tokens(40)
                .cached_input_tokens(25),
        )
        .unwrap();
    let mut totals = RunTotals::default();
    totals.record_call(Some(&usage), Some(0.12));
    totals.record_call(Some(&usage), Some(0.08));
    totals.tool_calls = 3;

    let summary = totals.summary();
    assert_eq!(summary.turns, 2);
    assert_eq!(summary.tool_calls, 3);
    assert_eq!(summary.input_tokens, 200);
    assert_eq!(summary.output_tokens, 80);
    assert_eq!(summary.cache_read_tokens, 50);
    assert!((summary.cost_usd.unwrap() - 0.20).abs() < 1e-9);

    totals.record_call(None, None);
    assert_eq!(totals.summary().cost_usd, None);
}
