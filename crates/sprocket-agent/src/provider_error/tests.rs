use http::{HeaderMap, HeaderValue, StatusCode};
use rig::completion::PromptError;
use rig::{ProviderError, ProviderResponseError};
use serde_json::json;

use super::*;
use crate::types::CompletionProvider;

fn response(status: Option<StatusCode>, body: impl Into<String>) -> ProviderResponseError {
    match status {
        Some(status) => ProviderResponseError::new(status, body),
        None => ProviderResponseError::from_body(body),
    }
}

#[test]
fn azure_capacity_errors_are_transient_and_readable() {
    let message = "The system is currently experiencing high demand and cannot process your request. Please try again later.";
    for status in [None, Some(StatusCode::TOO_MANY_REQUESTS)] {
        let reply = response(
            status,
            json!({
                "type": "error",
                "error": {
                    "type": "too_many_requests",
                    "code": "no_capacity",
                    "headers": {"skip-error-remapping": "true", "retry-after": "30"},
                    "message": message
                }
            })
            .to_string(),
        );
        let classified = classify_response(&reply).expect("classified");
        assert_eq!(classified.kind, ProviderErrorKind::Unavailable);
        assert!(is_transient_server_failure(&reply));
        let error = user_facing_error(
            Some(CompletionProvider::Azure),
            true,
            anyhow::Error::new(PromptError::Provider(ProviderError::ProviderResponse(
                reply,
            ))),
        );
        assert_eq!(error.to_string(), format!("Microsoft Azure: {message}"));
    }
}

#[test]
fn classifies_openai_errors_across_status_and_codes() {
    let cases = [
        (
            Some(StatusCode::UNAUTHORIZED),
            json!({"error": {"code": "invalid_api_key", "message": "Incorrect API key provided: sk-proj-1234567890abcdefghijklmnop"}}),
            ProviderErrorKind::Authentication,
            false,
            false,
        ),
        (
            Some(StatusCode::TOO_MANY_REQUESTS),
            json!({"error": {"code": "insufficient_quota", "type": "insufficient_quota", "message": "You exceeded your current quota."}}),
            ProviderErrorKind::Billing,
            false,
            false,
        ),
        (
            Some(StatusCode::TOO_MANY_REQUESTS),
            json!({"error": {"code": "credit_balance_exhausted", "message": "Your organization has no prepaid credits remaining."}}),
            ProviderErrorKind::Billing,
            false,
            false,
        ),
        (
            Some(StatusCode::TOO_MANY_REQUESTS),
            json!({"error": {"code": "organization_spend_limit_exceeded", "message": "Spend limit reached."}}),
            ProviderErrorKind::Billing,
            false,
            false,
        ),
        (
            Some(StatusCode::TOO_MANY_REQUESTS),
            json!({"error": {"code": "rate_limit_exceeded", "message": "Rate limit reached for requests."}}),
            ProviderErrorKind::RateLimit,
            false,
            false,
        ),
        (
            Some(StatusCode::BAD_REQUEST),
            json!({"error": {"code": "context_length_exceeded", "message": "Maximum context length is 128000 tokens."}}),
            ProviderErrorKind::ContextLength,
            false,
            false,
        ),
        (
            Some(StatusCode::NOT_FOUND),
            json!({"error": {"code": "model_not_found", "message": "The model does not exist."}}),
            ProviderErrorKind::ModelUnavailable,
            false,
            false,
        ),
        (
            Some(StatusCode::FORBIDDEN),
            json!({"error": {"code": "unsupported_country_region_territory", "message": "Country not supported."}}),
            ProviderErrorKind::Permission,
            false,
            false,
        ),
        (
            Some(StatusCode::SERVICE_UNAVAILABLE),
            json!({"error": {"code": "server_is_overloaded", "message": "Model temporarily overloaded."}}),
            ProviderErrorKind::Unavailable,
            true,
            false,
        ),
        (
            Some(StatusCode::BAD_REQUEST),
            json!({"error": {"code": "invalid_request_error", "message": "thinking.type: Field required"}}),
            ProviderErrorKind::InvalidRequest,
            false,
            true,
        ),
    ];
    for (status, body, expected_kind, transient, sprocket_fault) in cases {
        let reply = response(status, body.to_string());
        let classified = classify_response(&reply).expect("classified");
        assert_eq!(classified.kind, expected_kind);
        assert_eq!(is_transient_server_failure(&reply), transient);
        assert_eq!(classified.kind.is_sprocket_fault(), sprocket_fault);
    }
}

#[test]
fn classifies_anthropic_errors_and_respects_should_retry_header() {
    let spend_cap = response(
        Some(StatusCode::TOO_MANY_REQUESTS),
        json!({
            "type": "error",
            "error": {
                "type": "rate_limit_error",
                "message": "You have reached your API usage limits.",
                "details": { "error_code": "enforced_spend_limit_reached" }
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&spend_cap).unwrap().kind,
        ProviderErrorKind::Billing
    );

    let low_credits = response(
        Some(StatusCode::BAD_REQUEST),
        json!({
            "type": "error",
            "error": {
                "type": "invalid_request_error",
                "message": "Your credit balance is too low to access the Anthropic API."
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&low_credits).unwrap().kind,
        ProviderErrorKind::Billing
    );

    let prompt_too_long = response(
        Some(StatusCode::BAD_REQUEST),
        json!({
            "type": "error",
            "error": {
                "type": "invalid_request_error",
                "message": "prompt is too long: 210000 tokens > 200000 maximum"
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&prompt_too_long).unwrap().kind,
        ProviderErrorKind::ContextLength
    );

    let overloaded = response(
        Some(StatusCode::from_u16(529).unwrap()),
        json!({
            "type": "error",
            "error": { "type": "overloaded_error", "message": "Overloaded" }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&overloaded).unwrap().kind,
        ProviderErrorKind::Unavailable
    );
    assert!(is_transient_server_failure(&overloaded));

    let mut headers = HeaderMap::new();
    headers.insert("x-should-retry", HeaderValue::from_static("false"));
    let no_retry_500 = response(
        Some(StatusCode::INTERNAL_SERVER_ERROR),
        json!({"type": "error", "error": {"type": "api_error", "message": "Internal error"}})
            .to_string(),
    )
    .with_headers(Some(headers));
    assert!(!is_transient_server_failure(&no_retry_500));
}

#[test]
fn classifies_gemini_and_vertex_errors() {
    // Gemini returns HTTP 400 with API_KEY_INVALID in error.details.
    let bad_key = response(
        Some(StatusCode::BAD_REQUEST),
        json!({
            "error": {
                "code": 400,
                "message": "API key not valid. Please pass a valid API key.",
                "status": "INVALID_ARGUMENT",
                "details": [{ "reason": "API_KEY_INVALID" }]
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&bad_key).unwrap().kind,
        ProviderErrorKind::Authentication
    );

    let resource_exhausted = response(
        Some(StatusCode::TOO_MANY_REQUESTS),
        json!({
            "error": {
                "code": 429,
                "message": "Quota exceeded for quota metric.",
                "status": "RESOURCE_EXHAUSTED"
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&resource_exhausted).unwrap().kind,
        ProviderErrorKind::RateLimit
    );
    assert!(!is_transient_server_failure(&resource_exhausted));

    // Uppercase gRPC UNAVAILABLE delivered in stream body without HTTP status.
    let unavailable = response(
        None,
        json!({
            "error": {
                "code": 503,
                "message": "The model is overloaded. Please try again later.",
                "status": "UNAVAILABLE"
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&unavailable).unwrap().kind,
        ProviderErrorKind::Unavailable
    );
    assert!(is_transient_server_failure(&unavailable));

    let vertex_billing = response(
        Some(StatusCode::FORBIDDEN),
        json!({
            "error": {
                "code": 403,
                "message": "This API method requires billing to be enabled.",
                "status": "PERMISSION_DENIED",
                "details": [{ "reason": "BILLING_DISABLED" }]
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&vertex_billing).unwrap().kind,
        ProviderErrorKind::Billing
    );
}

#[test]
fn classifies_openrouter_vercel_and_opencode_gateway_errors() {
    // OpenRouter Responses API collapses auth failure to `error.code: "server_error"`
    // while preserving canonical `response.error_type: "authentication"`.
    let openrouter_auth = response(
        None,
        json!({
            "type": "response.failed",
            "response": {
                "status": "failed",
                "error": { "code": "server_error", "message": "Invalid credentials" },
                "error_type": "authentication"
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&openrouter_auth).unwrap().kind,
        ProviderErrorKind::Authentication
    );
    assert!(!is_transient_server_failure(&openrouter_auth));

    let openrouter_budget = response(
        Some(StatusCode::FORBIDDEN),
        json!({
            "error": {
                "code": 403,
                "message": "Budget limit exceeded (weekly limit).",
                "metadata": { "limit_source": "openrouter_guardrail_budget" }
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&openrouter_budget).unwrap().kind,
        ProviderErrorKind::Billing
    );

    // Vercel AI Gateway 402 & 403 verification required.
    let vercel_credits = response(
        Some(StatusCode::PAYMENT_REQUIRED),
        json!({"error": {"type": "payment_required", "message": "Insufficient credits"}})
            .to_string(),
    );
    assert_eq!(
        classify_response(&vercel_credits).unwrap().kind,
        ProviderErrorKind::Billing
    );

    let vercel_verify = response(
        Some(StatusCode::FORBIDDEN),
        json!({"error": {"type": "customer_verification_required", "message": "Add a payment method."}})
            .to_string(),
    );
    assert_eq!(
        classify_response(&vercel_verify).unwrap().kind,
        ProviderErrorKind::Billing
    );

    // OpenCode Zen wraps 402 Insufficient funds with `type: "server_error"`.
    let opencode_funds = response(
        Some(StatusCode::PAYMENT_REQUIRED),
        json!({"error": {"type": "server_error", "message": "Upstream request failed: Insufficient account funds"}})
            .to_string(),
    );
    assert_eq!(
        classify_response(&opencode_funds).unwrap().kind,
        ProviderErrorKind::Billing
    );
    assert!(!is_transient_server_failure(&opencode_funds));

    let opencode_go_limit = response(
        Some(StatusCode::TOO_MANY_REQUESTS),
        json!({"error": {"type": "GoUsageLimitError", "message": "Go usage limit exceeded"}})
            .to_string(),
    );
    assert_eq!(
        classify_response(&opencode_go_limit).unwrap().kind,
        ProviderErrorKind::RateLimit
    );
    assert!(!is_transient_server_failure(&opencode_go_limit));

    // Unmatched 4xx statuses (e.g., 405) must not classify as transient server failures
    // even when the body contains `server_error` or an empty JSON object.
    let method_not_allowed = response(
        Some(StatusCode::METHOD_NOT_ALLOWED),
        json!({"error": {"type": "server_error", "message": "Method not allowed"}}).to_string(),
    );
    assert_ne!(
        classify_response(&method_not_allowed).map(|c| c.kind),
        Some(ProviderErrorKind::Unavailable)
    );
    assert!(!is_transient_server_failure(&method_not_allowed));

    let empty_405 = response(Some(StatusCode::METHOD_NOT_ALLOWED), "{}".to_string());
    assert_eq!(classify_response(&empty_405), None);
    assert!(!is_transient_server_failure(&empty_405));

    // OpenRouter Responses API can send `response.error_type="invalid_prompt"` with
    // `response.error.code="server_error"` in a statusless `response.failed` event.
    let openrouter_invalid_prompt = response(
        None,
        json!({
            "type": "response.failed",
            "response": {
                "error_type": "invalid_prompt",
                "error": {
                    "code": "server_error",
                    "message": "Invalid prompt format"
                }
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&openrouter_invalid_prompt).unwrap().kind,
        ProviderErrorKind::InvalidRequest
    );
    assert!(!is_transient_server_failure(&openrouter_invalid_prompt));

    // Generic `invalid_request_error` still refines via message hints.
    let statusless_context_length = response(
        None,
        json!({
            "error": {
                "type": "invalid_request_error",
                "message": "prompt is too long: 210000 tokens > 200000 maximum"
            }
        })
        .to_string(),
    );
    assert_eq!(
        classify_response(&statusless_context_length).unwrap().kind,
        ProviderErrorKind::ContextLength
    );
}

#[test]
fn user_facing_error_formats_cleanly_redacts_keys_and_is_idempotent() {
    let openai_401 = PromptError::Provider(ProviderError::ProviderResponse(response(
        Some(StatusCode::UNAUTHORIZED),
        json!({
            "error": {
                "code": "invalid_api_key",
                "message": "Incorrect API key provided: sk-proj-1234567890abcdefghijklmnop."
            }
        })
        .to_string(),
    )));
    let formatted = user_facing_error(
        Some(CompletionProvider::Openai),
        true,
        anyhow::Error::new(openai_401),
    );
    let text = formatted.to_string();
    assert!(text.starts_with("OpenAI API: Incorrect API key provided:"));
    assert!(!text.contains("sk-proj-1234567890"));
    assert!(text.contains("[redacted:openai-key]"));
    assert!(text.contains("Settings > Providers"));
    // Idempotent when called again without provider context.
    let second = user_facing_error(None, false, formatted);
    assert_eq!(second.to_string(), text);

    // HTML 502 page falls back to a clean unavailable message.
    let html_502 = PromptError::Provider(ProviderError::ProviderResponse(response(
        Some(StatusCode::BAD_GATEWAY),
        "<html><body>502 Bad Gateway</body></html>",
    )));
    let formatted = user_facing_error(
        Some(CompletionProvider::Openrouter),
        true,
        anyhow::Error::new(html_502),
    );
    assert_eq!(
        formatted.to_string(),
        "OpenRouter is temporarily unavailable. Try again in a moment, or switch to another provider."
    );

    // ChatGPT diagnostic 401 extracts the clean message.
    let chatgpt_401 = PromptError::Provider(ProviderError::ProviderResponse(response(
        Some(StatusCode::UNAUTHORIZED),
        "ChatGPT inference returned HTTP 401 Unauthorized. error.message=\"Your session has expired.\" error.code=\"token_expired\" request_id=\"req-1\"",
    )));
    let formatted = user_facing_error(
        Some(CompletionProvider::Chatgpt),
        true,
        anyhow::Error::new(chatgpt_401),
    );
    assert_eq!(
        formatted.to_string(),
        "ChatGPT Subscription: Your session has expired. Update your credentials in Settings > Providers."
    );

    // A saved connection that can't authorize yet reaches the user verbatim, as an auth state.
    let unavailable = PromptError::Provider(ProviderError::ProviderResponse(response(
        Some(StatusCode::UNAUTHORIZED),
        json!({"error": {
            "code": crate::chatgpt::CONNECTION_UNAVAILABLE_CODE,
            "message": "ChatGPT credentials cannot refresh yet. Retry later.",
        }})
        .to_string(),
    )));
    assert_eq!(
        classify_error(&unavailable).map(|classified| classified.kind),
        Some(ProviderErrorKind::Authentication)
    );
    let formatted = user_facing_error(
        Some(CompletionProvider::Chatgpt),
        true,
        anyhow::Error::new(unavailable),
    );
    assert_eq!(
        formatted.to_string(),
        "ChatGPT credentials cannot refresh yet. Retry later."
    );
}
