use std::time::Instant;

use anyhow::anyhow;
use rig::ProviderError;
use rig::completion::{PromptError, Usage};
use serde_json::Value;

use super::{is_reportable_model_failure, is_reportable_run_failure, is_sprocket_run_fault};
use crate::provider::provider_failures;
use crate::provider::test_support::coded_convex_error;
use crate::provider_error::classify_error;
use crate::types::{ChatGptConnectionUnavailable, CliUnavailable};
use crate::types::{CompletionProvider, UsagePricing};
use crate::usage::UsageSource;

fn reportable_model_failure(error: ProviderError) -> bool {
    let error = PromptError::Provider(error);
    is_reportable_model_failure(&error, classify_error(&error).as_ref())
}

#[test]
fn model_failures_are_reported_only_when_sprocket_is_at_fault() {
    for error in [
        ProviderError::from(serde_json::from_str::<Value>("{").unwrap_err()),
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::BAD_REQUEST,
            r#"{"type":"error","error":{"type":"invalid_request_error","message":"thinking.type: Field required"}}"#,
        )),
        // Unlike an expired session, a refresh that could not finish safely is Sprocket's fault.
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::UNAUTHORIZED,
            r#"{"error":{"code":"chatgpt_session_disconnected","message":"ChatGPT refresh could not be completed safely. Reconnect locally in Settings."}}"#,
        )),
    ] {
        assert!(reportable_model_failure(error));
    }
    // Rig relays a stream's unparsable reply as a report rather than the typed error.
    let relayed = PromptError::Report(
        ProviderError::from(serde_json::from_str::<Value>("{").unwrap_err()).report(),
    );
    assert!(is_reportable_model_failure(&relayed, None));
    for error in [
        ProviderError::from(rig::http_client::Error::transient(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "error decoding response body",
        ))),
        ProviderError::from_provider_body(r#"{"error":{"type":"server_error"}}"#),
        ProviderError::from_provider_body(
            r#"{"type":"error","error":{"type":"too_many_requests","code":"no_capacity","headers":{"skip-error-remapping":"true","retry-after":"30"},"message":"The system is currently experiencing high demand and cannot process your request."}}"#,
        ),
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::SERVICE_UNAVAILABLE,
            r#"{"error":{"code":"spikonado_at_capacity","message":"We are currently at capacity, please try again later."}}"#,
        )),
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::UNAUTHORIZED,
            r#"{"error":{"code":"chatgpt_connection_unavailable","message":"ChatGPT credentials cannot refresh yet. Retry later."}}"#,
        )),
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(
            http::StatusCode::TOO_MANY_REQUESTS,
            "Slow down",
        )),
        ProviderError::from_provider_body(
            r#"{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}"#,
        ),
        ProviderError::from_provider_body(
            crate::cli_session::error_event(
                crate::claude_code::OUTDATED_CODE,
                "Claude Code 2.1.274 does not support this model; version 2.1.280 or newer is required.",
            )
            .to_string(),
        ),
    ] {
        assert!(!reportable_model_failure(error));
    }
}

#[test]
fn run_failures_split_sprocket_faults_from_user_states() {
    assert!(is_sprocket_run_fault(&anyhow!(
        "Agent stream ended without a final response."
    )));
    assert!(is_sprocket_run_fault(&provider_failures(vec![
        (
            CompletionProvider::Claude,
            coded_convex_error("PROVIDER_NOT_CONFIGURED"),
        ),
        (
            CompletionProvider::Vertex,
            anyhow!("Could not build the Vertex client.")
        ),
    ])));
    let invalid_request = PromptError::Provider(ProviderError::ProviderResponse(
        rig::ProviderResponseError::new(
            http::StatusCode::BAD_REQUEST,
            r#"{"error":{"type":"invalid_request_error","message":"Bad field"}}"#,
        ),
    ));
    // A rejected request is a Sprocket fault worth an ERROR line, but its model call
    // already reported it, so the run does not report it again.
    let invalid_request = anyhow!(invalid_request).context("Context handoff failed.");
    assert!(is_sprocket_run_fault(&invalid_request));
    assert!(!is_reportable_run_failure(&invalid_request));
    assert!(is_reportable_run_failure(&anyhow!(
        "Agent stream ended without a final response."
    )));
    let unparsable = anyhow!(PromptError::Provider(ProviderError::from(
        serde_json::from_str::<Value>("{").unwrap_err()
    )));
    assert!(is_sprocket_run_fault(&unparsable));
    assert!(!is_reportable_run_failure(&unparsable));
    let relayed = anyhow!(PromptError::Report(
        ProviderError::from(serde_json::from_str::<Value>("{").unwrap_err()).report()
    ));
    assert!(!is_reportable_run_failure(&relayed));
    let interrupted = anyhow!(PromptError::Provider(ProviderError::from(
        rig::http_client::Error::transient(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "error decoding response body",
        ))
    )));
    assert!(!is_sprocket_run_fault(&interrupted));
    assert!(!is_sprocket_run_fault(&coded_convex_error(
        "USAGE_LIMIT_REACHED"
    )));
    assert!(!is_sprocket_run_fault(&anyhow!(PromptError::cancelled(
        vec![],
        "User stopped the run"
    ))));
    assert!(!is_sprocket_run_fault(&provider_failures(vec![
        (
            CompletionProvider::Claude,
            coded_convex_error("PROVIDER_NOT_CONFIGURED"),
        ),
        (
            CompletionProvider::Chatgpt,
            anyhow!(ChatGptConnectionUnavailable(
                "ChatGPT is not connected. Connect in Settings.".to_string()
            )),
        ),
        (
            CompletionProvider::Claude,
            anyhow!(CliUnavailable(
                "Claude Code isn't installed on this computer. Install it in Settings > Providers."
                    .to_string()
            )),
        ),
    ])));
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
