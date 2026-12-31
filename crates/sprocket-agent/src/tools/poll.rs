use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use futures::FutureExt;
use rig::tool::ToolExecutionError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sprocket_workspace::WorkspaceCancellation;
use sprocket_workspace::async_tools::PollWindow;
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::async_tools::{
    YieldMode, default_yield_ms, is_default_yield_ms, poll_targets, yield_time_schema,
};
use super::commands::{PolledCommand, poll_command};
use super::context::{AgentToolContext, cancelled_error, tool_error, tool_failure};
use super::job::execute_serialized_tool_job;
use super::payments::{PolledCheckout, poll_checkout};
use super::pull_requests::{PolledPr, poll_pr};
use super::questions::{PolledQuestion, poll_question};
use super::subagents::{PolledThread, poll_subagent};

const ZERO_POLL_COOLDOWN: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub(crate) struct PollTool {
    pub(super) context: AgentToolContext,
    pub(super) questions: bool,
    pub(super) checkouts: bool,
    pub(super) zero_polls: Arc<Mutex<ZeroPollCooldown>>,
}

/// Zero-wait polls of the same targets, keyed by those targets.
#[derive(Debug, Default)]
pub(super) struct ZeroPollCooldown {
    last_success: HashMap<String, Instant>,
}

impl ZeroPollCooldown {
    /// Runs `read`, rejecting it while `targets` are on cooldown. Only a successful read starts
    /// the cooldown.
    async fn observe<T>(
        &mut self,
        targets: String,
        read: impl Future<Output = Result<T, ToolExecutionError>>,
    ) -> Result<T, ToolExecutionError> {
        let now = Instant::now();
        self.last_success
            .retain(|_, success| now.duration_since(*success) < ZERO_POLL_COOLDOWN);
        if let Some(success) = self.last_success.get(&targets) {
            let remaining = ZERO_POLL_COOLDOWN - now.duration_since(*success);
            let seconds = remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0);
            return Err(tool_failure(format!(
                "These targets were just polled. Check again after {seconds}s or use a higher `yieldTimeMs`."
            )));
        }
        let value = read.await?;
        self.last_success.insert(targets, Instant::now());
        Ok(value)
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PollArgs {
    /// Sessions returned by exec_cmd.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    commands: Vec<PolledCommand>,
    /// Descendant threads to observe.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    subagents: Vec<PolledThread>,
    /// PRs to watch for new checks, comments, or state.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pull_requests: Vec<PolledPr>,
    /// From ask_question or request_integration.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    questions: Vec<PolledQuestion>,
    /// From card_checkout. Used by $paying-at-checkout.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    checkouts: Vec<PolledCheckout>,
    #[serde(
        default = "default_yield_ms",
        skip_serializing_if = "is_default_yield_ms"
    )]
    #[schemars(default = "default_yield_ms")]
    yield_time_ms: u64,
}

impl PollTool {
    fn unavailable(&self) -> Vec<&'static str> {
        [("questions", self.questions), ("checkouts", self.checkouts)]
            .into_iter()
            .filter(|(_, offered)| !offered)
            .map(|(kind, _)| kind)
            .collect()
    }

    fn validate(&self, args: &PollArgs) -> Result<(), ToolExecutionError> {
        let requested = [
            ("commands", args.commands.len()),
            ("subagents", args.subagents.len()),
            ("pullRequests", args.pull_requests.len()),
            ("questions", args.questions.len()),
            ("checkouts", args.checkouts.len()),
        ];
        if requested.iter().all(|(_, count)| *count == 0) {
            return Err(tool_failure("Give at least one target to poll."));
        }
        let unavailable = self.unavailable();
        if let Some((kind, _)) = requested
            .iter()
            .find(|(kind, count)| *count > 0 && unavailable.contains(kind))
        {
            return Err(tool_failure(format!("This run cannot poll {kind}.")));
        }
        Ok(())
    }

    async fn poll_targets(
        &self,
        args: &PollArgs,
        window: &PollWindow,
        cancellation: &WorkspaceCancellation,
    ) -> Result<Value, ToolExecutionError> {
        let context = &self.context;
        let (commands, subagents, pull_requests, questions, checkouts) = tokio::try_join!(
            poll_targets(
                window,
                &args.commands,
                |command| json!({ "sessionId": command.session_id }),
                |command| poll_command(context, command, window, cancellation),
            ),
            poll_targets(
                window,
                &args.subagents,
                |thread| json!({ "threadId": thread.thread_id }),
                // Type-erased because the transcript download inside nests too deep for the
                // compiler's `Send` check.
                |thread| poll_subagent(context, thread, window, cancellation).boxed(),
            ),
            poll_targets(
                window,
                &args.pull_requests,
                |pr| json!({ "repository": pr.repository, "number": pr.number }),
                |pr| async move { poll_pr(pr, window).await.map_err(tool_error) },
            ),
            poll_targets(
                window,
                &args.questions,
                |question| json!({ "questionId": question.question_id }),
                |question| poll_question(context, question, window, cancellation),
            ),
            poll_targets(
                window,
                &args.checkouts,
                |checkout| json!({ "purchaseId": checkout.purchase_id }),
                |checkout| poll_checkout(context, checkout, window, cancellation),
            ),
        )?;
        Ok(Value::Object(
            [
                ("commands", commands),
                ("subagents", subagents),
                ("pullRequests", pull_requests),
                ("questions", questions),
                ("checkouts", checkouts),
            ]
            .into_iter()
            .filter(|(_, entries)| {
                entries
                    .as_array()
                    .is_some_and(|entries| !entries.is_empty())
            })
            .map(|(kind, entries)| (kind.to_string(), entries))
            .collect::<Map<_, _>>(),
        ))
    }
}

fn poll_parameters(max_yield_ms: u64, unavailable: &[&str]) -> Value {
    let mut schema = json!(schemars::schema_for!(PollArgs));
    schema["properties"]["yieldTimeMs"] = yield_time_schema(
        YieldMode::Poll,
        max_yield_ms,
        "Maximum time to wait for news before returning the tool call. Zero returns an immediate snapshot.",
    );
    let properties = schema["properties"].as_object_mut().unwrap();
    for kind in unavailable {
        properties.remove(*kind);
    }
    schema
}

impl rig::tool::Tool for PollTool {
    const NAME: &'static str = "poll";
    type Error = ToolExecutionError;
    type Args = PollArgs;
    type Output = Value;

    fn description(&self) -> String {
        "Wait on commands, subagents, PRs, questions, and checkouts together. Returns once any target has news or the wait ends."
            .to_string()
    }

    fn parameters(&self) -> Value {
        poll_parameters(self.context.max_yield_ms, &self.unavailable())
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        self.validate(&args)?;
        let context = &self.context;
        let yield_time_ms = YieldMode::Poll.normalize(args.yield_time_ms, context.max_yield_ms);
        let args = &args;
        let result =
            execute_serialized_tool_job(context, Self::NAME, args, |cancellation| async move {
                let window = &PollWindow::after_ms(yield_time_ms);
                let polled = async {
                    tokio::select! {
                        biased;
                        _ = cancellation.cancelled() => Err(cancelled_error()),
                        polled = self.poll_targets(args, window, &cancellation) => polled,
                    }
                };
                if !window.is_immediate() {
                    return polled.await;
                }
                let targets =
                    serde_json::to_string(args).map_err(|error| tool_error(error.into()))?;
                self.zero_polls.lock().await.observe(targets, polled).await
            })
            .await?;
        if let Some(commands) = result.get("commands") {
            context.command_cursors.record_output(commands, None);
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
