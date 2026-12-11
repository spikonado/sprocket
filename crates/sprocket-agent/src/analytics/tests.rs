use std::time::{Duration, Instant};

use anyhow::anyhow;
use rig::ProviderError;
use rig::completion::{PromptError, Usage};
use rig::message::{AssistantContent, ToolName};
use serde_json::{Value, json};

use super::{
    HandoffOutcome, ModelCall, PendingHandoff, RunTotals, changed_defaults, handoff_properties,
    is_reportable_run_failure, model_call_properties, tools_called,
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
        service_tier: "standard".into(),
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(
            Usage::new().input_tokens(120).output_tokens(30),
            &json!(null),
        )
        .unwrap();
    let call = ModelCall {
        provider: CompletionProvider::Spikonado,
        model: "gpt-5",
        turn: Some(2),
        reasoning_effort: "high",
        requested_service_tier: "fast",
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
    assert_eq!(properties["requested_service_tier"], "fast");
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
        service_tier: "standard".into(),
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(
            Usage::new().input_tokens(200_000).output_tokens(3_000),
            &json!(null),
        )
        .unwrap();
    let call = |cost_usd| ModelCall {
        provider: source.provider,
        model: &source.model,
        turn: Some(1),
        reasoning_effort: "medium",
        requested_service_tier: "standard",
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
fn terminal_model_failures_are_reportable() {
    assert!(is_reportable_run_failure(&anyhow!(
        "Agent stream ended without a final response."
    )));
    for error in [
        ProviderError::from(rig::http_client::Error::transient(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "error decoding response body",
        ))),
        ProviderError::Truncated,
        ProviderError::Stalled(Duration::from_secs(300)),
        ProviderError::from(serde_json::from_str::<Value>("{").unwrap_err()),
        ProviderError::from_provider_body(r#"{"error":{"type":"server_error"}}"#),
    ] {
        assert!(is_reportable_run_failure(&anyhow!(error.report())));
        assert!(is_reportable_run_failure(
            &anyhow!(PromptError::Report(error.report())).context("Context handoff failed.")
        ));
        assert!(is_reportable_run_failure(&anyhow!(PromptError::Provider(
            ProviderError::Relayed(Box::new(error.report()))
        ))));
        assert!(is_reportable_run_failure(&anyhow!(error)));
    }
    assert!(is_reportable_run_failure(&provider_failures(vec![
        (
            CompletionProvider::Claude,
            coded_convex_error("PROVIDER_NOT_CONFIGURED"),
        ),
        (
            CompletionProvider::Chatgpt,
            anyhow!(PromptError::Report(ProviderError::Truncated.report())),
        ),
    ])));
}

#[test]
fn expected_user_state_failures_remain_filtered() {
    assert!(!is_reportable_run_failure(&anyhow::Error::new(
        ChatGptNotConnected
    )));
    assert!(!is_reportable_run_failure(&coded_convex_error(
        "USAGE_LIMIT_REACHED"
    )));
    assert!(!is_reportable_run_failure(&anyhow!(
        PromptError::cancelled(vec![], "User stopped the run")
    )));
    for error in [
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::UNAUTHORIZED,
            "Reconnect your account",
        )),
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::TOO_MANY_REQUESTS,
            "Slow down",
        )),
        ProviderError::from_provider_body(
            r#"{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}"#,
        ),
        ProviderError::from_provider_body(r#"{"error":{"type":"rate_limit_error"}}"#),
    ] {
        assert!(!is_reportable_run_failure(&anyhow!(PromptError::Report(
            error.report()
        ))));
        assert!(!is_reportable_run_failure(&anyhow!(error)));
    }
    assert!(!is_reportable_run_failure(&provider_failures(vec![
        (
            CompletionProvider::Claude,
            coded_convex_error("PROVIDER_NOT_CONFIGURED"),
        ),
        (CompletionProvider::Chatgpt, anyhow!(ChatGptNotConnected)),
    ])));
}

#[test]
fn run_totals_summarize_priced_and_unpriced_calls() {
    let source = UsageSource {
        provider: CompletionProvider::Spikonado,
        model: "gpt-5".to_string(),
        service_tier: "standard".into(),
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(
            Usage::new()
                .input_tokens(100)
                .output_tokens(40)
                .cached_input_tokens(25),
            &json!(null),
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

#[test]
fn failed_calls_keep_reported_usage_in_run_analytics() {
    let source = UsageSource {
        provider: CompletionProvider::Claude,
        model: "claude-opus-5-5".into(),
        service_tier: "standard".into(),
        pricing: UsagePricing::default(),
    };
    let usage = source
        .call_usage(
            Usage::new()
                .input_tokens(100)
                .cached_input_tokens(60)
                .output_tokens(20),
            &Value::Null,
        )
        .unwrap();
    let tracker = super::GenerationTracker::new(super::GenerationContext {
        user_id: "user",
        run_id: "run",
        thread_id: "thread",
        initial_provider: source.provider,
        context_budget: crate::types::ContextBudget {
            context_window_tokens: 1_000_000,
            auto_handoff_token_limit: 900_000,
        },
        session_id: None,
        client: None,
        is_subagent: false,
    });
    {
        let mut state = tracker.state.lock().unwrap();
        state.in_flight_turn = Some(1);
        state.turns.insert(
            1,
            super::PendingModelCall {
                started_at: Instant::now(),
                first_token_at: None,
                event: None,
            },
        );
    }
    let error = PromptError::Provider(ProviderError::from_provider_body(
        r#"{"error":{"message":"CLI stopped"}}"#,
    ));
    tracker.capture_failure(&source, "medium", false, Some(&usage), &error);
    let summary = tracker.summary();
    assert_eq!(summary.input_tokens, 100);
    assert_eq!(summary.cache_read_tokens, 60);
    assert_eq!(summary.output_tokens, 20);
    assert_eq!(summary.turns, 1);
}
