use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use convex::Value;
use futures::{Stream, StreamExt};
use hmac::{Hmac, KeyInit, Mac};
use rig::tool::ToolExecutionError;
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sprocket_convex::RunStatus;
use sprocket_workspace::WorkspaceCancellation;
use sprocket_workspace::async_tools::{PollWindow, ZeroPollCooldown};
use tokio::sync::Mutex;
use tokio::time::{sleep, timeout};

use super::async_tools::{
    YieldMode, default_yield_ms, is_default_yield_ms, poll_targets, yield_time_schema,
};
use super::context::{AgentToolContext, cancelled_error, cancelled_read, tool_error, tool_failure};
use super::job::execute_tool_job_with_id;
use crate::catalog::{ModelCatalog, SubagentModelChoice, model_catalog};
use crate::convex::{MutationFailure, RuntimeClient};
use crate::run_settings::{ModelSettings, SettingsOverrides, resolve_settings};
use crate::secret_redaction::redact_secrets;
use crate::subagents::{
    CreateSubagentRunResponse, SharedSubagentLauncher, SubagentControlResponse,
    SubagentLaunchRequest, SubagentMonitorInfo, SubagentThreadSnapshot,
};
use crate::submission::{SUBMISSION_ATTEMPT_TIMEOUT, submission_is_waiting, wait_until_ready};
use crate::types::CompletionProvider;

const CREATE_OR_SEND: &str = "subagents:createOrSend";
const RECOVER_SUBMISSION: &str = "subagents:recoverSubmission";
const SNAPSHOT: &str = "subagents:snapshot";
const MONITOR_INFO: &str = "subagents:threadMonitorInfo";
const ACTIVITY: &str = "subagents:threadActivity";
const CONTROL: &str = "subagents:control";

const CONTROL_MAX_ATTEMPTS: usize = 3;
const CONTROL_INITIAL_RETRY_DELAY: Duration = Duration::from_millis(250);

#[derive(Clone)]
pub(crate) struct SpawnSubagentTool {
    pub(super) context: AgentToolContext,
}

#[derive(Clone)]
pub(crate) struct ControlSubagentTool {
    pub(super) context: AgentToolContext,
}

#[derive(Clone)]
pub(crate) struct PollSubagentTool {
    pub(super) context: AgentToolContext,
}

#[derive(Clone, Default)]
pub(super) struct SubagentPolls {
    threads: Arc<Mutex<HashMap<String, Arc<Mutex<ZeroPollCooldown>>>>>,
}

impl SubagentPolls {
    async fn observe_pending<F, Fut, R, Read>(
        &self,
        thread_id: &str,
        fetch: F,
        read: R,
    ) -> Result<serde_json::Value, ToolExecutionError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<SubagentMonitorInfo, ToolExecutionError>>,
        R: FnOnce(SubagentMonitorInfo) -> Read,
        Read: Future<Output = Result<serde_json::Value, ToolExecutionError>>,
    {
        let poll = self
            .threads
            .lock()
            .await
            .entry(thread_id.to_string())
            .or_default()
            .clone();
        let mut cooldown = poll.lock().await;
        let info = fetch().await?;
        cooldown
            .observe(
                info.active,
                |error| tool_failure(error.message("Subagent is still active.")),
                read(info),
            )
            .await
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct SpawnSubagentArgs {
    pub(crate) prompt: String,
    pub(crate) model: String,
    pub(crate) reasoning: String,
    #[serde(rename = "serviceTier")]
    pub(crate) service_tier: String,
    /// Maximum time to wait for completion before returning the tool call.
    #[serde(
        rename = "yieldTimeMs",
        default = "default_yield_ms",
        skip_serializing_if = "is_default_yield_ms"
    )]
    #[schemars(default = "default_yield_ms")]
    pub(crate) yield_time_ms: u64,
    /// Maximum execution runtime. Without a limit, the subagent runs until it completes or is stopped.
    #[serde(rename = "timeoutMs", default, skip_serializing_if = "Option::is_none")]
    pub(crate) timeout_ms: Option<u64>,
}

struct SubagentRequest {
    prompt: String,
    overrides: SettingsOverrides,
    yield_time_ms: u64,
    timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct PollSubagentArgs {
    /// Descendant threads to observe.
    #[schemars(length(min = 1))]
    pub(crate) threads: Vec<PolledThread>,
    /// Maximum time to wait for completion before returning the tool call. Zero returns an immediate status/output snapshot.
    #[serde(
        rename = "yieldTimeMs",
        default = "default_yield_ms",
        skip_serializing_if = "is_default_yield_ms"
    )]
    #[schemars(default = "default_yield_ms")]
    pub(crate) yield_time_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct PolledThread {
    #[serde(rename = "threadId")]
    pub(crate) thread_id: String,
    /// nextCursor from this thread's previous poll.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) cursor: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SubagentControlAction {
    Send,
    Stop,
    AnswerQuestion,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ControlSubagentArgs {
    /// Descendant thread to control.
    #[serde(rename = "threadId")]
    pub(crate) thread_id: String,
    pub(crate) action: SubagentControlAction,
    /// Follow-up prompt for send. Stop the current run or wait for it to finish before sending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) reasoning: Option<String>,
    #[serde(
        rename = "serviceTier",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) service_tier: Option<String>,
    /// Maximum execution runtime for send. Without a limit, the subagent runs until it completes or is stopped.
    #[serde(rename = "timeoutMs", default, skip_serializing_if = "Option::is_none")]
    pub(crate) timeout_ms: Option<u64>,
    #[serde(
        rename = "questionId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) question_id: Option<String>,
    #[serde(rename = "optionId", default, skip_serializing_if = "Option::is_none")]
    pub(crate) option_id: Option<String>,
    /// Free-text answer or annotation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) text: Option<String>,
    /// Maximum time to wait for completion before returning the tool call.
    #[serde(
        rename = "yieldTimeMs",
        default = "default_yield_ms",
        skip_serializing_if = "is_default_yield_ms"
    )]
    #[schemars(default = "default_yield_ms")]
    pub(crate) yield_time_ms: u64,
}

const SETTINGS_FIELDS: [&str; 3] = ["model", "reasoning", "serviceTier"];

fn set_model_choices(schema: &mut serde_json::Value, choices: &[SubagentModelChoice]) {
    let mut reasoning_efforts: Vec<&str> = Vec::new();
    for effort in choices.iter().flat_map(|choice| &choice.reasoning_efforts) {
        if !reasoning_efforts.contains(&effort.as_str()) {
            reasoning_efforts.push(effort);
        }
    }
    let model_ids: Vec<&str> = choices.iter().map(|choice| choice.id.as_str()).collect();
    if !model_ids.is_empty() {
        schema["properties"]["model"] = json!({ "type": "string", "enum": model_ids });
    }
    if !reasoning_efforts.is_empty() {
        schema["properties"]["reasoning"] = json!({ "type": "string", "enum": reasoning_efforts });
    }
}

/// One branch per model, so unsupported reasoning levels and service tiers fail validation.
fn model_settings_branches(choices: &[SubagentModelChoice]) -> Vec<serde_json::Value> {
    choices
        .iter()
        .map(|choice| {
            json!({
                "properties": {
                    "model": { "const": choice.id },
                    "reasoning": { "enum": choice.reasoning_efforts },
                    "serviceTier": { "enum": choice.service_tiers },
                },
                "required": SETTINGS_FIELDS,
            })
        })
        .collect()
}

fn spawn_subagent_parameters(
    max_yield_ms: u64,
    choices: &[SubagentModelChoice],
) -> serde_json::Value {
    let mut schema = json!(schemars::schema_for!(SpawnSubagentArgs));
    set_model_choices(&mut schema, choices);
    let branches = model_settings_branches(choices);
    if !branches.is_empty() {
        schema["anyOf"] = json!(branches);
    }
    schema["properties"]["yieldTimeMs"] = yield_time_schema(
        YieldMode::Action,
        max_yield_ms,
        "Maximum time to wait for completion before returning the tool call.",
    );
    schema
}

fn poll_subagent_parameters(max_yield_ms: u64) -> serde_json::Value {
    let mut schema = json!(schemars::schema_for!(PollSubagentArgs));
    schema["properties"]["yieldTimeMs"] = yield_time_schema(
        YieldMode::Poll,
        max_yield_ms,
        "Maximum time to wait for completion before returning the tool call. Zero returns an immediate status/output snapshot.",
    );
    schema
}

fn control_subagent_parameters(
    max_yield_ms: u64,
    choices: &[SubagentModelChoice],
) -> serde_json::Value {
    let mut schema = json!(schemars::schema_for!(ControlSubagentArgs));
    set_model_choices(&mut schema, choices);
    schema["properties"]["action"] = json!({
        "type": "string",
        "enum": ["send", "stop", "answer_question"]
    });
    if let Some(definitions) = schema["$defs"].as_object_mut() {
        definitions.remove("SubagentControlAction");
    }
    schema["properties"]["yieldTimeMs"] = yield_time_schema(
        YieldMode::Action,
        max_yield_ms,
        "Maximum time to wait for completion before returning the tool call.",
    );
    let mut settings = model_settings_branches(choices);
    settings.push(json!({
        "not": { "anyOf": SETTINGS_FIELDS.map(|field| json!({ "required": [field] })) }
    }));
    schema["allOf"] = json!([
        {
            "anyOf": [
                { "properties": { "action": { "enum": ["send"] } }, "required": ["prompt"] },
                { "properties": { "action": { "enum": ["stop"] } } },
                {
                    "properties": { "action": { "enum": ["answer_question"] } },
                    "required": ["questionId"],
                    "anyOf": [{ "required": ["optionId"] }, { "required": ["text"] }]
                }
            ]
        },
        { "anyOf": settings }
    ]);
    schema
}

fn prepare_subagent_prompt(prompt: &str) -> Result<&str, ToolExecutionError> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err(tool_failure(
            "prompt is required when creating or prompting a subagent",
        ));
    }
    Ok(prompt)
}

fn validate_control(args: &ControlSubagentArgs) -> Result<(), ToolExecutionError> {
    if args.thread_id.trim().is_empty() {
        return Err(tool_failure("threadId cannot be empty"));
    }
    if !matches!(args.action, SubagentControlAction::Send)
        && (args.prompt.is_some()
            || args.model.is_some()
            || args.reasoning.is_some()
            || args.service_tier.is_some()
            || args.timeout_ms.is_some())
    {
        return Err(tool_failure(
            "prompt, model, reasoning, serviceTier, and timeoutMs require send",
        ));
    }
    if !matches!(args.action, SubagentControlAction::AnswerQuestion)
        && (args.question_id.is_some() || args.option_id.is_some() || args.text.is_some())
    {
        return Err(tool_failure(
            "questionId, optionId, and text require answer_question",
        ));
    }
    match args.action {
        SubagentControlAction::Send => {
            prepare_subagent_prompt(args.prompt.as_deref().unwrap_or_default())?;
        }
        SubagentControlAction::Stop => {}
        SubagentControlAction::AnswerQuestion => {
            if args
                .question_id
                .as_deref()
                .unwrap_or_default()
                .trim()
                .is_empty()
            {
                return Err(tool_failure("questionId is required for answer_question"));
            }
            if args
                .option_id
                .as_deref()
                .unwrap_or_default()
                .trim()
                .is_empty()
                && args.text.as_deref().unwrap_or_default().trim().is_empty()
            {
                return Err(tool_failure(
                    "answer_question requires an optionId or a text answer",
                ));
            }
        }
    }
    Ok(())
}

impl rig::tool::Tool for SpawnSubagentTool {
    const NAME: &'static str = "spawn_subagent";
    type Error = ToolExecutionError;
    type Args = SpawnSubagentArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Create a new subagent. Use control_subagent to send a follow-up to an existing subagent."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        spawn_subagent_parameters(self.context.max_yield_ms, &self.context.subagent_models)
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let payload = serde_json::to_value(&args).map_err(|e| tool_error(e.into()))?;
        let request = SubagentRequest {
            prompt: prepare_subagent_prompt(&args.prompt)?.to_string(),
            overrides: SettingsOverrides {
                model: Some(args.model),
                reasoning: Some(args.reasoning),
                service_tier: Some(args.service_tier),
            },
            yield_time_ms: args.yield_time_ms,
            timeout_ms: args.timeout_ms,
        };
        execute_tool_job_with_id(
            &self.context,
            Self::NAME,
            payload,
            |cancellation, job_id| run_subagent(&self.context, request, None, job_id, cancellation),
        )
        .await
    }
}

fn child_credentials(context: &AgentToolContext, job_id: &str) -> (String, String) {
    (
        format!("subagent:{}:{job_id}", context.run_id),
        derive_child_execution_secret(context.runtime.execution_secret(), job_id),
    )
}

fn derive_child_execution_secret(caller_execution_secret: &str, job_id: &str) -> String {
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(caller_execution_secret.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(b"sprocket-subagent-secret-v1");
    mac.update(&(job_id.len() as u64).to_le_bytes());
    mac.update(job_id.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

async fn submit_or_recover<T>(
    submit: impl Future<Output = Result<T, MutationFailure>>,
    recover: impl Future<Output = anyhow::Result<Option<T>>>,
) -> anyhow::Result<T> {
    let error = match timeout(SUBMISSION_ATTEMPT_TIMEOUT, submit).await {
        Ok(Ok(created)) => return Ok(created),
        Ok(Err(MutationFailure::Functional(error))) => return Err(error),
        Ok(Err(MutationFailure::Transport(error))) => error,
        Err(_) => anyhow::anyhow!("timed out submitting subagent run"),
    };
    recover
        .await
        .map_err(|recovery_error| {
            recovery_error.context(format!(
                "failed to reconcile subagent submission after {error:#}"
            ))
        })?
        .ok_or(error)
}

async fn submit_child(
    context: &AgentToolContext,
    mut fields: BTreeMap<String, Value>,
    thread_id: Option<&str>,
    cancellation: &WorkspaceCancellation,
    submission_id: &str,
    child_execution_secret: &str,
) -> Result<CreateSubagentRunResponse, ToolExecutionError> {
    fields.extend(submission_fields(submission_id, child_execution_secret));
    fields.insert("deferPrompt".to_string(), Value::Boolean(true));
    loop {
        let result = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(cancelled_error()),
            result = submit_or_recover(
                context
                    .runtime
                    .mutation_checked(CREATE_OR_SEND, subagent_args(context, fields.clone())),
                recover_submission(context, submission_id, child_execution_secret),
            ) => result,
        };
        match result {
            Ok(created) => return Ok(created),
            Err(error) => {
                let Some(thread_id) = thread_id.filter(|_| submission_is_waiting(&error)) else {
                    return Err(tool_error(error));
                };
                wait_until_ready(cancellation, || async {
                    context
                        .runtime
                        .mutation_json(
                            "subagents:prepareSubmission",
                            thread_args(context, thread_id),
                        )
                        .await
                })
                .await
                .map_err(tool_error)?;
            }
        }
    }
}

async fn run_subagent(
    context: &AgentToolContext,
    request: SubagentRequest,
    thread_id: Option<String>,
    job_id: String,
    cancellation: WorkspaceCancellation,
) -> Result<serde_json::Value, ToolExecutionError> {
    let launcher = require_launcher(context)?;
    let (submission_id, child_execution_secret) = child_credentials(context, &job_id);
    let recovered = cancelled_read(&cancellation, async {
        recover_submission(context, &submission_id, &child_execution_secret)
            .await
            .map_err(tool_error)
    })
    .await?;
    let created = if let Some(created) = recovered {
        created
    } else {
        let resolved = cancelled_read(&cancellation, async {
            resolve_child_settings(context, thread_id.as_deref(), &request.overrides).await
        })
        .await?;

        let mut fields = BTreeMap::new();
        if let Some(thread_id) = &thread_id {
            fields.insert("threadId".to_string(), thread_id.clone().into());
        }
        fields.insert("prompt".to_string(), redact_secrets(&request.prompt).into());
        fields.insert("model".to_string(), resolved.model.clone().into());
        fields.insert("reasoning".to_string(), resolved.reasoning.clone().into());
        fields.insert("serviceTier".to_string(), resolved.service_tier.into());
        fields.insert(
            "completionProvider".to_string(),
            resolved.provider.as_str().into(),
        );
        if let Some(timeout_ms) = request.timeout_ms {
            fields.insert("timeoutMs".to_string(), Value::Float64(timeout_ms as f64));
        }
        submit_child(
            context,
            fields,
            thread_id.as_deref(),
            &cancellation,
            &submission_id,
            &child_execution_secret,
        )
        .await?
    };

    if created.status == RunStatus::Queued {
        launch_queued_child(
            launcher,
            context,
            &created,
            &request.prompt,
            &submission_id,
            &child_execution_secret,
        )
        .await?;
    }

    let mut result = action_settlement_result(
        context,
        &created.thread_id,
        Some(&created.run_id),
        YieldMode::Action.normalize(request.yield_time_ms, context.max_yield_ms),
        &cancellation,
    )
    .await?;
    result["threadId"] = json!(created.thread_id);
    result["settings"] =
        serde_json::to_value(&created.settings).map_err(|e| tool_error(e.into()))?;
    Ok(result)
}

async fn launch_queued_child(
    launcher: &SharedSubagentLauncher,
    context: &AgentToolContext,
    created: &CreateSubagentRunResponse,
    prompt: &str,
    submission_id: &str,
    child_execution_secret: &str,
) -> Result<(), ToolExecutionError> {
    let launched = launcher
        .launch(SubagentLaunchRequest {
            user_id: context.user_id.clone(),
            thread_id: created.thread_id.clone(),
            submission_id: submission_id.to_string(),
            execution_secret: child_execution_secret.to_string(),
            prompt: prompt.to_string(),
            workspace_path: context.workspace_root.to_string_lossy().into_owned(),
            selected_model: created.settings.model.clone(),
            completion_provider: created.settings.completion_provider,
            reasoning_effort: created.settings.reasoning.clone(),
            service_tier: created.settings.service_tier.clone(),
            continuation_of_run_id: created.continuation_of_run_id.clone(),
            client: context.client.clone(),
            posthog_session_id: context.posthog_session_id.clone(),
        })
        .await;
    if let Err(error) = launched {
        let message = format!("Failed to launch subagent: {error:#}");
        context
            .runtime
            .with_execution_secret(child_execution_secret.to_string())
            .finalize_queued_run(&created.run_id, RunStatus::Failed, Some(&message))
            .await
            .map_err(tool_error)?;
        return Err(tool_error(error));
    }
    Ok(())
}

impl rig::tool::Tool for PollSubagentTool {
    const NAME: &'static str = "poll_subagent";
    type Error = ToolExecutionError;
    type Args = PollSubagentArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Read subagents' status and their prompts, replies, and patches. Returns once any of them settles or the wait ends."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        poll_subagent_parameters(self.context.max_yield_ms)
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let payload = serde_json::to_value(&args).map_err(|e| tool_error(e.into()))?;
        execute_tool_job_with_id(
            &self.context,
            Self::NAME,
            payload,
            |cancellation, _job_id| {
                let tool = self.clone();
                async move { tool.run(args, cancellation).await }
            },
        )
        .await
    }
}

impl PollSubagentTool {
    async fn run(
        &self,
        args: PollSubagentArgs,
        cancellation: WorkspaceCancellation,
    ) -> Result<serde_json::Value, ToolExecutionError> {
        let window = &PollWindow::after_ms(
            YieldMode::Poll.normalize(args.yield_time_ms, self.context.max_yield_ms),
        );
        poll_targets(
            window,
            &args.threads,
            |thread| json!({ "threadId": thread.thread_id }),
            |thread| self.poll_thread(thread, window, &cancellation),
        )
        .await
    }

    async fn poll_thread(
        &self,
        thread: &PolledThread,
        window: &PollWindow,
        cancellation: &WorkspaceCancellation,
    ) -> Result<serde_json::Value, ToolExecutionError> {
        let thread_id = &thread.thread_id;
        if thread_id.trim().is_empty() {
            return Err(tool_failure("threadId cannot be empty"));
        }
        let cursor = thread.cursor.as_deref();
        cancelled_read(cancellation, async {
            if window.is_immediate() {
                return self
                    .context
                    .subagent_polls
                    .observe_pending(
                        thread_id,
                        || fetch_monitor_info(&self.context, thread_id, None),
                        |info| read_transcript_snapshot(&self.context, info, cursor, None),
                    )
                    .await;
            }
            let info = wait_for_settlement(&self.context, thread_id, window, cancellation).await?;
            read_transcript_snapshot(&self.context, info, cursor, None).await
        })
        .await
    }
}

impl rig::tool::Tool for ControlSubagentTool {
    const NAME: &'static str = "control_subagent";
    type Error = ToolExecutionError;
    type Args = ControlSubagentArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Send a follow-up, stop a subagent and its entire descendant tree, or answer a question on an existing subagent."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        control_subagent_parameters(self.context.max_yield_ms, &self.context.subagent_models)
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        validate_control(&args)?;
        let payload = serde_json::to_value(&args).map_err(|e| tool_error(e.into()))?;
        execute_tool_job_with_id(
            &self.context,
            Self::NAME,
            payload,
            |cancellation, job_id| self.control(args, job_id, cancellation),
        )
        .await
    }
}

enum AnswerContinuation {
    Recovered(CreateSubagentRunResponse),
    Ready(ModelSettings),
    Unavailable(ToolExecutionError),
}

impl ControlSubagentTool {
    async fn control(
        &self,
        args: ControlSubagentArgs,
        job_id: String,
        cancellation: WorkspaceCancellation,
    ) -> Result<serde_json::Value, ToolExecutionError> {
        if matches!(args.action, SubagentControlAction::Send) {
            return run_subagent(
                &self.context,
                SubagentRequest {
                    prompt: prepare_subagent_prompt(args.prompt.as_deref().unwrap_or_default())?
                        .to_string(),
                    overrides: SettingsOverrides {
                        model: args.model,
                        reasoning: args.reasoning,
                        service_tier: args.service_tier,
                    },
                    yield_time_ms: args.yield_time_ms,
                    timeout_ms: args.timeout_ms,
                },
                Some(args.thread_id),
                job_id,
                cancellation,
            )
            .await;
        }
        let mut fields = BTreeMap::from([
            ("threadId".to_string(), args.thread_id.clone().into()),
            (
                "action".to_string(),
                match args.action {
                    SubagentControlAction::Stop => "stop",
                    SubagentControlAction::AnswerQuestion => "answer_question",
                    SubagentControlAction::Send => unreachable!(),
                }
                .into(),
            ),
            ("toolJobId".to_string(), job_id.clone().into()),
        ]);
        if let Some(question_id) = &args.question_id {
            fields.insert("questionId".to_string(), question_id.clone().into());
        }
        if let Some(option_id) = &args.option_id {
            fields.insert("optionId".to_string(), option_id.clone().into());
        }
        if let Some(text) = &args.text {
            fields.insert("text".to_string(), text.clone().into());
        }
        let answer_continuation = if matches!(args.action, SubagentControlAction::AnswerQuestion) {
            let (submission_id, child_execution_secret) = child_credentials(&self.context, &job_id);
            let recovered = cancelled_read(&cancellation, async {
                recover_submission(&self.context, &submission_id, &child_execution_secret)
                    .await
                    .map_err(tool_error)
            })
            .await?;
            let state = match recovered {
                Some(recovered) => AnswerContinuation::Recovered(recovered),
                None => {
                    match cancelled_read(&cancellation, async {
                        resolve_child_settings(
                            &self.context,
                            Some(&args.thread_id),
                            &SettingsOverrides::default(),
                        )
                        .await
                    })
                    .await
                    {
                        Ok(settings) => AnswerContinuation::Ready(settings),
                        Err(error) if cancellation.is_cancelled() => return Err(error),
                        Err(error) => {
                            fields
                                .insert("continuationError".to_string(), error.to_string().into());
                            AnswerContinuation::Unavailable(error)
                        }
                    }
                }
            };
            Some((submission_id, child_execution_secret, state))
        } else {
            None
        };
        let response = match args.action {
            SubagentControlAction::Send => unreachable!(),
            SubagentControlAction::AnswerQuestion => {
                control_mutation_with_retry(&args.thread_id, &cancellation, || {
                    self.context
                        .runtime
                        .mutation_checked(CONTROL, subagent_args(&self.context, fields.clone()))
                })
                .await?
            }
            SubagentControlAction::Stop => {
                cancelled_read(&cancellation, async {
                    timeout(
                        SUBMISSION_ATTEMPT_TIMEOUT,
                        self.context
                            .runtime
                            .mutation_json(CONTROL, subagent_args(&self.context, fields)),
                    )
                    .await
                    .map_err(|_| tool_failure("timed out stopping subagent"))?
                    .map_err(tool_error)
                })
                .await?
            }
        };

        let mut continued_run_id = None;
        if let Some((submission_id, child_execution_secret, state)) = answer_continuation {
            let queued = match (state, response.continuation) {
                (AnswerContinuation::Recovered(recovered), _) => Some(recovered),
                (AnswerContinuation::Ready(settings), Some(continuation)) => {
                    require_launcher(&self.context)?;
                    let mut fields = BTreeMap::from([
                        ("threadId".to_string(), args.thread_id.clone().into()),
                        ("prompt".to_string(), continuation.prompt.clone().into()),
                        ("model".to_string(), settings.model.into()),
                        ("reasoning".to_string(), settings.reasoning.into()),
                        ("serviceTier".to_string(), settings.service_tier.into()),
                        (
                            "completionProvider".to_string(),
                            settings.provider.as_str().into(),
                        ),
                        (
                            "continuationOfRunId".to_string(),
                            continuation.run_id.into(),
                        ),
                    ]);
                    if let Some(question_id) = &args.question_id {
                        fields.insert(
                            "continuationQuestionId".to_string(),
                            question_id.clone().into(),
                        );
                    }
                    let queued = submit_child(
                        &self.context,
                        fields,
                        Some(&args.thread_id),
                        &cancellation,
                        &submission_id,
                        &child_execution_secret,
                    )
                    .await?;
                    Some(queued)
                }
                (AnswerContinuation::Ready(_), None) => None,
                (AnswerContinuation::Unavailable(error), Some(_)) => return Err(error),
                (AnswerContinuation::Unavailable(_), None) => None,
            };
            if let Some(queued) = queued {
                if queued.status == RunStatus::Queued {
                    launch_queued_child(
                        require_launcher(&self.context)?,
                        &self.context,
                        &queued,
                        "",
                        &submission_id,
                        &child_execution_secret,
                    )
                    .await?;
                }
                continued_run_id = Some(queued.run_id);
            }
        }

        let yield_time_ms =
            YieldMode::Action.normalize(args.yield_time_ms, self.context.max_yield_ms);
        let mut result = if matches!(args.action, SubagentControlAction::Stop) {
            let stopped_run_id = response.stopped_run_id.as_deref();
            let info = wait_for_activity(
                &self.context,
                &args.thread_id,
                stopped_run_id,
                &PollWindow::after_ms(if stopped_run_id.is_some() {
                    yield_time_ms
                } else {
                    0
                }),
                &cancellation,
                |activity| activity.status.is_final(),
            )
            .await?;
            subagent_metadata(&info)
        } else {
            action_settlement_result(
                &self.context,
                &args.thread_id,
                continued_run_id.as_deref(),
                yield_time_ms,
                &cancellation,
            )
            .await?
        };
        if let Some(answer) = response.answer {
            result["answer"] = serde_json::to_value(answer).map_err(|e| tool_error(e.into()))?;
        }
        if response.already_answered {
            result["alreadyAnswered"] = json!(true);
        }
        Ok(result)
    }
}

async fn control_mutation_with_retry<F, Fut>(
    thread_id: &str,
    cancellation: &WorkspaceCancellation,
    mut call: F,
) -> Result<SubagentControlResponse, ToolExecutionError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<SubagentControlResponse, MutationFailure>>,
{
    let mut retry_delay = CONTROL_INITIAL_RETRY_DELAY;
    let mut attempt = 0;
    loop {
        attempt += 1;
        let result = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(cancelled_error()),
            result = timeout(SUBMISSION_ATTEMPT_TIMEOUT, call()) => result,
        };
        let failure = match result {
            Ok(Ok(response)) => return Ok(response),
            Ok(Err(MutationFailure::Functional(error))) => return Err(tool_error(error)),
            Ok(Err(MutationFailure::Transport(error))) => error,
            Err(_) => anyhow::anyhow!("timed out calling {CONTROL}"),
        };
        if attempt == CONTROL_MAX_ATTEMPTS {
            return Err(tool_error(failure));
        }
        tracing::warn!(
            "{CONTROL} transport attempt {attempt} for thread {thread_id} \
             failed; retrying: {failure:#}"
        );
        tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(cancelled_error()),
            _ = sleep(retry_delay) => {}
        }
        retry_delay = retry_delay.saturating_mul(2);
    }
}

fn require_launcher(
    context: &AgentToolContext,
) -> Result<&SharedSubagentLauncher, ToolExecutionError> {
    context
        .subagent_launcher
        .as_ref()
        .ok_or_else(|| tool_failure("subagent execution is unavailable in this environment"))
}

fn resolve_child_settings_with_restriction(
    catalog: &ModelCatalog,
    providers: &[CompletionProvider],
    saved: Option<&ModelSettings>,
    overrides: &SettingsOverrides,
    restrict_to_parent_model: Option<&str>,
    hint: &str,
) -> Result<ModelSettings, ToolExecutionError> {
    if let Some(parent_model) = restrict_to_parent_model {
        let parent_model_id = catalog.canonical_model_id(parent_model);
        let requested_model_id = overrides
            .model
            .as_deref()
            .map(|id| catalog.canonical_model_id(id));
        if requested_model_id != Some(parent_model_id) {
            let requested = requested_model_id.unwrap_or("none");
            return Err(tool_failure(format!(
                "subagents are restricted to the parent's model ({parent_model_id}); requested {requested}{hint}"
            )));
        }
    }
    resolve_settings(catalog, providers, saved, overrides)
        .map_err(|error| tool_failure(format!("{error:#}{hint}")))
}

async fn resolve_child_settings(
    context: &AgentToolContext,
    thread_id: Option<&str>,
    overrides: &SettingsOverrides,
) -> Result<ModelSettings, ToolExecutionError> {
    let run_context: crate::types::RunContextResponse = context
        .runtime
        .run_context(&context.run_id)
        .await
        .map_err(tool_error)?;
    let providers = &run_context.provider_preferences.enabled_providers;
    let restrict_to_parent_model = run_context
        .restrict_subagents_to_parent_model
        .then_some(run_context.run.selected_model.as_str());
    let catalog = model_catalog(&context.gateway_url)
        .await
        .map_err(tool_error)?;
    // Saved settings pass as explicit overrides so stale choices fail instead of falling
    // back to catalog defaults the agent never chose.
    let (overrides, saved, hint) = match thread_id {
        Some(thread_id) => {
            let saved = fetch_thread::<SubagentThreadSnapshot>(context, SNAPSHOT, thread_id)
                .await?
                .settings;
            let saved = ModelSettings {
                model: saved.model,
                reasoning: saved.reasoning,
                service_tier: saved.service_tier,
                provider: saved.completion_provider,
            };
            let overrides = SettingsOverrides {
                model: Some(overrides.model.as_ref().unwrap_or(&saved.model).clone()),
                reasoning: Some(
                    overrides
                        .reasoning
                        .as_ref()
                        .unwrap_or(&saved.reasoning)
                        .clone(),
                ),
                service_tier: Some(
                    overrides
                        .service_tier
                        .as_ref()
                        .unwrap_or(&saved.service_tier)
                        .clone(),
                ),
            };
            (
                overrides,
                Some(saved),
                "; use control_subagent send with model, reasoning, and serviceTier to choose new settings",
            )
        }
        None => (overrides.clone(), None, ""),
    };
    resolve_child_settings_with_restriction(
        &catalog,
        providers,
        saved.as_ref(),
        &overrides,
        restrict_to_parent_model,
        hint,
    )
}

fn subagent_args(
    context: &AgentToolContext,
    mut fields: BTreeMap<String, Value>,
) -> BTreeMap<String, Value> {
    fields.insert("runId".to_string(), context.run_id.clone().into());
    fields.insert("claimId".to_string(), context.claim_id.clone().into());
    fields
}

fn thread_args(context: &AgentToolContext, thread_id: &str) -> BTreeMap<String, Value> {
    subagent_args(
        context,
        BTreeMap::from([("threadId".to_string(), thread_id.to_string().into())]),
    )
}

async fn fetch_thread<T: DeserializeOwned>(
    context: &AgentToolContext,
    function: &str,
    thread_id: &str,
) -> Result<T, ToolExecutionError> {
    context
        .runtime
        .mutation_json(function, thread_args(context, thread_id))
        .await
        .map_err(tool_error)
}

fn submission_fields(submission_id: &str, child_execution_secret: &str) -> BTreeMap<String, Value> {
    BTreeMap::from([
        ("submissionId".to_string(), submission_id.to_string().into()),
        (
            "childExecutionSecret".to_string(),
            child_execution_secret.to_string().into(),
        ),
    ])
}

async fn recover_submission(
    context: &AgentToolContext,
    submission_id: &str,
    child_execution_secret: &str,
) -> anyhow::Result<Option<CreateSubagentRunResponse>> {
    timeout(
        SUBMISSION_ATTEMPT_TIMEOUT,
        context.runtime.mutation_json(
            RECOVER_SUBMISSION,
            subagent_args(
                context,
                submission_fields(submission_id, child_execution_secret),
            ),
        ),
    )
    .await
    .map_err(|_| anyhow::anyhow!("timed out recovering subagent submission"))?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubagentActivity {
    status: RunStatus,
    active: bool,
    has_pending_questions: bool,
}

impl SubagentActivity {
    fn settled(&self) -> bool {
        self.has_pending_questions || !self.active
    }
}

fn monitor_fields(thread_id: &str, target_run_id: Option<&str>) -> BTreeMap<String, Value> {
    let mut fields = BTreeMap::from([("threadId".to_string(), thread_id.to_string().into())]);
    if let Some(run_id) = target_run_id {
        fields.insert("targetRunId".to_string(), run_id.to_string().into());
    }
    fields
}

async fn fetch_monitor_info(
    context: &AgentToolContext,
    thread_id: &str,
    target_run_id: Option<&str>,
) -> Result<SubagentMonitorInfo, ToolExecutionError> {
    context
        .runtime
        .mutation_json(
            MONITOR_INFO,
            subagent_args(context, monitor_fields(thread_id, target_run_id)),
        )
        .await
        .map_err(tool_error)
}

async fn watch_activity(
    context: &AgentToolContext,
    thread_id: &str,
    target_run_id: Option<&str>,
) -> Result<impl Stream<Item = Result<SubagentActivity, ToolExecutionError>>, ToolExecutionError> {
    let mut fields = monitor_fields(thread_id, target_run_id);
    fields.insert("runId".to_string(), context.run_id.clone().into());
    let updates = context
        .runtime
        .subscribe(ACTIVITY, fields)
        .await
        .map_err(tool_error)?;
    Ok(updates.map(|update| {
        RuntimeClient::decode_subscription_update::<SubagentActivity>(update, ACTIVITY)
            .map_err(tool_error)
    }))
}

async fn wait_for_settlement(
    context: &AgentToolContext,
    thread_id: &str,
    window: &PollWindow,
    cancellation: &WorkspaceCancellation,
) -> Result<SubagentMonitorInfo, ToolExecutionError> {
    wait_for_activity(
        context,
        thread_id,
        None,
        window,
        cancellation,
        SubagentActivity::settled,
    )
    .await
}

async fn wait_for_activity(
    context: &AgentToolContext,
    thread_id: &str,
    target_run_id: Option<&str>,
    window: &PollWindow,
    cancellation: &WorkspaceCancellation,
    done: fn(&SubagentActivity) -> bool,
) -> Result<SubagentMonitorInfo, ToolExecutionError> {
    if !window.is_immediate() {
        let updates = cancelled_read(
            cancellation,
            watch_activity(context, thread_id, target_run_id),
        )
        .await?;
        tokio::pin!(updates);
        wait_for_activity_using(&mut updates, window, cancellation, done).await?;
    }
    cancelled_read(
        cancellation,
        fetch_monitor_info(context, thread_id, target_run_id),
    )
    .await
}

async fn next_activity<S>(
    updates: &mut S,
    cancellation: &WorkspaceCancellation,
) -> Result<SubagentActivity, ToolExecutionError>
where
    S: Stream<Item = Result<SubagentActivity, ToolExecutionError>> + Unpin,
{
    cancelled_read(cancellation, async {
        updates
            .next()
            .await
            .unwrap_or_else(|| Err(tool_failure("subagent activity subscription closed")))
    })
    .await
}

async fn wait_for_activity_using<S>(
    updates: &mut S,
    window: &PollWindow,
    cancellation: &WorkspaceCancellation,
    done: fn(&SubagentActivity) -> bool,
) -> Result<(), ToolExecutionError>
where
    S: Stream<Item = Result<SubagentActivity, ToolExecutionError>> + Unpin,
{
    loop {
        let activity = tokio::select! {
            biased;
            activity = next_activity(updates, cancellation) => activity?,
            _ = window.closed() => return Ok(()),
        };
        if done(&activity) {
            return Ok(());
        }
    }
}

fn subagent_metadata(info: &SubagentMonitorInfo) -> serde_json::Value {
    let mut metadata = json!({ "status": info.status });
    if let Some(last_error) = &info.last_error {
        metadata["lastError"] = json!(last_error);
    }
    if !info.pending_questions.is_empty() {
        metadata["pendingQuestions"] = json!(info.pending_questions);
    }
    metadata
}

async fn subagent_action_result<F, Fut>(
    info: SubagentMonitorInfo,
    yield_time_ms: u64,
    cancellation: &WorkspaceCancellation,
    read: F,
) -> Result<serde_json::Value, ToolExecutionError>
where
    F: FnOnce(SubagentMonitorInfo) -> Fut,
    Fut: Future<Output = Result<serde_json::Value, ToolExecutionError>>,
{
    if yield_time_ms == 0 {
        return Ok(subagent_metadata(&info));
    }
    cancelled_read(cancellation, read(info)).await
}

async fn action_settlement_result(
    context: &AgentToolContext,
    thread_id: &str,
    run_id: Option<&str>,
    yield_time_ms: u64,
    cancellation: &WorkspaceCancellation,
) -> Result<serde_json::Value, ToolExecutionError> {
    let info = wait_for_settlement(
        context,
        thread_id,
        &PollWindow::after_ms(yield_time_ms),
        cancellation,
    )
    .await?;
    subagent_action_result(info, yield_time_ms, cancellation, |info| {
        let run_id = run_id.map(str::to_owned).or_else(|| info.run_id.clone());
        read_transcript_snapshot(context, info, None, run_id)
    })
    .await
}

async fn read_transcript_snapshot(
    context: &AgentToolContext,
    info: SubagentMonitorInfo,
    cursor: Option<&str>,
    run_id: Option<String>,
) -> Result<serde_json::Value, ToolExecutionError> {
    let store = context
        .transcript_store
        .as_ref()
        .ok_or_else(|| tool_failure("transcript store is unavailable"))?;

    let transcript = &info.transcript;
    let runtime = &context.runtime;
    let caller_run_id = &context.run_id;
    let user_id = &context.user_id;
    let thread_id = &transcript.thread_id;
    let filter = sprocket_transcript::monitor::MonitorFilter {
        only_run_id: run_id,
        hidden_prompt_runs: info.caller_prompt_run_ids.clone(),
    };
    let page = sprocket_transcript::monitor::download_monitor_page(
        store,
        user_id,
        thread_id,
        cursor,
        transcript.total_parts,
        &filter,
        |start, end| runtime.transcript_parts_page_for_run(caller_run_id, thread_id, start, end),
    )
    .await
    .map_err(tool_error)?;

    let mut result = subagent_metadata(&info);
    result["entries"] = json!(page.entries);
    result["nextCursor"] = json!(page.next_cursor);
    result["hasMore"] = json!(page.has_more);
    Ok(result)
}

#[cfg(test)]
mod tests;
