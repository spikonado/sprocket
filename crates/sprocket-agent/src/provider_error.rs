use http::StatusCode;
use serde_json::Value;

use crate::secret_redaction::redact_secrets;
use crate::types::CompletionProvider;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ProviderErrorKind {
    Authentication,
    Billing,
    RateLimit,
    Permission,
    ModelUnavailable,
    ContextLength,
    ContentPolicy,
    Unavailable,
    InvalidRequest,
}

impl ProviderErrorKind {
    pub(crate) fn is_transient_server_failure(self) -> bool {
        matches!(self, Self::Unavailable)
    }

    /// The provider rejected a request Sprocket built, which only a code change fixes. Every other
    /// kind is a state of the user's account, the conversation, or the provider's service.
    pub(crate) fn is_sprocket_fault(self) -> bool {
        matches!(self, Self::InvalidRequest)
    }

    /// Another provider would get the same conversation and refuse it the same way.
    pub(crate) fn follows_the_request(self) -> bool {
        matches!(self, Self::ContextLength | Self::ContentPolicy)
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Authentication => "authentication",
            Self::Billing => "billing",
            Self::RateLimit => "rate_limit",
            Self::Permission => "permission",
            Self::ModelUnavailable => "model_unavailable",
            Self::ContextLength => "context_length",
            Self::ContentPolicy => "content_policy",
            Self::Unavailable => "unavailable",
            Self::InvalidRequest => "invalid_request",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ClassifiedProviderError {
    pub(crate) kind: ProviderErrorKind,
    pub(crate) code: Option<String>,
    pub(crate) message: Option<String>,
    pub(crate) status: Option<StatusCode>,
    pub(crate) should_retry: Option<bool>,
}

impl ClassifiedProviderError {
    /// Whether Sprocket caused the failure: it built a request the provider rejected, or it
    /// dropped a ChatGPT session on a refresh it could not finish safely.
    pub(crate) fn is_sprocket_fault(&self) -> bool {
        self.kind.is_sprocket_fault()
            || self.code.as_deref() == Some(crate::chatgpt::SESSION_DISCONNECTED_CODE)
    }
}

const CURATED_PASSTHROUGH_CODES: &[&str] = &[
    crate::claude_code::USAGE_LIMIT_CODE,
    crate::claude_code::ERROR_CODE,
    crate::claude_code::OUTDATED_CODE,
    crate::muse::USAGE_LIMIT_CODE,
    crate::muse::ERROR_CODE,
    crate::gateway::AT_CAPACITY_CODE,
    crate::chatgpt::CONNECTION_UNAVAILABLE_CODE,
    crate::chatgpt::SESSION_DISCONNECTED_CODE,
];

const AUTH_CODES: &[&str] = &[
    crate::chatgpt::CONNECTION_UNAVAILABLE_CODE,
    crate::chatgpt::SESSION_DISCONNECTED_CODE,
    "invalid_api_key",
    "authentication_error",
    "authentication",
    "unauthenticated",
    "invalid_authentication",
    "api_key_invalid",
    "autherror",
    "ip_not_authorized",
    "token_expired",
    "account_deactivated",
];

const BILLING_CODES: &[&str] = &[
    "insufficient_quota",
    "credit_balance_exhausted",
    "organization_spend_limit_exceeded",
    "project_spend_limit_exceeded",
    "organization_usage_limit_exceeded",
    "billing_hard_limit_reached",
    "billing_not_active",
    "billing_error",
    "enforced_spend_limit_reached",
    "payment_required",
    "insufficient_credits",
    "quota_for_entity_exceeded",
    "customer_verification_required",
    "billing_disabled",
    "openrouter_guardrail_budget",
    "openrouter_workspace_budget",
    "openrouter_key_limit",
    "creditserror",
    "creditlimitexceeded",
    "insufficientfunds",
    "monthlylimiterror",
    "userlimiterror",
];

/// A plan's allowance is used up, so a retry fails until it resets.
const USAGE_LIMIT_CODES: &[&str] = &[
    crate::claude_code::USAGE_LIMIT_CODE,
    crate::muse::USAGE_LIMIT_CODE,
    "freeusagelimiterror",
    "gousagelimiterror",
    "blackusagelimiterror",
];

const RATE_LIMIT_CODES: &[&str] = &[
    "rate_limit_exceeded",
    "rate_limit_error",
    "resource_exhausted",
    "quota_exceeded",
    "too_many_requests",
    "slow_down",
    "ratelimiterror",
];

const CONTEXT_LENGTH_CODES: &[&str] = &[
    "context_length_exceeded",
    "token_limit_exceeded",
    "string_too_long",
    "max_tokens_exceeded",
    "request_too_large",
    "payload_too_large",
];

const CONTENT_POLICY_CODES: &[&str] = &[
    "content_policy_violation",
    "image_content_policy_violation",
    "refusal",
    "safety",
    "recitation",
    "prohibited_content",
    "spii",
    "blocklist",
    "content_blocked",
    "image_safety",
    "image_prohibited_content",
    "image_recitation",
    "image_other",
];

const MODEL_UNAVAILABLE_CODES: &[&str] = &[
    crate::claude_code::OUTDATED_CODE,
    "model_not_found",
    "not_found_error",
    "not_found",
    "modelerror",
    "modelnotfound",
];

const PERMISSION_CODES: &[&str] = &[
    "permission_error",
    "permission_denied",
    "access_denied",
    "unsupported_country_region_territory",
    "free_tier_verification_required",
    "regionunavailable",
    "zero_data_retention",
    "invalid_service_tier",
];

const SERVER_FAILURE_CODES: &[&str] = &[
    crate::gateway::AT_CAPACITY_CODE,
    "gateway_stream_timeout",
    "transport_error",
    "server_error",
    "api_error",
    "overloaded",
    "overloaded_error",
    "server_is_overloaded",
    "unavailable",
    "service_unavailable",
    "service_unavailable_error",
    "provider_overloaded",
    "provider_unavailable",
    "internal",
    "internal_server_error",
    "deadline_exceeded",
    "timeout_error",
    "timeout",
    "server",
];

const INVALID_REQUEST_CODES: &[&str] = &[
    "invalid_request_error",
    "invalid_request",
    "invalid_prompt",
    "invalid_argument",
    "failed_precondition",
    "unprocessable",
    "invalid_image",
    "image_too_large",
    "image_too_small",
    "unsupported_image_format",
    "image_download_failed",
];

fn code_in(code: &str, list: &[&str]) -> bool {
    list.iter()
        .any(|candidate| code.eq_ignore_ascii_case(candidate))
}

fn non_empty_str(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn parse_body_doc(body: &str) -> Option<Value> {
    let doc: Value = serde_json::from_str(body).ok()?;
    if let Some(items) = doc.as_array() {
        return items
            .iter()
            .find(|item| item.get("error").is_some() || item.get("message").is_some())
            .cloned();
    }
    Some(doc)
}

fn extract_specific_codes(doc: &Value) -> Vec<String> {
    let mut codes = Vec::new();
    let mut push = |value: Option<&Value>| {
        if let Some(text) = non_empty_str(value) {
            codes.push(text.to_string());
        }
    };
    // OpenRouter Responses API puts canonical `error_type` on the response object
    // while collapsing `error.code` to `server_error`.
    push(doc.pointer("/response/error_type"));
    push(doc.get("error_type"));
    push(doc.pointer("/error/error_type"));
    push(doc.pointer("/error/metadata/error_type"));
    push(doc.pointer("/error/metadata/limit_source"));
    // Anthropic puts finer-grained spend-cap codes under `error.details.error_code`.
    push(doc.pointer("/error/details/error_code"));
    // Google/Gemini/Vertex puts reasons like `API_KEY_INVALID` or `BILLING_DISABLED` in `error.details[]`.
    if let Some(details) = doc.pointer("/error/details").and_then(Value::as_array) {
        for detail in details {
            push(detail.get("reason"));
        }
    }
    codes
}

fn extract_message(response: &rig::ProviderResponseError, doc: Option<&Value>) -> Option<String> {
    let envelope = response.envelope_json();
    if let Some(raw) = envelope
        .as_ref()
        .and_then(|env| {
            non_empty_str(env.pointer("/error/message"))
                .or_else(|| non_empty_str(env.get("message")))
                .or_else(|| non_empty_str(env.get("error")))
        })
        .or_else(|| {
            doc.and_then(|doc| {
                non_empty_str(doc.pointer("/response/error/message"))
                    .or_else(|| non_empty_str(doc.pointer("/error/message")))
                    .or_else(|| non_empty_str(doc.get("message")))
                    .or_else(|| non_empty_str(doc.get("detail")))
            })
        })
    {
        return (raw != "{}").then(|| raw.to_string());
    }
    extract_chatgpt_diagnostic_field(&response.body, "error.message")
        .or_else(|| extract_chatgpt_diagnostic_field(&response.body, "detail"))
}

/// `chatgpt.rs::inference_error` encodes JSON string fields as `key="<json-escaped>"`.
fn extract_chatgpt_diagnostic_field(body: &str, field: &str) -> Option<String> {
    if !body.starts_with("ChatGPT inference returned HTTP ") {
        return None;
    }
    let marker = format!(" {field}=\"");
    let start = body.find(&marker)? + marker.len() - 1;
    let rest = &body[start..];
    let mut stream = serde_json::Deserializer::from_str(rest).into_iter::<String>();
    let value = stream.next()?.ok()?;
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn should_retry_header(response: &rig::ProviderResponseError) -> Option<bool> {
    let value = response
        .headers
        .as_ref()?
        .get("x-should-retry")?
        .to_str()
        .ok()?
        .trim();
    if value.eq_ignore_ascii_case("true") {
        Some(true)
    } else if value.eq_ignore_ascii_case("false") {
        Some(false)
    } else {
        None
    }
}

fn is_empty_error_event(doc: Option<&Value>) -> bool {
    doc.is_some_and(|event| event["type"] == "error" && event["message"] == "{}")
}

fn is_usage_limit(code: &str) -> bool {
    code_in(code, USAGE_LIMIT_CODES) || crate::chatgpt::usage_limit_message(code).is_some()
}

fn classify_by_specific_code(code: &str) -> Option<ProviderErrorKind> {
    if code.eq_ignore_ascii_case("no_capacity") {
        return Some(ProviderErrorKind::Unavailable);
    }
    if is_usage_limit(code) {
        return Some(ProviderErrorKind::RateLimit);
    }
    if code_in(code, AUTH_CODES) {
        return Some(ProviderErrorKind::Authentication);
    }
    if code_in(code, BILLING_CODES) {
        return Some(ProviderErrorKind::Billing);
    }
    if code_in(code, RATE_LIMIT_CODES) {
        return Some(ProviderErrorKind::RateLimit);
    }
    if code_in(code, CONTEXT_LENGTH_CODES) {
        return Some(ProviderErrorKind::ContextLength);
    }
    if code_in(code, CONTENT_POLICY_CODES) {
        return Some(ProviderErrorKind::ContentPolicy);
    }
    if code_in(code, MODEL_UNAVAILABLE_CODES) {
        return Some(ProviderErrorKind::ModelUnavailable);
    }
    if code_in(code, PERMISSION_CODES) {
        return Some(ProviderErrorKind::Permission);
    }
    None
}

fn classify_by_message_hints(message: &str) -> Option<ProviderErrorKind> {
    let lower = message.to_ascii_lowercase();
    if lower.contains("api key not valid")
        || lower.contains("invalid api key")
        || lower.contains("incorrect api key")
        || lower.contains("api key was reported as leaked")
        || lower.contains("rejected the subscription token")
        || lower.contains("not logged in")
        || lower.contains("isn't signed in")
    {
        return Some(ProviderErrorKind::Authentication);
    }
    if lower.contains("credit balance is too low")
        || lower.contains("insufficient credits")
        || lower.contains("insufficient account funds")
        || lower.contains("insufficient funds")
        || lower.contains("account budget exceeded")
        || lower.contains("budget limit exceeded")
        || lower.contains("spend limit")
        || lower.contains("spending limit")
        || lower.contains("purchase credits")
        || lower.contains("billing is not enabled")
        || lower.contains("billing account")
        || lower.contains("payment required")
        || lower.contains("payment method")
    {
        return Some(ProviderErrorKind::Billing);
    }
    if lower.contains("prompt is too long")
        || lower.contains("context length")
        || lower.contains("maximum context")
        || lower.contains("exceeds the maximum number of tokens")
        || lower.contains("too many tokens")
        || lower.contains("request too large")
    {
        return Some(ProviderErrorKind::ContextLength);
    }
    if lower.contains("content policy")
        || lower.contains("usage policy")
        || lower.contains("refused to respond")
        || lower.contains("prompt injection")
        || lower.contains("flagged by moderation")
        || lower.contains("blocked by safety")
    {
        return Some(ProviderErrorKind::ContentPolicy);
    }
    if lower.contains("service_tier") || lower.contains("not supported in your region") {
        return Some(ProviderErrorKind::Permission);
    }
    if (lower.contains("model")
        && (lower.contains("not found") || lower.contains("does not exist")))
        || lower.contains("no endpoints found")
    {
        return Some(ProviderErrorKind::ModelUnavailable);
    }
    None
}

pub(crate) fn classify_response(
    response: &rig::ProviderResponseError,
) -> Option<ClassifiedProviderError> {
    let doc = parse_body_doc(&response.body);
    let message = extract_message(response, doc.as_ref());
    let specific_codes = doc.as_ref().map(extract_specific_codes).unwrap_or_default();
    let machine_code = response.machine_code();
    let primary_code = specific_codes.first().cloned().or(machine_code.clone());
    let status = response.status.filter(|s| !s.is_success());
    let should_retry = should_retry_header(response);

    let make = |kind| ClassifiedProviderError {
        kind,
        code: primary_code.clone(),
        message: message.clone(),
        status,
        should_retry,
    };

    if response.refusal {
        return Some(make(ProviderErrorKind::ContentPolicy));
    }

    // Specific structured codes take precedence over status codes (e.g., OpenAI 429
    // `insufficient_quota`, Gemini 400 `API_KEY_INVALID`, Anthropic 429 `enforced_spend_limit_reached`,
    // OpenRouter `response.error_type: "authentication"`).
    for code in specific_codes.iter().chain(machine_code.iter()) {
        if let Some(kind) = classify_by_specific_code(code) {
            return Some(make(kind));
        }
    }

    // For 4xx HTTP responses, status outranks generic `server_error` / `api_error` codes
    // (e.g., OpenCode wraps 402/429/400 errors with `type: "server_error"`).
    if let Some(status) = status {
        let code_u16 = status.as_u16();
        let kind = match code_u16 {
            401 => Some(ProviderErrorKind::Authentication),
            402 => Some(ProviderErrorKind::Billing),
            403 => Some(
                message
                    .as_deref()
                    .and_then(classify_by_message_hints)
                    .unwrap_or(ProviderErrorKind::Permission),
            ),
            404 => Some(ProviderErrorKind::ModelUnavailable),
            408 => Some(ProviderErrorKind::Unavailable),
            413 => Some(ProviderErrorKind::ContextLength),
            429 => {
                let billing = message
                    .as_deref()
                    .and_then(classify_by_message_hints)
                    .filter(|k| *k == ProviderErrorKind::Billing);
                Some(billing.unwrap_or(ProviderErrorKind::RateLimit))
            }
            // An API names what it rejected. A 400 that only repeats its status line comes from
            // the provider's edge during an outage, as ChatGPT's did in December 2026.
            400 if primary_code.is_none()
                && message
                    .as_deref()
                    .zip(status.canonical_reason())
                    .is_some_and(|(message, reason)| message.eq_ignore_ascii_case(reason)) =>
            {
                Some(ProviderErrorKind::Unavailable)
            }
            400 | 422 => Some(
                message
                    .as_deref()
                    .and_then(classify_by_message_hints)
                    .unwrap_or(ProviderErrorKind::InvalidRequest),
            ),
            500..=599 => {
                let no_endpoints = code_u16 == 503
                    && message
                        .as_deref()
                        .is_some_and(|m| m.to_ascii_lowercase().contains("no endpoints found"));
                Some(if no_endpoints {
                    ProviderErrorKind::ModelUnavailable
                } else {
                    ProviderErrorKind::Unavailable
                })
            }
            _ => None,
        };
        if let Some(kind) = kind {
            return Some(make(kind));
        }
    }

    // Without a non-success HTTP status (e.g., SSE stream error events), inspect server failure codes.
    // Local CLI error codes (`claude_code_error`, `muse_code_error`) and canonical request codes
    // (e.g., OpenRouter `invalid_prompt` paired with `error.code: "server_error"`) take precedence
    // over generic server-failure codes.
    for code in specific_codes.iter().chain(machine_code.iter()) {
        if code_in(
            code,
            &[crate::claude_code::ERROR_CODE, crate::muse::ERROR_CODE],
        ) || code_in(code, INVALID_REQUEST_CODES)
        {
            let kind = message
                .as_deref()
                .and_then(classify_by_message_hints)
                .unwrap_or(ProviderErrorKind::InvalidRequest);
            return Some(make(kind));
        }
    }

    // Unmatched 4xx HTTP statuses (e.g., 405) must not be treated as transient server failures.
    if !status.is_some_and(|s| s.is_client_error()) {
        for code in specific_codes.iter().chain(machine_code.iter()) {
            if code_in(code, SERVER_FAILURE_CODES) {
                return Some(make(ProviderErrorKind::Unavailable));
            }
        }

        if is_empty_error_event(doc.as_ref()) {
            return Some(make(ProviderErrorKind::Unavailable));
        }
    }

    None
}

pub(crate) fn is_transient_server_failure(response: &rig::ProviderResponseError) -> bool {
    let Some(classified) = classify_response(response) else {
        return false;
    };
    if classified.should_retry == Some(false) {
        return false;
    }
    classified.kind.is_transient_server_failure()
}

pub(crate) fn is_temporary_rate_limit(response: &rig::ProviderResponseError) -> bool {
    // Gemini names the daily quota it ran out of, but still suggests a delay of seconds.
    !response.body.contains("PerDay")
        && classify_response(response).is_some_and(|classified| {
            classified.kind == ProviderErrorKind::RateLimit
                && classified.should_retry != Some(false)
                && !classified.code.as_deref().is_some_and(is_usage_limit)
        })
}

/// Classifies a failure anywhere in Rig's error shapes. Rig's reports drop typed sources, so
/// a failure classifies only through the provider reply or machine code it preserved.
pub(crate) fn classify_error(
    error: &(dyn std::error::Error + 'static),
) -> Option<ClassifiedProviderError> {
    if let Some(response) = crate::stream_recovery::provider_response(error) {
        return classify_response(response);
    }
    let report = match error.downcast_ref::<rig::completion::PromptError>() {
        Some(rig::completion::PromptError::Report(report)) => report,
        _ => error.downcast_ref::<rig::ErrorReport>()?,
    };
    let code = report.code.clone()?;
    Some(ClassifiedProviderError {
        kind: classify_by_specific_code(&code)?,
        code: Some(code),
        message: None,
        status: report
            .http_status
            .and_then(|status| StatusCode::from_u16(status).ok()),
        should_retry: None,
    })
}

fn looks_like_markup_or_json(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed.starts_with('<')
        || (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
}

fn clean_provider_message(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || looks_like_markup_or_json(trimmed) {
        return None;
    }
    let redacted = redact_secrets(trimmed);
    // Collapse excessive internal whitespace/newlines while keeping readable sentences.
    let cleaned = redacted.trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn is_generic_server_message(message: &str) -> bool {
    let lower = message.trim().trim_end_matches('.').to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "internal server error"
            | "server error"
            | "service unavailable"
            | "bad request"
            | "bad gateway"
            | "gateway timeout"
            | "overloaded"
            | "busy"
            | "an internal error has occurred"
            | "the server had an error while processing your request"
    )
}

fn format_classified(
    provider: Option<CompletionProvider>,
    include_provider_prefix: bool,
    classified: &ClassifiedProviderError,
) -> Option<String> {
    if let Some(code) = classified.code.as_deref() {
        if let Some(message) = crate::chatgpt::usage_limit_message(code) {
            return Some(message.to_string());
        }
        if code_in(code, CURATED_PASSTHROUGH_CODES)
            && let Some(message) = classified
                .message
                .as_deref()
                .and_then(clean_provider_message)
        {
            return Some(message);
        }
        // Preserve Sprocket's curated rate-limit messages verbatim.
        if matches!(provider, None | Some(CompletionProvider::Spikonado))
            && (code.eq_ignore_ascii_case("rate_limit_exceeded")
                || code.eq_ignore_ascii_case("rate_limit_error"))
            && let Some(message) = classified
                .message
                .as_deref()
                .and_then(clean_provider_message)
        {
            return Some(message);
        }
    }

    let label = provider.map(CompletionProvider::label);
    let clean = classified
        .message
        .as_deref()
        .and_then(clean_provider_message);

    let with_prefix = |detail: &str| -> String {
        if !include_provider_prefix {
            return detail.to_string();
        }
        let Some(label) = label else {
            return detail.to_string();
        };
        if detail
            .to_ascii_lowercase()
            .contains(&label.to_ascii_lowercase())
        {
            detail.to_string()
        } else {
            format!("{label}: {detail}")
        }
    };

    let subject = label.unwrap_or("The model provider");
    let formatted = match classified.kind {
        ProviderErrorKind::Authentication => match clean {
            Some(detail) => {
                let base = with_prefix(&detail);
                if base.to_ascii_lowercase().contains("settings") {
                    base
                } else {
                    format!("{base} Update your credentials in Settings > Providers.")
                }
            }
            None => format!("{subject} rejected your credentials. Update them in Settings > Providers."),
        },
        ProviderErrorKind::Billing => match clean {
            Some(detail) => with_prefix(&detail),
            None => format!(
                "Your {subject} account has no remaining credits or reached its spend limit."
            ),
        },
        ProviderErrorKind::RateLimit => match clean {
            Some(detail) => with_prefix(&detail),
            None => format!(
                "{subject} rate limit reached. Try again shortly, or switch to another provider."
            ),
        },
        ProviderErrorKind::Permission => match clean {
            Some(detail) => with_prefix(&detail),
            None => format!("{subject} denied access to this model or region."),
        },
        ProviderErrorKind::ModelUnavailable => match clean {
            Some(detail) => with_prefix(&detail),
            None => format!(
                "This model is unavailable on {subject}. Try another model or provider."
            ),
        },
        ProviderErrorKind::ContextLength => match clean {
            Some(detail) => with_prefix(&detail),
            None => "This conversation exceeds the model's context limit. Start a new thread or reduce attachments.".to_string(),
        },
        ProviderErrorKind::ContentPolicy => match clean {
            Some(detail) => with_prefix(&detail),
            None => format!("{subject} blocked this request due to content policy."),
        },
        ProviderErrorKind::Unavailable => match clean {
            Some(detail) if !is_generic_server_message(&detail) => with_prefix(&detail),
            _ => format!(
                "{subject} is temporarily unavailable. Try again in a moment, or switch to another provider."
            ),
        },
        ProviderErrorKind::InvalidRequest => match clean {
            Some(detail) => with_prefix(&detail),
            None => format!("{subject} rejected the request."),
        },
    };
    Some(formatted)
}

pub(crate) fn user_facing_error(
    provider: Option<CompletionProvider>,
    include_provider_prefix: bool,
    error: anyhow::Error,
) -> anyhow::Error {
    if error.is::<FormattedProviderError>() || error.is::<crate::provider::ProviderFailures>() {
        return error;
    }
    let message = error.chain().find_map(|cause| {
        let response = crate::stream_recovery::provider_response(cause)?;
        let classified = classify_response(response)?;
        format_classified(provider, include_provider_prefix, &classified)
    });
    match message {
        Some(message) => error.context(FormattedProviderError(message)),
        None => error,
    }
}

#[derive(Debug)]
struct FormattedProviderError(String);

impl std::fmt::Display for FormattedProviderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests;
