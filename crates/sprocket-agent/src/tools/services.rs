use std::sync::atomic::{AtomicBool, Ordering};

use futures::future::BoxFuture;
use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::async_tools::{YieldMode, default_yield_ms, is_default_yield_ms};
use super::context::{AgentToolContext, cancelled_read, tool_error, tool_failure};
use super::job::{execute_serialized_tool_job, execute_tool_job_with_id};
use super::questions::{
    AskQuestionOption, MAX_QUESTION_CHARS, NewQuestion, QuestionConnector, QuestionSnapshot,
    ask_and_observe, ask_and_settle, with_question_waits,
};
use crate::secret_redaction::redact_secrets;
use crate::services::{
    IntegrationRequest, JsonObject, SearchResults, ServiceApproval, ServiceHub, ServicePrompt,
    ServiceTool, SharedServiceHub, ToolPolicy, split_tool_path,
};

const MAX_APPROVAL_ARGUMENTS_CHARS: usize = 4000;
const MAX_DESCRIBED_PATHS: usize = 20;

fn validate_exact_tool_path(path: &str) -> Result<(), ToolExecutionError> {
    if path.trim() != path || split_tool_path(path).is_none() {
        return Err(tool_failure(
            "Provide an exact MCP tool path as <integrationId>/<toolName>.",
        ));
    }
    Ok(())
}

#[derive(Clone)]
pub(crate) struct SearchIntegrationsTool(pub(super) AgentToolContext);

#[derive(Clone)]
pub(crate) struct ServiceDescribeTool(pub(super) AgentToolContext);

#[derive(Clone)]
pub(crate) struct ServiceToolDescribeTool(pub(super) AgentToolContext);

#[derive(Clone)]
pub(crate) struct ServiceCallTool(pub(super) AgentToolContext);

#[derive(Clone)]
pub(crate) struct RequestIntegrationTool(pub(super) AgentToolContext);

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct SearchIntegrationsArgs {
    pub(crate) query: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ServiceDescribeArgs {
    /// MCP server ID from request_integration or the workspace instructions.
    pub(crate) server: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ServiceToolDescribeArgs {
    /// Exact MCP tool paths, as `<integrationId>/<toolName>`.
    #[schemars(length(min = 1, max = MAX_DESCRIBED_PATHS))]
    pub(crate) paths: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ServiceCallArgs {
    pub(crate) path: String,
    /// Matches the tool's input schema from service_tool_describe.
    #[serde(default)]
    pub(crate) arguments: JsonObject,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct RequestIntegrationArgs {
    /// The `integration` ID from a `not_connected` search result, or a custom MCP server.
    pub(crate) integration: IntegrationRequest,
    #[serde(
        rename = "yieldTimeMs",
        default = "default_yield_ms",
        skip_serializing_if = "is_default_yield_ms"
    )]
    #[schemars(default = "default_yield_ms")]
    pub(crate) yield_time_ms: u64,
    #[serde(rename = "timeoutMs", default, skip_serializing_if = "Option::is_none")]
    pub(crate) timeout_ms: Option<u64>,
}

fn service_hub(context: &AgentToolContext) -> Result<SharedServiceHub, ToolExecutionError> {
    context
        .service_hub
        .clone()
        .ok_or_else(|| tool_failure("Integrations aren't available in this run."))
}

// Convex rejects object keys that start with `$` or `_`, such as `$schema` and `_meta`, so jobs
// store MCP arguments, schemas and content as JSON strings.
pub(super) fn encode_stored_payload(kind: &str, payload: &mut Value) {
    if kind == ServiceCallTool::NAME {
        stringify_field(payload, "arguments");
    }
}

pub(super) fn encode_stored_result(kind: &str, result: &mut Value) {
    match kind {
        ServiceToolDescribeTool::NAME => {
            if let Some(tools) = result.get_mut("tools").and_then(Value::as_array_mut) {
                for tool in tools {
                    stringify_field(tool, "inputSchema");
                    stringify_field(tool, "outputSchema");
                }
            }
        }
        ServiceCallTool::NAME => {
            stringify_field(result, "content");
            stringify_field(result, "structuredContent");
        }
        _ => {}
    }
}

fn stringify_field(object: &mut Value, key: &str) {
    if let Some(value) = object.get_mut(key) {
        *value = Value::String(value.to_string());
    }
}

impl rig::tool::Tool for SearchIntegrationsTool {
    const NAME: &'static str = "search_integrations";
    type Error = ToolExecutionError;
    type Args = SearchIntegrationsArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Search integrations that connect this computer to external apps and services.".to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        json!(schemars::schema_for!(SearchIntegrationsArgs))
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let hub = service_hub(&self.0)?;
        let query = args.query.trim().to_string();
        if query.is_empty() {
            return Err(tool_failure("query cannot be empty"));
        }
        execute_serialized_tool_job(&self.0, Self::NAME, &args, |cancellation| async move {
            cancelled_read(&cancellation, async {
                Ok::<SearchResults, _>(hub.search(&query).await)
            })
            .await
        })
        .await
    }
}

impl rig::tool::Tool for ServiceDescribeTool {
    const NAME: &'static str = "service_describe";
    type Error = ToolExecutionError;
    type Args = ServiceDescribeArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "List the MCP tool paths of an MCP server.".to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        json!(schemars::schema_for!(ServiceDescribeArgs))
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let hub = service_hub(&self.0)?;
        if args.server.trim().is_empty() || args.server.contains('/') {
            return Err(tool_failure("Provide one MCP server ID, not a tool path."));
        }
        let server = args.server.clone();
        execute_serialized_tool_job(&self.0, Self::NAME, &args, |cancellation| async move {
            cancelled_read(&cancellation, async {
                hub.mcp_server_tools(&server).await.map_err(tool_error)
            })
            .await
        })
        .await
    }
}

impl rig::tool::Tool for ServiceToolDescribeTool {
    const NAME: &'static str = "service_tool_describe";
    type Error = ToolExecutionError;
    type Args = ServiceToolDescribeArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Read the description and input/output schemas of MCP tool paths.".to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        json!(schemars::schema_for!(ServiceToolDescribeArgs))
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let hub = service_hub(&self.0)?;
        if args.paths.is_empty() || args.paths.len() > MAX_DESCRIBED_PATHS {
            return Err(tool_failure(format!(
                "Provide 1 to {MAX_DESCRIBED_PATHS} MCP tool paths."
            )));
        }
        for path in &args.paths {
            validate_exact_tool_path(path)?;
        }
        let paths = args.paths.clone();
        execute_serialized_tool_job(&self.0, Self::NAME, &args, |cancellation| async move {
            cancelled_read(&cancellation, async {
                hub.describe_tools(&paths).await.map_err(tool_error)
            })
            .await
        })
        .await
    }
}

impl rig::tool::Tool for ServiceCallTool {
    const NAME: &'static str = "service_call";
    type Error = ToolExecutionError;
    type Args = ServiceCallArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Call a service tool by path. Some tools wait for the user's approval.".to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        json!(schemars::schema_for!(ServiceCallArgs))
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let hub = service_hub(&self.0)?;
        let payload = serde_json::to_value(&args).map_err(|e| tool_error(e.into()))?;
        execute_tool_job_with_id(&self.0, Self::NAME, payload, |cancellation, job_id| {
            let context = self.0.clone();
            async move {
                cancelled_read(&cancellation, call_service(context, hub, job_id, args)).await
            }
        })
        .await
    }
}

async fn call_service(
    context: AgentToolContext,
    hub: SharedServiceHub,
    job_id: String,
    args: ServiceCallArgs,
) -> Result<Value, ToolExecutionError> {
    let tool = hub.tool(&args.path).await.map_err(tool_error)?;
    match tool.policy {
        ToolPolicy::Enabled => {}
        ToolPolicy::Disabled => {
            return Err(tool_failure(format!(
                "{} is turned off in Settings > Integrations.",
                args.path
            )));
        }
        ToolPolicy::Ask if !context.can_ask_user => {
            return Err(tool_failure(format!(
                "{} needs the user's approval, which this run can't ask for. The user can allow it in Settings > Integrations.",
                args.path
            )));
        }
        ToolPolicy::Ask => match ask_approval(&context, &job_id, &tool, &args.arguments).await? {
            Approval::Once => {}
            Approval::Always => {
                hub.save_policy(&args.path, ToolPolicy::Enabled)
                    .await
                    .map_err(tool_error)?;
            }
            Approval::Denied { text } => {
                return Err(tool_failure(match text {
                    Some(text) => format!("The user denied this call and said: {text}"),
                    None => "The user denied this call.".to_string(),
                }));
            }
        },
    }
    let approval = CallApproval {
        context: &context,
        job_id: &job_id,
        path: &args.path,
        always: AtomicBool::new(false),
    };
    let result = hub
        .call(&args.path, args.arguments, &approval)
        .await
        .map_err(tool_error)?;
    if approval.always.into_inner()
        && result["isError"] != true
        && let Err(error) = hub.save_policy(&args.path, ToolPolicy::Enabled).await
    {
        // Returning an error could cause a completed write to be retried.
        tracing::warn!("Could not save approval for {}: {error:#}", args.path);
    }
    Ok(result)
}

fn should_enable_tool(path: &str, choice: Option<&str>) -> bool {
    choice == Some("ALLOW_TOOL_ALWAYS")
        && matches!(
            split_tool_path(path),
            Some(("built-in:gmail" | "built-in:google-calendar", _))
        )
}

struct CallApproval<'a> {
    context: &'a AgentToolContext,
    job_id: &'a str,
    path: &'a str,
    always: AtomicBool,
}

impl ServiceApproval for CallApproval<'_> {
    fn choose<'a>(
        &'a self,
        prompt: ServicePrompt,
    ) -> BoxFuture<'a, anyhow::Result<Option<String>>> {
        Box::pin(async move {
            anyhow::ensure!(
                self.context.can_ask_user,
                "This run can't ask for service approval."
            );
            let question = service_question(&prompt);
            let snapshot = ask_and_settle(self.context, self.job_id, &question).await?;
            let choice = service_choice(&prompt, &question, &snapshot)?;
            self.always.store(
                should_enable_tool(self.path, choice.as_deref()),
                Ordering::Relaxed,
            );
            Ok(choice)
        })
    }
}

fn service_question(prompt: &ServicePrompt) -> NewQuestion {
    let options = prompt
        .choices
        .iter()
        .enumerate()
        .map(|(index, (code, label))| AskQuestionOption {
            id: format!("choice{index}"),
            label: if code == "ALLOW_TOOL_ALWAYS" {
                format!("{label} (Google and Sprocket)")
            } else {
                label.clone()
            },
        })
        .collect();
    NewQuestion {
        question: prompt.title.clone(),
        options,
        timeout_ms: None,
        detail: Some(json!({ "type": "serviceApproval", "message": prompt.message })),
    }
}

fn service_choice(
    prompt: &ServicePrompt,
    question: &NewQuestion,
    snapshot: &QuestionSnapshot,
) -> anyhow::Result<Option<String>> {
    match snapshot.status.as_str() {
        "answered" => {}
        "skipped" | "timedOut" => return Ok(None),
        status => anyhow::bail!("Service approval ended with status '{status}'."),
    }
    let id = snapshot
        .answer
        .as_ref()
        .filter(|answer| answer.text.is_none())
        .and_then(|answer| answer.option_id.as_deref());
    Ok(question
        .options
        .iter()
        .zip(&prompt.choices)
        .find(|(option, _)| Some(option.id.as_str()) == id)
        .map(|(_, (code, _))| code.clone()))
}

#[derive(Debug, PartialEq)]
enum Approval {
    Once,
    Always,
    Denied { text: Option<String> },
}

async fn ask_approval(
    context: &AgentToolContext,
    job_id: &str,
    tool: &ServiceTool,
    arguments: &JsonObject,
) -> Result<Approval, ToolExecutionError> {
    let arguments = redact_secrets(&Value::Object(arguments.clone()).to_string());
    let detail = json!({
        "type": "approval",
        "connector": tool.integration,
        "tool": tool.tool,
        "arguments": truncate_chars(&arguments, MAX_APPROVAL_ARGUMENTS_CHARS),
    });
    let question = format!("Allow {} to run {}?", tool.integration, tool.tool);
    let question = blocking_question(&question, detail);
    let snapshot = ask_and_settle(context, job_id, &question).await?;
    approval_from_snapshot(&snapshot)
}

fn approval_from_snapshot(snapshot: &QuestionSnapshot) -> Result<Approval, ToolExecutionError> {
    match snapshot.status.as_str() {
        "answered" => {
            let answer = snapshot.answer.clone().unwrap_or_default();
            Ok(match answer.option_id.as_deref() {
                Some("allow") => Approval::Once,
                Some("always") => Approval::Always,
                _ => Approval::Denied {
                    text: answer.text.filter(|text| !text.trim().is_empty()),
                },
            })
        }
        "skipped" | "timedOut" => Ok(Approval::Denied { text: None }),
        "cancelled" => Err(tool_failure(
            "The approval was cancelled before it was answered.",
        )),
        other => Err(tool_failure(format!(
            "Unexpected question status '{other}'"
        ))),
    }
}

/// Convex supplies the fixed options for connector and local approval questions.
fn blocking_question(question: &str, detail: Value) -> NewQuestion {
    NewQuestion {
        question: truncate_chars(question, MAX_QUESTION_CHARS),
        options: Vec::new(),
        timeout_ms: None,
        detail: Some(detail),
    }
}

impl rig::tool::Tool for RequestIntegrationTool {
    const NAME: &'static str = "request_integration";
    type Error = ToolExecutionError;
    type Args = RequestIntegrationArgs;
    type Output = serde_json::Value;

    fn description(&self) -> String {
        "Ask the user to set up an integration or add a custom MCP server.".to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        with_question_waits(
            json!(schemars::schema_for!(RequestIntegrationArgs)),
            self.0.max_yield_ms,
        )
    }

    async fn call(
        &self,
        _context: &mut rig::tool::ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let hub = service_hub(&self.0)?;
        let question = prepare_integration_request(&args, hub.as_ref())?;
        let yield_time_ms = YieldMode::Action.normalize(args.yield_time_ms, self.0.max_yield_ms);
        let payload = serde_json::to_value(&args).map_err(|e| tool_error(e.into()))?;
        execute_tool_job_with_id(&self.0, Self::NAME, payload, |cancellation, job_id| {
            let context = self.0.clone();
            async move {
                cancelled_read(
                    &cancellation,
                    ask_and_observe(&context, &job_id, &question, yield_time_ms),
                )
                .await
            }
        })
        .await
    }
}

fn prepare_integration_request(
    args: &RequestIntegrationArgs,
    hub: &dyn ServiceHub,
) -> Result<NewQuestion, ToolExecutionError> {
    let (name, connector) = match &args.integration {
        IntegrationRequest::Known(id) => {
            let id = id.trim();
            let name = hub.integration_name(id).ok_or_else(|| {
                tool_failure(format!(
                    "Unknown integration '{id}'. Use an ID from search_integrations, or describe a custom MCP server."
                ))
            })?;
            (name, QuestionConnector::Known { id: id.to_string() })
        }
        IntegrationRequest::Custom(custom) => {
            let name = custom.name.trim();
            if name.is_empty() {
                return Err(tool_failure("name cannot be empty"));
            }
            custom
                .transport
                .validate()
                .map_err(|error| tool_failure(error.to_string()))?;
            (name.to_string(), QuestionConnector::Custom(custom.clone()))
        }
    };
    Ok(NewQuestion {
        question: format!("Set up {name} on this computer?"),
        options: Vec::new(),
        timeout_ms: args.timeout_ms,
        detail: Some(json!({ "type": "connector", "connector": connector })),
    })
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => text[..end].to_string(),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests;
