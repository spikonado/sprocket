use anyhow::{Context, bail, ensure};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, DEFAULT_MRTR_MAX_ROUNDS,
    ElicitRequestParams, EnumSchema, InputRequest, PrimitiveSchemaDefinition,
};
use serde_json::json;
use sprocket_agent::services::{ServiceApproval, ServicePrompt};

use super::{Handler, RoleClient, RunningService};

pub(super) async fn call(
    service: &RunningService<RoleClient, Handler>,
    mut params: CallToolRequestParams,
    approval: &dyn ServiceApproval,
) -> anyhow::Result<CallToolResult> {
    // Keep the callback and continuation local to this call, never on the shared connection.
    let mut denied = false;
    let mut rounds = 0;
    loop {
        let input = match service.call_tool_once(params.clone()).await? {
            CallToolResponse::Complete(result) => return Ok(result),
            CallToolResponse::InputRequired(input) => input,
            _ => bail!("Unsupported Google Workspace tool response"),
        };
        ensure!(!denied, "The user declined this Google Workspace action");
        ensure!(
            rounds < DEFAULT_MRTR_MAX_ROUNDS,
            "Too many Google Workspace approval requests"
        );
        rounds += 1;
        let state = input
            .request_state
            .filter(|s| !s.is_empty())
            .context("Missing Google Workspace approval state")?;
        let mut requests = input.input_requests.unwrap_or_default();
        ensure!(
            requests.len() == 1,
            "Expected one Google Workspace approval request"
        );
        let Some((id, InputRequest::Elicitation(request))) = requests.pop_first() else {
            bail!("Unsupported Google Workspace input request");
        };
        let prompt =
            prompt(request.params).context("Unsupported Google Workspace approval form")?;
        let offered: Vec<_> = prompt
            .choices
            .iter()
            .map(|(code, _)| code.clone())
            .collect();
        let choice = approval.choose(prompt).await?;
        denied = choice.is_none() || choice.as_deref() == Some("DENY_ONCE");
        let response = match choice {
            Some(code) => {
                ensure!(
                    offered.contains(&code),
                    "Invalid Google Workspace approval choice"
                );
                json!({"action":"accept", "content":{"approval_choice":code}})
            }
            None => json!({"action":"decline"}),
        };
        params.request_state = Some(state);
        params.input_responses = Some([(id, response)].into());
    }
}

fn prompt(params: ElicitRequestParams) -> Option<ServicePrompt> {
    let ElicitRequestParams::FormElicitationParams {
        message,
        mut requested_schema,
        ..
    } = params
    else {
        return None;
    };
    if message.trim().is_empty()
        || requested_schema.properties.len() != 1
        || requested_schema.required.as_deref()? != ["approval_choice"]
    {
        return None;
    }
    let PrimitiveSchemaDefinition::Enum(EnumSchema::Legacy(field)) =
        requested_schema.properties.remove("approval_choice")?
    else {
        return None;
    };
    let title = field.title?.into_owned();
    let labels = field.enum_names?;
    let codes = field.enum_;
    if title.trim().is_empty()
        || codes.len() != labels.len()
        || !codes.iter().any(|code| code == "ALLOW_ONCE")
        || !codes.iter().any(|code| code == "DENY_ONCE")
        || codes.iter().enumerate().any(|(i, code)| {
            codes[..i].contains(code)
                || !matches!(
                    code.as_str(),
                    "ALLOW_ONCE"
                        | "DENY_ONCE"
                        | "ALLOW_TOOL_ALWAYS"
                        | "ALLOW_AUDIENCE_ALWAYS"
                        | "ALLOW_RESOURCE_ALWAYS"
                        | "ALLOW_OWNER_ALWAYS"
                )
        })
        || labels
            .iter()
            .enumerate()
            .any(|(i, label)| label.trim().is_empty() || labels[..i].contains(label))
    {
        return None;
    }
    Some(ServicePrompt {
        title,
        message,
        choices: codes.into_iter().zip(labels).collect(),
    })
}
