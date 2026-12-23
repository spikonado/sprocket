use std::sync::Arc;

use rig::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, HookContext, RequestPatch, StepEventKind,
};
use rig::completion::Message;
use rig::message::{ToolResultContent, UserContent};

use crate::types::CompletionProvider;

const OMITTED_IMAGE: &str = "[Image omitted to stay under the provider's image limit.]";

/// Providers reject a whole request past these image counts, and every later request in the
/// thread carries the same history.
fn max_request_images(provider: CompletionProvider, vendor: &str) -> Option<usize> {
    match (provider, vendor) {
        (CompletionProvider::Azure, "openai") | (CompletionProvider::Muse, _) => Some(50),
        (_, "anthropic") => Some(100),
        _ => None,
    }
}

#[derive(Clone, Copy)]
pub(crate) struct ImageLimit(Option<usize>);

impl ImageLimit {
    pub(crate) fn new(provider: CompletionProvider, vendor: &str) -> Self {
        Self(max_request_images(provider, vendor))
    }
}

/// Omits the oldest history images in steps of half the limit, so the omitted prefix, and with
/// it the provider's prompt cache, stays put until the next step.
fn capped_history(history: &[Arc<Message>], prompt: &Message, max: usize) -> Option<Vec<Message>> {
    let history_images: usize = history.iter().map(|message| message.images().count()).sum();
    let excess = (history_images + prompt.images().count()).checked_sub(max)?;
    if excess == 0 {
        return None;
    }
    let step = (max / 2).max(1);
    let mut to_omit = excess
        .div_ceil(step)
        .saturating_mul(step)
        .min(history_images);
    let mut capped: Vec<Message> = history.iter().map(|message| (**message).clone()).collect();
    for message in &mut capped {
        if to_omit == 0 {
            break;
        }
        if let Message::User { content } = message {
            omit_images(content, &mut to_omit);
        }
    }
    Some(capped)
}

fn omit_images(content: &mut [UserContent], to_omit: &mut usize) {
    for item in content {
        match item {
            UserContent::Image(_) if *to_omit > 0 => {
                *item = UserContent::text(OMITTED_IMAGE);
                *to_omit -= 1;
            }
            UserContent::ToolResult(result) => {
                for part in &mut result.content {
                    if *to_omit > 0 && matches!(part, ToolResultContent::Image(_)) {
                        *part = ToolResultContent::text(OMITTED_IMAGE);
                        *to_omit -= 1;
                    }
                }
            }
            _ => {}
        }
    }
}

impl AgentHook for ImageLimit {
    fn observes(&self, _kind: StepEventKind) -> bool {
        false
    }

    async fn on_completion_call(
        &self,
        _context: &HookContext,
        event: CompletionCallEvent<'_>,
    ) -> CompletionCallAction {
        match self
            .0
            .and_then(|max| capped_history(event.history, event.prompt, max))
        {
            Some(history) => CompletionCallAction::patch(RequestPatch::new().history(history)),
            None => CompletionCallAction::Continue,
        }
    }
}

#[cfg(test)]
mod tests;
