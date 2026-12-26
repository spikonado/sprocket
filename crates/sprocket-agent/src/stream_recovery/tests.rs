use super::*;

fn seed_input(recovery: &StreamRecovery) {
    *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
}

#[test]
fn rate_limit_retries_use_bounded_backoff_and_reset_after_success() {
    let http_error = ProviderError::from_http_response(
        http::StatusCode::TOO_MANY_REQUESTS,
        r#"{"error":{"code":"rate_limit_exceeded"}}"#,
    );
    let stream_error = ProviderError::from_provider_body(
        r#"{"type":"error","code":"rate_limit_exceeded","message":"Provider rate limit exceeded.","param":null,"sequence_number":0}"#,
    );
    for (error, provider) in [
        (http_error.clone(), CompletionProvider::Chatgpt),
        (http_error, CompletionProvider::Spikonado),
        (stream_error, CompletionProvider::Spikonado),
        (
            ProviderError::from_provider_body(
                r#"{"type":"error","error":{"type":"rate_limit_error","message":"Slow down"}}"#,
            ),
            CompletionProvider::Anthropic,
        ),
    ] {
        let error = PromptError::Provider(error);
        let mut recovery = StreamRecovery::default();
        for _ in 0..2 {
            for delay in [1, 2, 4] {
                seed_input(&recovery);
                assert_eq!(
                    recovery.resume(&error, provider).unwrap().2,
                    Duration::from_secs(delay),
                );
            }
            seed_input(&recovery);
            assert!(recovery.resume(&error, provider).is_none());
            assert!(recovery.take_input().is_some());
            recovery.reset();
        }
    }
}

#[test]
fn exhausted_plans_fail_without_a_retry() {
    for (provider, body) in [
        (
            CompletionProvider::Spikonado,
            r#"{"error":{"type":"rate_limit_error","code":"insufficient_quota","message":"Model usage limit reached."}}"#,
        ),
        (
            CompletionProvider::Spikonado,
            r#"{"error":{"type":"rate_limit_error","code":null,"message":"Your Sprocket usage limit has been reached. It resets in 1h."}}"#,
        ),
        (
            CompletionProvider::Openai,
            r#"{"error":{"type":"insufficient_quota","code":"insufficient_quota","message":"You exceeded your current quota."}}"#,
        ),
        (
            CompletionProvider::Opencode,
            r#"{"type":"error","error":{"type":"FreeUsageLimitError","message":"Rate limit exceeded. Please try again later."}}"#,
        ),
        (
            CompletionProvider::Google,
            r#"{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota.","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},{"retryDelay":"14s"}]}}"#,
        ),
    ] {
        let error = PromptError::Provider(ProviderError::from_http_response(
            http::StatusCode::TOO_MANY_REQUESTS,
            body,
        ));
        let mut recovery = StreamRecovery::default();
        seed_input(&recovery);
        assert!(recovery.resume(&error, provider).is_none(), "{body}");
    }
}

#[test]
fn rate_limit_retries_wait_as_long_as_the_provider_asks_up_to_a_minute() {
    const GEMINI: &str = r#"{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded.","details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel"}]},{"retryDelay":"41s"}]}}"#;
    const LIMITED: &str = r#"{"error":{"code":"rate_limit_exceeded","message":"Slow down"}}"#;
    type Headers = &'static [(&'static str, &'static str)];
    let cases: [(&str, Headers, Option<u64>); 5] = [
        (GEMINI, &[], Some(41)),
        (LIMITED, &[("retry-after", "30")], Some(30)),
        (LIMITED, &[("retry-after", "0")], Some(1)),
        (LIMITED, &[("retry-after", "3600")], None),
        (
            LIMITED,
            &[
                ("x-ratelimit-limit", "50"),
                ("x-ratelimit-remaining", "0"),
                ("x-ratelimit-reset", "3600"),
            ],
            None,
        ),
    ];
    for (body, headers, delay) in cases {
        let headers = headers
            .iter()
            .map(|(name, value)| {
                (
                    http::HeaderName::from_static(name),
                    http::HeaderValue::from_static(value),
                )
            })
            .collect();
        let error = ProviderError::ProviderResponse(
            rig::ProviderResponseError::new(http::StatusCode::TOO_MANY_REQUESTS, body)
                .with_headers(Some(headers)),
        );
        for error in [
            PromptError::Report(error.report()),
            PromptError::Provider(error),
        ] {
            let mut recovery = StreamRecovery::default();
            seed_input(&recovery);
            assert_eq!(
                recovery
                    .resume(&error, CompletionProvider::Openrouter)
                    .map(|(_, _, delay)| delay),
                delay.map(Duration::from_secs),
            );
        }
    }
}

#[test]
fn retries_truncation_and_transient_transport_failures_once_per_request() {
    let transport_error = || {
        ProviderError::from(rig::http_client::Error::transient(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "error decoding response body",
        )))
    };
    for error in [
        PromptError::Report(ProviderError::Truncated.report()),
        PromptError::Provider(transport_error()),
        PromptError::Provider(ProviderError::Relayed(Box::new(transport_error().report()))),
        PromptError::Report(transport_error().report()),
    ] {
        let mut recovery = StreamRecovery::default();
        seed_input(&recovery);
        assert_eq!(
            recovery
                .resume(&error, CompletionProvider::Openai)
                .unwrap()
                .2
                .as_secs(),
            1
        );
        seed_input(&recovery);
        assert!(
            recovery
                .resume(&error, CompletionProvider::Openai)
                .is_none()
        );
        assert!(recovery.take_input().is_some());
        recovery.reset();
        seed_input(&recovery);
        assert!(
            recovery
                .resume(&error, CompletionProvider::Openai)
                .is_some()
        );
    }
}

#[test]
fn unrecoverable_errors_preserve_the_saved_input() {
    let mut recovery = StreamRecovery::default();
    seed_input(&recovery);
    let cancelled = PromptError::cancelled(Vec::new(), "cancelled");
    assert!(
        recovery
            .resume(&cancelled, CompletionProvider::Openai)
            .is_none()
    );
    let rejected = PromptError::Provider(ProviderError::from_provider_body(
        r#"{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}"#,
    ));
    assert!(
        recovery
            .resume(&rejected, CompletionProvider::Openai)
            .is_none()
    );
    let permanent = ProviderError::from(rig::http_client::Error::permanent("invalid request"));
    for error in [
        PromptError::Report(permanent.report()),
        PromptError::Provider(permanent),
    ] {
        assert!(
            recovery
                .resume(&error, CompletionProvider::Openai)
                .is_none()
        );
    }
    let mut non_retryable_timeout = ProviderError::Stalled(Duration::from_secs(300)).report();
    non_retryable_timeout.retryable = false;
    assert!(
        recovery
            .resume(
                &PromptError::Report(non_retryable_timeout),
                CompletionProvider::Openai
            )
            .is_none()
    );
    assert!(
        recovery
            .resume(
                &PromptError::Provider(ProviderError::Truncated),
                CompletionProvider::Openai
            )
            .is_some()
    );
}

#[test]
fn stream_timeouts_share_the_single_request_retry() {
    let gateway_timeout = || {
        ProviderError::from_provider_body(
            r#"{"type":"response.failed","response":{"status":"failed","error":{"code":"gateway_stream_timeout","message":"Stream exceeded maximum duration before function timeout"}}}"#,
        )
    };
    let stalled = || ProviderError::Stalled(Duration::from_secs(300));
    for error in [
        PromptError::Provider(gateway_timeout()),
        PromptError::Report(gateway_timeout().report()),
        PromptError::Provider(stalled()),
        PromptError::Provider(ProviderError::Relayed(Box::new(stalled().report()))),
        PromptError::Report(stalled().report()),
    ] {
        let mut recovery = StreamRecovery::default();
        seed_input(&recovery);
        assert!(
            recovery
                .resume(&error, CompletionProvider::Openai)
                .is_some()
        );
        seed_input(&recovery);
        assert!(
            recovery
                .resume(&error, CompletionProvider::Openai)
                .is_none()
        );
        assert!(
            recovery
                .resume(
                    &PromptError::Provider(ProviderError::Truncated),
                    CompletionProvider::Openai
                )
                .is_none()
        );
    }
}

#[test]
fn retries_server_failures_and_empty_error_events() {
    const OVERLOADED: &str = r#"{"type":"response.failed","response":{"status":"failed","error":{"type":"server_error","message":"Overloaded"}}}"#;
    const EMPTY_ERROR: &str =
        r#"{"type":"error","message":"{}","code":null,"param":null,"sequence_number":0}"#;
    const TRANSPORT_ERROR: &str = r#"{"type":"error","message":"The model provider could not be reached.","code":"transport_error","param":null,"sequence_number":0}"#;
    fn status(status: http::StatusCode, body: &str) -> ProviderError {
        ProviderError::ProviderResponse(rig::ProviderResponseError::new(status, body))
    }
    let cases: [(fn() -> ProviderError, bool); 7] = [
        (|| ProviderError::from_provider_body(OVERLOADED), true),
        (
            || status(http::StatusCode::SERVICE_UNAVAILABLE, "busy"),
            true,
        ),
        (|| ProviderError::from_provider_body(EMPTY_ERROR), true),
        (|| status(http::StatusCode::OK, EMPTY_ERROR), true),
        (|| ProviderError::from_provider_body(TRANSPORT_ERROR), true),
        (|| status(http::StatusCode::OK, TRANSPORT_ERROR), true),
        (
            || ProviderError::from_provider_body(r#"{"type":"error","message":"Invalid request"}"#),
            false,
        ),
    ];
    for (error, retried) in cases {
        for error in [
            PromptError::Provider(error()),
            PromptError::Report(error().report()),
        ] {
            let mut recovery = StreamRecovery::default();
            seed_input(&recovery);
            assert_eq!(
                recovery
                    .resume(&error, CompletionProvider::Openai)
                    .is_some(),
                retried
            );
        }
    }
}
