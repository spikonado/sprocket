use http::StatusCode;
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
