use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::async_tools::{YieldMode, default_yield_ms, is_default_yield_ms};
use super::context::{AgentToolContext, cancelled_read, tool_error, tool_failure};
use super::job::{execute_serialized_tool_job, execute_tool_job_with_id};
use super::questions::{
    MAX_QUESTION_CHARS, NewQuestion, QuestionConnector, QuestionSnapshot, ask_and_observe,
    ask_and_settle, with_question_waits,
};
use crate::secret_redaction::redact_secrets;
use crate::services::{
    Descriptions, IntegrationRequest, IntegrationTools, JsonObject, SearchResults, ServiceHub,
    ServiceTool, SharedServiceHub, ToolPolicy, split_tool_path,
};

const MAX_APPROVAL_ARGUMENTS_CHARS: usize = 4000;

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
    /// Integration ID from search_integrations.
    pub(crate) integration: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ServiceToolDescribeArgs {
    /// Exact MCP tool path, as `<integrationId>/<toolName>`.
    pub(crate) path: String,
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
        ServiceDescribeTool::NAME | ServiceToolDescribeTool::NAME => {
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
        "Search integrations by keywords. Returns each matching integration's ID, name, connection status, and description, not individual commands or tools. Use request_integration for not_connected results. For connected MCP integrations, pass the integration ID to service_describe to discover tools. Connected means configured and enabled, not necessarily reachable."
            .to_string()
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
        "Discover available MCP tools for one integration ID from search_integrations. Connects to the server on demand and reports discovery failures in unavailable. Use service_tool_describe with an exact tool path to read a tool's schemas.".to_string()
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
        if args.integration.trim().is_empty() || args.integration.contains('/') {
            return Err(tool_failure("Provide one integration ID, not a tool path."));
        }
        let paths = vec![args.integration.clone()];
        execute_serialized_tool_job(&self.0, Self::NAME, &args, |cancellation| async move {
            cancelled_read(&cancellation, async {
                let descriptions = hub.describe(&paths).await;
                Ok::<IntegrationTools, _>(IntegrationTools {
                    paths: descriptions
                        .tools
                        .into_iter()
                        .map(|tool| tool.path)
                        .collect(),
                    unavailable: descriptions.unavailable,
                })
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
        "Read the description and input/output schemas for one exact MCP tool path. Get paths from service_describe.".to_string()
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
        validate_exact_tool_path(&args.path)?;
        let paths = vec![args.path.clone()];
        execute_serialized_tool_job(&self.0, Self::NAME, &args, |cancellation| async move {
            cancelled_read(&cancellation, async {
                Ok::<Descriptions, _>(hub.describe(&paths).await)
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
    hub.call(&args.path, args.arguments)
        .await
        .map_err(tool_error)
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
        "connector": tool.connector,
        "tool": tool.tool,
        "arguments": truncate_chars(&arguments, MAX_APPROVAL_ARGUMENTS_CHARS),
    });
    let question = format!("Allow {} to run {}?", tool.connector, tool.tool);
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

/// Convex gives questions with a `detail` that kind's fixed options.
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
        "Ask the user to set up an integration or add a custom MCP server. If connected, return verified CLI commands, MCP tools, and related skills. If pending, pass the returned questionId to poll_question."
            .to_string()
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
