use std::sync::{Arc, Mutex};
use std::time::Duration;

use rig::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, HookContext, StepEventKind,
};
use rig::completion::{Message, PromptError};
use rig::error::ErrorKind;
use rig::{ErrorReport, ProviderError};

const GATEWAY_STREAM_TIMEOUT_CODE: &str = "gateway_stream_timeout";

type HistoryAndPrompt = (Vec<Message>, Message);

#[derive(Clone, Default)]
pub(crate) struct CompletionInput(Arc<Mutex<Option<HistoryAndPrompt>>>);

impl CompletionInput {
    fn take(&self) -> Option<HistoryAndPrompt> {
        self.0.lock().ok()?.take()
    }
}

#[derive(Default)]
pub(crate) struct StreamRecovery {
    input: CompletionInput,
    retried: bool,
}

fn is_truncation(error: &PromptError) -> bool {
    match error {
        PromptError::Provider(ProviderError::Truncated) => true,
        PromptError::Report(report) => {
            // Rig relays a handler's failure as its report.
            let expected = ProviderError::Truncated.report();
            report.kind == expected.kind && report.retryable && report.message == expected.message
        }
        _ => false,
    }
}

fn is_retryable_kind(error: &PromptError, kind: ErrorKind) -> bool {
    match error {
        PromptError::Provider(error) => error.kind() == kind && error.is_retryable(),
        PromptError::Report(report) => report.kind == kind && report.retryable,
        _ => false,
    }
}

fn is_stream_timeout(error: &PromptError) -> bool {
    provider_error_code(error).as_deref() == Some(GATEWAY_STREAM_TIMEOUT_CODE)
        || is_retryable_kind(error, ErrorKind::Timeout)
}

/// Rate limits are left to provider fallback, which can serve the turn sooner.
fn is_transient_server_failure(error: &PromptError) -> bool {
    let Some(response) = provider_response(error) else {
        return false;
    };
    crate::provider_error::is_transient_server_failure(response)
}

pub(crate) fn provider_error_code(error: &(dyn std::error::Error + 'static)) -> Option<String> {
    provider_response(error)?.machine_code()
}

pub(crate) fn provider_response<'a>(
    error: &'a (dyn std::error::Error + 'static),
) -> Option<&'a rig::ProviderResponseError> {
    if let Some(error) = error.downcast_ref::<PromptError>() {
        match error {
            PromptError::Provider(error) => error.provider_response(),
            PromptError::Report(report) => report.provider_response.as_ref(),
            _ => None,
        }
    } else if let Some(error) = error.downcast_ref::<ProviderError>() {
        error.provider_response()
    } else {
        error
            .downcast_ref::<ErrorReport>()?
            .provider_response
            .as_ref()
    }
}

pub(crate) fn is_provider_failure(error: &PromptError) -> bool {
    match error {
        PromptError::Provider(_) => true,
        PromptError::Report(report) => is_provider_kind(&report.kind),
        _ => false,
    }
}

fn is_provider_kind(kind: &ErrorKind) -> bool {
    matches!(
        kind,
        ErrorKind::Http
            | ErrorKind::Request
            | ErrorKind::Response
            | ErrorKind::Provider
            | ErrorKind::ProviderResponse
            | ErrorKind::Timeout
    )
}

impl StreamRecovery {
    pub(crate) fn hook(&self) -> CompletionInput {
        self.input.clone()
    }

    pub(crate) fn take_input(&self) -> Option<HistoryAndPrompt> {
        self.input.take()
    }

    pub(crate) fn reset(&mut self) {
        self.retried = false;
    }

    pub(crate) fn resume(
        &mut self,
        error: &PromptError,
    ) -> Option<(Vec<Message>, Message, Duration)> {
        let recoverable = is_stream_timeout(error)
            || is_truncation(error)
            || is_retryable_kind(error, ErrorKind::Http)
            || is_transient_server_failure(error);
        if !recoverable || self.retried {
            return None;
        }
        let (history, prompt) = self.input.take()?;
        self.retried = true;
        Some((history, prompt, Duration::from_secs(1)))
    }
}

impl AgentHook for CompletionInput {
    fn observes(&self, _kind: StepEventKind) -> bool {
        false
    }

    async fn on_completion_call(
        &self,
        _context: &HookContext,
        event: CompletionCallEvent<'_>,
    ) -> CompletionCallAction {
        match self.0.lock() {
            Ok(mut input) => {
                let history = event.history.iter().map(|message| (**message).clone());
                *input = Some((history.collect(), event.prompt.clone()));
                CompletionCallAction::Continue
            }
            Err(_) => CompletionCallAction::stop("Stream recovery state is unavailable."),
        }
    }
}

#[cfg(test)]
mod tests;
