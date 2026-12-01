use super::*;

#[test]
fn recovery_is_bounded_across_calls_and_accepts_relayed_truncation() {
    let mut recovery = StreamRecovery::default();
    let error = PromptError::Report(ProviderError::Truncated.report());
    for seconds in [1, 2, 4] {
        *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
        assert_eq!(recovery.resume(&error).unwrap().2.as_secs(), seconds);
    }
    *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
    assert!(recovery.resume(&error).is_none());
}

#[test]
fn unrecoverable_errors_preserve_the_saved_input() {
    let mut recovery = StreamRecovery::default();
    *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
    let cancelled = PromptError::cancelled(Vec::new(), "cancelled");
    assert!(recovery.resume(&cancelled).is_none());
    let rejected = PromptError::Provider(ProviderError::from_provider_body(
        r#"{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}"#,
    ));
    assert!(recovery.resume(&rejected).is_none());
    let mut non_retryable_timeout = ProviderError::Stalled(Duration::from_secs(300)).report();
    non_retryable_timeout.retryable = false;
    assert!(
        recovery
            .resume(&PromptError::Report(non_retryable_timeout))
            .is_none()
    );
    assert!(
        recovery
            .resume(&PromptError::Provider(ProviderError::Truncated))
            .is_some()
    );
}

#[test]
fn retries_one_stream_timeout_per_run() {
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
        *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
        assert!(recovery.resume(&error).is_some());
        *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
        assert!(recovery.resume(&error).is_none());
        assert!(
            recovery
                .resume(&PromptError::Provider(ProviderError::Truncated))
                .is_some()
        );
    }
}

#[test]
fn retries_server_failures_and_empty_error_events() {
    const OVERLOADED: &str = r#"{"type":"response.failed","response":{"status":"failed","error":{"type":"server_error","message":"Overloaded"}}}"#;
    const EMPTY_ERROR: &str =
        r#"{"type":"error","message":"{}","code":null,"param":null,"sequence_number":0}"#;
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
        (
            || status(http::StatusCode::TOO_MANY_REQUESTS, OVERLOADED),
            false,
        ),
        (
            || {
                ProviderError::from_provider_body(
                    r#"{"error":{"type":"rate_limit_error","message":"Slow down"}}"#,
                )
            },
            false,
        ),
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
            *recovery.input.0.lock().unwrap() = Some((vec![], Message::user("continue")));
            assert_eq!(recovery.resume(&error).is_some(), retried);
        }
    }
}
