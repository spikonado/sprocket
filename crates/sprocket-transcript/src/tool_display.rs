use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use sprocket_workspace::simplified_path;

const ROW_SUMMARY_CHARS: usize = 300;
const POLL_TARGET_PREVIEW_CHARS: usize = 120;
const MAX_MCP_INLINE_STRING_CHARS: usize = 60;
const MAX_MCP_INLINE_COMPLEX_CHARS: usize = 40;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl ToolStatus {
    pub fn from_result(status: Option<&str>) -> Self {
        match status {
            None => Self::Running,
            Some("failed") => Self::Failed,
            Some("cancelled") => Self::Cancelled,
            Some(_) => Self::Completed,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ToolDisplayAction {
    #[serde(rename_all = "camelCase")]
    OpenFile {
        name: String,
        path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        fallback_path: Option<String>,
    },
    OpenUrl {
        url: String,
    },
    SaveCard,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct CommandHighlight {
    pub start: usize,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDisplay {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arguments: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
}

impl McpToolDisplay {
    fn shorten(&mut self) -> bool {
        self.arguments.take().is_some() | self.result.take().is_some()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PollTargetKind {
    Command,
    Subagent,
    PullRequest,
    Question,
    Checkout,
}

const POLL_TARGET_KINDS: [(&str, PollTargetKind); 5] = [
    ("commands", PollTargetKind::Command),
    ("subagents", PollTargetKind::Subagent),
    ("pullRequests", PollTargetKind::PullRequest),
    ("questions", PollTargetKind::Question),
    ("checkouts", PollTargetKind::Checkout),
];

/// `Changed` targets have news, such as a finished command or a merged PR. `Unchanged` ones
/// were still working when the poll returned.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PollTargetState {
    Waiting,
    Changed,
    Unchanged,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollTargetDisplay {
    pub kind: PollTargetKind,
    pub summary: String,
    pub state: PollTargetState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// A titled command's text, since its summary is the title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl PollTargetDisplay {
    fn new(kind: PollTargetKind, state: PollTargetState) -> Self {
        Self {
            kind,
            summary: String::new(),
            state,
            outcome: None,
            detail: None,
            command: None,
            url: None,
        }
    }

    fn with(mut self, outcome: &str, detail: Option<String>) -> Self {
        self.outcome = Some(outcome.to_owned());
        self.detail = detail.filter(|detail| !detail.is_empty());
        self
    }

    fn shorten(&mut self) -> bool {
        let preview = |text: &mut String| {
            let (short, cut) = truncate_chars(text, POLL_TARGET_PREVIEW_CHARS);
            *text = short;
            cut
        };
        preview(&mut self.summary)
            | self.outcome.as_mut().is_some_and(preview)
            | self.detail.take().is_some()
            | self.command.take().is_some()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDisplay {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub summary: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<CommandHighlight>,
    pub status: ToolStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<Box<ToolDisplayAction>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mcp: Option<Box<McpToolDisplay>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<PollTargetDisplay>,
}

impl ToolDisplay {
    /// List rows drop the commands, so command rows always load details to highlight them.
    pub fn shorten(&mut self) -> bool {
        let dropped_command = !std::mem::take(&mut self.commands).is_empty();
        let dropped_mcp = self.mcp.as_deref_mut().is_some_and(McpToolDisplay::shorten);
        let shortened_target = self
            .targets
            .iter_mut()
            .fold(false, |cut, target| target.shorten() | cut);
        let cut_summary = keep_preview(&mut self.summary);
        let cut_title = self.title.as_mut().is_some_and(keep_preview);
        dropped_command || dropped_mcp || shortened_target || cut_summary || cut_title
    }
}

fn keep_preview(text: &mut String) -> bool {
    let preview: String = text
        .split(['\r', '\n'])
        .next()
        .unwrap_or_default()
        .chars()
        .take(ROW_SUMMARY_CHARS)
        .collect();
    let cut = preview != *text;
    *text = preview;
    cut
}

pub struct ToolDisplayInput<'a> {
    name: &'a str,
    input: &'a Value,
    output: Option<&'a Value>,
    status: ToolStatus,
}

pub(crate) fn polled_targets<'a>(
    name: &'a str,
    input: &'a Value,
    output: Option<&'a Value>,
    status: ToolStatus,
) -> Option<Vec<ToolDisplayInput<'a>>> {
    let key = match name {
        "poll_cmd" => "sessionIds",
        "poll_subagent" => "threads",
        "poll_pr" => "pullRequests",
        _ => return None,
    };
    if let Some(results) = output.and_then(Value::as_array) {
        return Some(
            results
                .iter()
                .map(|result| {
                    let status =
                        if string(result, "error").is_some() && result.get("command").is_none() {
                            ToolStatus::Failed
                        } else {
                            status
                        };
                    ToolDisplayInput::new(name, result, Some(result), status)
                })
                .collect(),
        );
    }
    Some(
        input
            .get(key)?
            .as_array()?
            .iter()
            .map(|target| ToolDisplayInput::new(name, target, None, status))
            .collect(),
    )
}

impl<'a> ToolDisplayInput<'a> {
    pub fn new(
        name: &'a str,
        input: &'a Value,
        output: Option<&'a Value>,
        status: ToolStatus,
    ) -> Self {
        Self {
            name,
            input,
            output,
            status,
        }
    }

    pub fn session_id(&self) -> Option<&str> {
        self.output
            .and_then(|output| string(output, "sessionId"))
            .or_else(|| string(self.input, "sessionId"))
            .or_else(|| {
                (self.name == "poll_cmd")
                    .then(|| self.input.as_str())
                    .flatten()
            })
    }

    pub fn display(&self, session: Option<&SessionCommand>) -> ToolDisplay {
        let command = match self.name {
            "exec_cmd" | "exec_command" => string(self.input, "cmd"),
            name if is_session_command(name) => session
                .map(|session| session.command.as_str())
                .or_else(|| self.output.and_then(|output| string(output, "command"))),
            _ => None,
        }
        .filter(|command| !command.is_empty());
        let title = match self.name {
            "exec_cmd" | "exec_command" => string(self.input, "title"),
            name if is_session_command(name) => session
                .and_then(|session| session.title.as_deref())
                .or_else(|| self.output.and_then(|output| string(output, "title"))),
            _ => None,
        }
        .filter(|title| !title.is_empty());
        let (status, error) = self.failure();
        let action = match self.name {
            "parse_file" => self.output.and_then(parsed_file_action),
            "scrape_url" | "screenshot_url" => string(self.input, "url")
                .map(str::trim)
                .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
                .map(|url| ToolDisplayAction::OpenUrl {
                    url: url.to_owned(),
                }),
            "card_checkout"
                if self.output.and_then(|output| string(output, "status"))
                    == Some("card_required") =>
            {
                Some(ToolDisplayAction::SaveCard)
            }
            _ => None,
        };
        let mcp = self.mcp_display(error.as_deref()).map(Box::new);
        ToolDisplay {
            label: self.label(),
            title: title.map(str::to_owned),
            summary: self.summary(command),
            commands: command
                .into_iter()
                .map(|text| CommandHighlight {
                    start: 0,
                    text: text.to_owned(),
                })
                .collect(),
            status,
            error,
            action: action.map(Box::new),
            mcp,
            targets: Vec::new(),
        }
    }

    /// Shows each target's latest result, or the requested targets until the poll returns.
    pub fn poll_display(&self, commands: &mut SessionCommands) -> ToolDisplay {
        let mut display = self.display(None);
        if self.status == ToolStatus::Running {
            display.label = Some("Waiting on".into());
        }
        let polled = self.output.filter(|output| {
            POLL_TARGET_KINDS
                .iter()
                .any(|(key, _)| output.get(key).is_some())
        });
        let unpolled = if self.status == ToolStatus::Running {
            PollTargetState::Waiting
        } else {
            PollTargetState::Unchanged
        };
        for (key, kind) in POLL_TARGET_KINDS {
            let entries = polled
                .unwrap_or(self.input)
                .get(key)
                .and_then(Value::as_array);
            for entry in entries.into_iter().flatten() {
                let mut target = match polled {
                    Some(_) => poll_target_outcome(kind, entry),
                    None => PollTargetDisplay::new(kind, unpolled),
                };
                name_poll_target(&mut target, entry, commands);
                target.url = (kind == PollTargetKind::PullRequest)
                    .then(|| pull_request_ref(entry))
                    .flatten()
                    .map(|(repository, number)| format!("https://{repository}/pull/{number}"));
                display.targets.push(target);
            }
        }
        display.summary = display
            .targets
            .iter()
            .map(|target| target.summary.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        display
    }

    fn failure(&self) -> (ToolStatus, Option<String>) {
        if self.name == "service_call"
            && self.status == ToolStatus::Completed
            && self
                .output
                .and_then(|output| output.get("isError"))
                .and_then(Value::as_bool)
                == Some(true)
        {
            let message = self
                .output
                .and_then(mcp_call_output_text)
                .map(|text| summarize_error(&text))
                .filter(|text| !text.is_empty())
                .unwrap_or_else(|| "MCP tool returned an error.".into());
            return (ToolStatus::Failed, Some(message));
        }
        let output_error = self.output.and_then(|output| string(output, "error"));
        let output_status = self.output.and_then(|output| string(output, "status"));
        let status = match (self.status, output_error, output_status) {
            (ToolStatus::Completed, Some(_), Some("cancelled")) => ToolStatus::Cancelled,
            (ToolStatus::Completed, Some(_), Some("failed")) => ToolStatus::Failed,
            (status, ..) => status,
        };
        let error = match status {
            ToolStatus::Running | ToolStatus::Completed => None,
            ToolStatus::Cancelled => {
                Some(output_error.unwrap_or("Tool stopped before completion."))
            }
            ToolStatus::Failed => Some(output_error.unwrap_or("Executor job failed.")),
        };
        (status, error.map(str::to_owned))
    }

    fn label(&self) -> Option<String> {
        Some(
            match self.name {
                "exec_cmd" | "exec_command" | "apply_patch" | "ask_question" | "await_question"
                | "poll_question" | "read_skill" | "scrape_url" | "web_search" | "service_call" => {
                    return None;
                }
                name if is_session_command(name) => return None,
                "spawn_subagent" => "Delegated Tasks",
                "control_subagent" => "Controlled Subagents",
                "poll" => "Waited on",
                "poll_subagent" => "Polled Subagents",
                "poll_pr" => "Polled PRs",
                "list_subagents" => "Listed Subagents",
                "list_subagent_models" => "Listed Subagent Models",
                "list_threads" => "Listed Threads",
                "download_threads" => "Downloaded Threads",
                "check_docs" => "Checked Docs",
                "bind_artifact" | "add_artifact" => "Bound Artifact",
                "create_artifact" => "Created Artifact",
                "edit_artifact" | "update_artifact" => "Updated Artifact",
                "list_artifacts" => "Listed Artifacts",
                "save_artifact" => "Saved Artifact",
                "delete_artifact" => "Deleted Artifact",
                "get_workspace_instructions" => "Read Instructions",
                "card_checkout" => "Card Checkout",
                "poll_checkout" => "Checkout Approval",
                "report_order" => "Recorded Order",
                "parse_file" => "Parsed File",
                "screenshot_url" => "Captured Screenshot",
                "set_cwd" => "Changed Directory",
                "link_prs" => "Linked PRs",
                "lookup_parts" => "Checked Parts",
                "service_search" | "search_connectors" | "search_integrations" => {
                    "Searched Integrations"
                }
                "service_describe" if string(self.input, "server").is_some() => "Listed Tools",
                "service_describe" | "service_tool_describe" => {
                    let count = self
                        .input
                        .get("paths")
                        .and_then(Value::as_array)
                        .map(Vec::len)
                        .unwrap_or(0);
                    if count == 1 {
                        "Read Tool Schema"
                    } else {
                        "Read Tool Schemas"
                    }
                }
                "request_connector" | "request_integration" => "Requested Integration",
                name => return Some(titleize(name)),
            }
            .into(),
        )
    }

    fn mcp_display(&self, error: Option<&str>) -> Option<McpToolDisplay> {
        match self.name {
            "service_call" => {
                let path = string(self.input, "path");
                let (server, tool) = match path.and_then(split_tool_path) {
                    Some((server, tool)) => (Some(server.to_owned()), Some(tool.to_owned())),
                    None => (None, path.map(str::to_owned)),
                };
                let arguments = mcp_call_arguments(self.input)
                    .and_then(|args| serde_json::to_string_pretty(&args).ok());
                let result = self
                    .output
                    .and_then(mcp_call_output_text)
                    .filter(|text| Some(text.trim()) != error);
                Some(McpToolDisplay {
                    server,
                    tool,
                    arguments,
                    result,
                })
            }
            "service_describe" => {
                if let Some(server) = string(self.input, "server") {
                    Some(McpToolDisplay {
                        server: Some(server.to_owned()),
                        tool: None,
                        arguments: None,
                        result: mcp_server_tools_detail(server, self.output),
                    })
                } else {
                    mcp_tool_describe_display(self.input, self.output)
                }
            }
            "service_tool_describe" => mcp_tool_describe_display(self.input, self.output),
            "request_connector" | "request_integration" => self
                .input
                .get("integration")
                .or_else(|| self.input.get("connector"))
                .and_then(Value::as_str)
                .map(|server| McpToolDisplay {
                    server: Some(server.to_owned()),
                    tool: None,
                    arguments: None,
                    result: None,
                }),
            _ => None,
        }
    }

    fn summary(&self, command: Option<&str>) -> String {
        let input = self.input;
        let field = |key| string(input, key);
        match self.name {
            "apply_patch" => patch_result(self.output)
                .or_else(|| field("patch").and_then(patch_input))
                .unwrap_or_else(|| "Patch".into()),
            "ask_question" => field("question").unwrap_or("Question").into(),
            "await_question" | "poll_question" => "Waiting for answer".into(),
            "spawn_subagent" | "control_subagent" => {
                let summary = if self.name == "spawn_subagent" {
                    field("prompt").unwrap_or("Child agent")
                } else {
                    match field("action") {
                        Some("send") => field("prompt").unwrap_or("Message child agent"),
                        Some("stop") => "Stop child agent",
                        Some("answer_question") => "Answered question",
                        _ => field("threadId").unwrap_or("Child agent"),
                    }
                };
                summary.into()
            }
            "poll_subagent" => field("threadId").unwrap_or("Child agent").into(),
            "list_subagents" | "list_subagent_models" => String::new(),
            "list_threads" => field("query").unwrap_or_default().into(),
            "download_threads" => input
                .get("threadIds")
                .and_then(Value::as_array)
                .map(|ids| {
                    ids.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_else(|| "Threads".into()),
            "check_docs" => field("query")
                .or_else(|| field("path"))
                .unwrap_or("Docs")
                .into(),
            "bind_artifact" | "add_artifact" | "create_artifact" | "edit_artifact"
            | "save_artifact" | "delete_artifact" => self.artifact_summary(),
            "update_artifact" => field("title").unwrap_or("Updated artifact").into(),
            "list_artifacts" => artifact_list(self.output),
            "exec_cmd" | "exec_command" => match command {
                Some(cmd) => match field("workdir") {
                    Some(cwd) if !cwd.trim().is_empty() && cwd != "." => {
                        format!("{cmd} (cwd {cwd})")
                    }
                    _ => cmd.into(),
                },
                None => "Command".into(),
            },
            name if is_session_command(name) => {
                if let Some(command) = command {
                    return command.into();
                }
                let session_id = self.session_id().filter(|id| !id.is_empty());
                let session = session_id
                    .map(|id| format!("Session {id}"))
                    .unwrap_or_else(|| "Command session".into());
                if matches!(name, "control_cmd" | "control_command") {
                    if field("action") == Some("terminate") {
                        format!("Terminate {session}")
                    } else {
                        format!("Write to {session}")
                    }
                } else {
                    session
                }
            }
            "get_workspace_instructions" => "Workspace instructions".into(),
            "card_checkout" => match (field("amount"), field("currency")) {
                (Some(amount), Some(currency)) if !amount.is_empty() && !currency.is_empty() => {
                    format!("Paying {amount} {}", currency.to_uppercase())
                }
                _ => "Payment".into(),
            },
            "report_order" => {
                if field("outcome") == Some("failed") {
                    "Recorded failed payment".into()
                } else if let Some(number) = field("orderNumber").filter(|s| !s.is_empty()) {
                    format!("Recorded order {number}")
                } else {
                    "Order".into()
                }
            }
            "poll_checkout" => "Waiting for approval".into(),
            "read_skill" => field("name")
                .filter(|name| !name.is_empty())
                .map(|name| format!("${name}"))
                .unwrap_or_else(|| "Skill".into()),
            "scrape_url" | "screenshot_url" => field("url").unwrap_or("URL").into(),
            "parse_file" => field("path")
                .or_else(|| field("url"))
                .unwrap_or("File")
                .into(),
            "set_cwd" => field("path").unwrap_or("Directory").into(),
            "link_prs" => input
                .get("pullRequests")
                .and_then(Value::as_array)
                .map(|prs| {
                    prs.iter()
                        .map(|pr| pull_request(pr).unwrap_or_else(|| "PR".into()))
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_else(|| "Pull requests".into()),
            "poll_pr" => pull_request(input).unwrap_or_else(|| "Pull request".into()),
            "service_search" | "search_connectors" | "search_integrations" => {
                let mut summary = field("query").unwrap_or("Integrations").to_owned();
                if let Some(results) = self
                    .output
                    .and_then(|output| output.get("results"))
                    .and_then(Value::as_array)
                {
                    let count = results.len();
                    summary.push_str(&format!(
                        " ({count} result{})",
                        if count == 1 { "" } else { "s" }
                    ));
                }
                summary
            }
            "service_describe" => {
                if string(input, "server").is_some() {
                    match self
                        .output
                        .and_then(|output| output.get("tools"))
                        .and_then(Value::as_array)
                    {
                        Some(tools) => {
                            let count = tools.len();
                            format!("({count} tool{})", if count == 1 { "" } else { "s" })
                        }
                        None => String::new(),
                    }
                } else {
                    mcp_tool_describe_summary(input).unwrap_or_else(|| "Tools".into())
                }
            }
            "service_tool_describe" => {
                mcp_tool_describe_summary(input).unwrap_or_else(|| "Tools".into())
            }
            "service_call" => mcp_call_arguments(input)
                .map(|args| format_compact_args(&args))
                .unwrap_or_else(|| {
                    if field("path").is_some() {
                        String::new()
                    } else {
                        "Service tool".into()
                    }
                }),
            "request_connector" | "request_integration" => {
                match input.get("integration").or_else(|| input.get("connector")) {
                    Some(Value::String(_)) => String::new(),
                    Some(value) => string(value, "name").unwrap_or("Integration").into(),
                    None => "Integration".into(),
                }
            }
            "web_search" => {
                let mut summary = field("query").unwrap_or("Web search").to_owned();
                if let Some(results) = self
                    .output
                    .and_then(|output| output.get("results"))
                    .and_then(Value::as_array)
                {
                    let count = results.len();
                    summary.push_str(&format!(
                        " ({count} result{})",
                        if count == 1 { "" } else { "s" }
                    ));
                }
                summary
            }
            "lookup_parts" => input
                .get("parts")
                .and_then(Value::as_array)
                .map(|parts| {
                    parts
                        .iter()
                        .map(|part| string(part, "part").unwrap_or("Part"))
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_else(|| "Parts".into()),
            name => titleize(name),
        }
    }

    fn artifact_summary(&self) -> String {
        let output = self.output;
        string(self.input, "path")
            .or_else(|| string(self.input, "localPath"))
            .or_else(|| output.and_then(|output| string(output, "localPath")))
            .or_else(|| output.and_then(|output| string(output, "path")))
            .or_else(|| output.and_then(|output| string(output, "title")))
            .or_else(|| string(self.input, "title"))
            .or_else(|| string(self.input, "artifactId"))
            .unwrap_or("Artifact")
            .into()
    }
}

pub fn is_session_command(name: &str) -> bool {
    matches!(
        name,
        "control_cmd" | "control_command" | "poll_cmd" | "poll_command" | "write_stdin"
    )
}

#[derive(Debug, PartialEq)]
pub struct SessionCommand {
    pub command: String,
    pub title: Option<String>,
}

/// Reads session commands from `command-logs/sessions`. Misses are read again, since a
/// session's file can appear after its first call.
pub struct SessionCommands {
    transcript_dir: PathBuf,
    found: HashMap<String, Option<SessionCommand>>,
}

impl SessionCommands {
    pub fn new(transcript_dir: PathBuf) -> Self {
        Self {
            transcript_dir,
            found: HashMap::new(),
        }
    }

    pub fn get(&mut self, session: &str) -> Option<&SessionCommand> {
        if !self.found.contains_key(session) {
            let command = self.read(session);
            self.found.insert(session.to_owned(), command);
        }
        self.found.get(session)?.as_ref()
    }

    fn read(&self, session: &str) -> Option<SessionCommand> {
        let id = uuid::Uuid::parse_str(session).ok()?;
        let path = self
            .transcript_dir
            .join("command-logs/sessions")
            .join(format!("{id}.json"));
        let history: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        Some(SessionCommand {
            command: string(&history, "command")?.to_owned(),
            title: string(&history, "title").map(str::to_owned),
        })
    }
}

fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn name_poll_target(target: &mut PollTargetDisplay, entry: &Value, commands: &mut SessionCommands) {
    target.summary = match target.kind {
        PollTargetKind::Command => {
            let session_id = string(entry, "sessionId").unwrap_or_default();
            let session = commands.get(session_id);
            let command = string(entry, "command")
                .filter(|command| !command.is_empty())
                .or_else(|| session.map(|session| session.command.as_str()))
                .map(str::to_owned)
                .unwrap_or_else(|| format!("Session {session_id}"));
            let title = string(entry, "title")
                .or_else(|| session.and_then(|session| session.title.as_deref()))
                .filter(|title| !title.is_empty());
            match title {
                Some(title) => {
                    target.command = Some(command);
                    title.to_owned()
                }
                None => command,
            }
        }
        PollTargetKind::Subagent => string(entry, "title")
            .or_else(|| string(entry, "threadId"))
            .unwrap_or("Subagent")
            .into(),
        PollTargetKind::PullRequest => match pull_request_ref(entry) {
            Some((repository, number)) => {
                let name = repository.rsplit('/').next().unwrap_or(repository);
                format!("{name}#{number}")
            }
            None => "Pull request".into(),
        },
        PollTargetKind::Question => "Question".into(),
        PollTargetKind::Checkout => "Checkout".into(),
    };
}

fn poll_target_outcome(kind: PollTargetKind, entry: &Value) -> PollTargetDisplay {
    use PollTargetState::{Changed, Failed, Unchanged};
    let target = |state| PollTargetDisplay::new(kind, state);
    let command_result = kind == PollTargetKind::Command && entry.get("running").is_some();
    if let Some(error) = string(entry, "error").filter(|_| !command_result) {
        return target(Failed).with("couldn't poll", Some(summarize_error(error)));
    }
    match kind {
        PollTargetKind::Command => command_outcome(entry, target),
        PollTargetKind::Subagent => {
            let question = entry["pendingQuestions"][0]["question"].as_str();
            match (string(entry, "status"), question) {
                (_, Some(question)) => {
                    target(Changed).with("asked a question", Some(question.into()))
                }
                (Some("failed"), _) => {
                    target(Failed).with("failed", string(entry, "lastError").map(summarize_error))
                }
                (Some("completed"), _) => target(Changed).with("finished", None),
                (Some("cancelled"), _) => target(Changed).with("stopped", None),
                _ => target(Unchanged).with("still working", None),
            }
        }
        PollTargetKind::PullRequest => pull_request_outcome(entry, target),
        PollTargetKind::Question => match string(entry, "status") {
            Some("answered") => {
                let answer = &entry["answer"];
                let text = string(answer, "text")
                    .filter(|text| !text.is_empty())
                    .or_else(|| string(answer, "optionId"));
                target(Changed).with("answered", text.map(str::to_owned))
            }
            Some("timedOut") => target(Changed).with("timed out", None),
            Some("skipped") => target(Changed).with("skipped", None),
            _ => target(Unchanged).with("no answer yet", None),
        },
        PollTargetKind::Checkout => {
            let (state, outcome) = match string(entry, "status").unwrap_or_default() {
                "awaiting_approval" => (Unchanged, "awaiting approval".into()),
                "approved" => (Changed, "approved".into()),
                "submitted_on_device" => (Changed, "finish on device".into()),
                "" => (Failed, "unknown".into()),
                status => (Failed, status.replace('_', " ")),
            };
            target(state).with(&outcome, string(entry, "reason").map(str::to_owned))
        }
    }
}

fn command_outcome(
    entry: &Value,
    target: impl Fn(PollTargetState) -> PollTargetDisplay,
) -> PollTargetDisplay {
    use PollTargetState::{Changed, Failed, Unchanged};
    let flag = |key| entry.get(key).and_then(Value::as_bool) == Some(true);
    if flag("running") {
        return target(Unchanged).with("still running", None);
    }
    let unsuccessful = entry.get("success").and_then(Value::as_bool) == Some(false);
    let outcome = match entry.get("exitCode").and_then(Value::as_i64) {
        _ if flag("timedOut") => "timed out".into(),
        Some(0) => "finished".into(),
        Some(code) => format!("exited {code}"),
        None if unsuccessful => "stopped".into(),
        None => "finished".into(),
    };
    let state = if unsuccessful || outcome != "finished" {
        Failed
    } else {
        Changed
    };
    target(state).with(&outcome, string(entry, "error").map(summarize_error))
}

fn pull_request_outcome(
    entry: &Value,
    target: impl Fn(PollTargetState) -> PollTargetDisplay,
) -> PollTargetDisplay {
    let is_failure = |change: &&str| matches!(*change, "closed" | "checksFailed" | "conflicting");
    let failed_checks: Vec<_> = entry["checks"]["failed"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|check| string(check, "name"))
        .collect();
    let mut changes: Vec<_> = entry["changes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    // A check that failed on an earlier poll isn't reported again when the rest finish.
    if !failed_checks.is_empty() && changes.contains(&"checksFinished") {
        changes.retain(|change| *change != "checksFinished" && *change != "checksFailed");
        changes.push("checksFailed");
    }
    changes.sort_by_key(|change| !is_failure(change));
    let detail =
        (!failed_checks.is_empty()).then(|| format!("Failed: {}", failed_checks.join(", ")));
    if changes.is_empty() {
        let outcome = match entry["checks"]["pending"].as_array().map_or(0, Vec::len) {
            0 => "no news".into(),
            1 => "1 check running".into(),
            count => format!("{count} checks running"),
        };
        return target(PollTargetState::Unchanged).with(&outcome, detail);
    }
    let failed = changes.iter().any(is_failure);
    let comments = entry["newComments"].as_array().map_or(0, Vec::len)
        + entry["moreNewComments"].as_u64().unwrap_or(0) as usize;
    let outcome = changes
        .iter()
        .map(|change| match *change {
            "checksFailed" => "checks failed".into(),
            "checksFinished" => "checks passed".into(),
            "requiredChecksPassed" => "required checks passed".into(),
            "newComments" if comments == 1 => "1 new comment".into(),
            "newComments" if comments > 1 => format!("{comments} new comments"),
            "newComments" => "new comments".into(),
            change => change.to_owned(),
        })
        .collect::<Vec<_>>()
        .join(", ");
    let state = if failed {
        PollTargetState::Failed
    } else {
        PollTargetState::Changed
    };
    target(state).with(&outcome, detail)
}

fn split_tool_path(path: &str) -> Option<(&str, &str)> {
    let (server, tool) = path.split_once('/')?;
    (!server.is_empty() && !tool.is_empty()).then_some((server, tool))
}

fn common_server<'a>(paths: &[&'a str]) -> Option<&'a str> {
    let first = split_tool_path(paths.first()?)?.0;
    paths
        .iter()
        .all(|path| split_tool_path(path).map(|(server, _)| server) == Some(first))
        .then_some(first)
}

fn strip_server_prefix<'a>(path: &'a str, server: Option<&str>) -> &'a str {
    server
        .and_then(|id| path.strip_prefix(id)?.strip_prefix('/'))
        .unwrap_or(path)
}

fn mcp_tool_describe_summary(input: &Value) -> Option<String> {
    let paths: Vec<&str> = input
        .get("paths")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    if paths.is_empty() {
        return None;
    }
    let server = common_server(&paths);
    Some(
        paths
            .iter()
            .map(|path| strip_server_prefix(path, server))
            .collect::<Vec<_>>()
            .join(", "),
    )
}

fn mcp_tool_describe_display(input: &Value, output: Option<&Value>) -> Option<McpToolDisplay> {
    let paths: Vec<&str> = input
        .get("paths")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let server = common_server(&paths).map(str::to_owned);
    let result = output
        .and_then(|value| value.get("tools"))
        .and_then(Value::as_array)
        .filter(|tools| !tools.is_empty())
        .map(|tools| {
            tools
                .iter()
                .filter_map(|tool| {
                    let path = string(tool, "path")?;
                    let name = strip_server_prefix(path, server.as_deref());
                    let desc = string(tool, "description")
                        .and_then(|text| text.lines().find(|line| !line.trim().is_empty()))
                        .map(str::trim);
                    Some(match desc {
                        Some(desc) => format!("{name}: {desc}"),
                        None => name.to_owned(),
                    })
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .or_else(|| {
            (paths.len() > 1).then(|| {
                paths
                    .iter()
                    .map(|path| strip_server_prefix(path, server.as_deref()))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
        })
        .filter(|text| !text.is_empty());
    if server.is_none() && result.is_none() {
        return None;
    }
    Some(McpToolDisplay {
        server,
        tool: None,
        arguments: None,
        result,
    })
}

fn mcp_server_tools_detail(server: &str, output: Option<&Value>) -> Option<String> {
    let tools = output?.get("tools")?.as_array()?;
    let lines: Vec<&str> = tools
        .iter()
        .filter_map(|tool| string(tool, "path"))
        .map(|path| strip_server_prefix(path, Some(server)))
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

fn decode_maybe_json(value: &Value) -> Cow<'_, Value> {
    if let Value::String(text) = value
        && let Ok(parsed) = serde_json::from_str::<Value>(text)
    {
        return Cow::Owned(parsed);
    }
    Cow::Borrowed(value)
}

/// Agents often reuse one screenshot path, so images prefer the copy saved when they were parsed.
/// Documents prefer the source because their copy is only the extracted text.
fn parsed_file_action(output: &Value) -> Option<ToolDisplayAction> {
    let source = output
        .get("source")
        .and_then(|source| string(source, "path"));
    let copy = string(output, "path");
    let name = Path::new(source.or(copy)?)
        .file_name()?
        .to_str()?
        .to_owned();
    let paths = if string(output, "outputType") == Some("image") {
        [copy, source]
    } else {
        [source, copy]
    };
    let mut paths = paths
        .into_iter()
        .flatten()
        .filter(|path| !path.is_empty())
        .map(|path| simplified_path(path).to_string_lossy().into_owned());
    Some(ToolDisplayAction::OpenFile {
        name,
        path: paths.next()?,
        fallback_path: paths.next(),
    })
}

fn mcp_call_arguments(input: &Value) -> Option<Value> {
    let value = decode_maybe_json(input.get("arguments")?).into_owned();
    match &value {
        Value::Null => None,
        Value::Object(map) if map.is_empty() => None,
        _ => Some(value),
    }
}

fn format_compact_args(value: &Value) -> String {
    match value {
        Value::Object(map) => map
            .iter()
            .map(|(key, val)| format!("{key}={}", format_compact_value(val)))
            .collect::<Vec<_>>()
            .join(", "),
        other => format_compact_value(other),
    }
}

fn format_compact_value(value: &Value) -> String {
    match value {
        Value::String(text) => {
            let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let (trimmed, truncated) = truncate_chars(&collapsed, MAX_MCP_INLINE_STRING_CHARS);
            if truncated {
                format!("\"{trimmed}…\"")
            } else {
                format!("\"{trimmed}\"")
            }
        }
        Value::Number(_) | Value::Bool(_) | Value::Null => value.to_string(),
        Value::Array(items) => {
            let compact = value.to_string();
            if compact.chars().count() <= MAX_MCP_INLINE_COMPLEX_CHARS {
                compact
            } else {
                let count = items.len();
                format!("[{count} item{}]", if count == 1 { "" } else { "s" })
            }
        }
        Value::Object(map) => {
            let compact = value.to_string();
            if compact.chars().count() <= MAX_MCP_INLINE_COMPLEX_CHARS {
                compact
            } else {
                let count = map.len();
                format!("{{{count} field{}}}", if count == 1 { "" } else { "s" })
            }
        }
    }
}

fn mcp_call_output_text(output: &Value) -> Option<String> {
    if let Some(structured) = output.get("structuredContent") {
        let decoded = decode_maybe_json(structured);
        if !decoded.is_null() {
            return serde_json::to_string_pretty(decoded.as_ref()).ok();
        }
    }
    let content = decode_maybe_json(output.get("content")?);
    let blocks = match content.as_ref() {
        Value::Array(items) => items
            .iter()
            .filter_map(format_mcp_content_item)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>(),
        Value::String(text) if !text.trim().is_empty() => vec![format_maybe_json_text(text)],
        _ => return None,
    };
    (!blocks.is_empty()).then(|| blocks.join("\n\n"))
}

fn format_mcp_content_item(item: &Value) -> Option<String> {
    match string(item, "type") {
        Some("text") => string(item, "text")
            .filter(|text| !text.trim().is_empty())
            .map(format_maybe_json_text),
        Some("image") => Some(match string(item, "mimeType") {
            Some(mime) => format!("[image: {mime}]"),
            None => "[image]".into(),
        }),
        Some("audio") => Some(match string(item, "mimeType") {
            Some(mime) => format!("[audio: {mime}]"),
            None => "[audio]".into(),
        }),
        Some("resource" | "resource_link") => {
            let uri = item
                .get("resource")
                .and_then(|resource| string(resource, "uri"))
                .or_else(|| string(item, "uri"));
            Some(match uri {
                Some(uri) => format!("[resource: {uri}]"),
                None => "[resource]".into(),
            })
        }
        _ => serde_json::to_string_pretty(item).ok(),
    }
}

fn format_maybe_json_text(text: &str) -> String {
    let trimmed = text.trim();
    if (trimmed.starts_with('{') || trimmed.starts_with('['))
        && let Ok(parsed) = serde_json::from_str::<Value>(trimmed)
        && let Ok(pretty) = serde_json::to_string_pretty(&parsed)
    {
        return pretty;
    }
    text.to_owned()
}

fn summarize_error(text: &str) -> String {
    let first_line = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(text)
        .trim();
    let (trimmed, truncated) = truncate_chars(first_line, ROW_SUMMARY_CHARS);
    if truncated {
        format!("{trimmed}…")
    } else {
        trimmed
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> (String, bool) {
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => (text[..end].to_owned(), true),
        None => (text.to_owned(), false),
    }
}

fn titleize(name: &str) -> String {
    name.split('_')
        .map(|segment| {
            let mut chars = segment.chars();
            chars
                .next()
                .map(|first| first.to_uppercase().chain(chars).collect::<String>())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn pull_request_ref(value: &Value) -> Option<(&str, u64)> {
    Some((string(value, "repository")?, value.get("number")?.as_u64()?))
}

fn pull_request(input: &Value) -> Option<String> {
    pull_request_ref(input).map(|(repository, number)| format!("{repository}#{number}"))
}

fn artifact_list(output: Option<&Value>) -> String {
    let artifacts = output.and_then(|output| {
        output
            .as_array()
            .or_else(|| output.get("artifacts").and_then(Value::as_array))
    });
    match artifacts.map(Vec::len) {
        Some(1) => "1 artifact".into(),
        Some(count) => format!("{count} artifacts"),
        None => "Artifacts".into(),
    }
}

fn unique_paths(paths: impl IntoIterator<Item = String>) -> Option<String> {
    let mut unique = Vec::new();
    for path in paths {
        if !unique.contains(&path) {
            unique.push(path);
        }
    }
    (!unique.is_empty()).then(|| unique.join("\n"))
}

fn patch_result(output: Option<&Value>) -> Option<String> {
    let changes = output?.get("changes")?.as_array()?;
    unique_paths(changes.iter().filter_map(|change| {
        string(change, "path")
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
    }))
}

fn patch_input(patch: &str) -> Option<String> {
    let mut paths = Vec::new();
    for line in patch.split('\n') {
        if line.starts_with("diff --git ") {
            if let Some((_, path)) = line.rsplit_once(" \"b/") {
                paths.push(path.strip_suffix('"').unwrap_or(path).to_owned());
            } else if let Some((_, path)) = line.rsplit_once(" b/") {
                paths.push(path.to_owned());
            }
        } else if let Some(path) = [
            "*** Add File: ",
            "*** Copy File: ",
            "*** Delete File: ",
            "*** Update File: ",
        ]
        .iter()
        .find_map(|header| line.strip_prefix(header))
        {
            paths.push(path.trim().to_owned());
        } else if let Some(path) = ["*** Copy to: ", "*** Move to: "]
            .iter()
            .find_map(|header| line.strip_prefix(header))
            && let Some(last) = paths.last_mut()
        {
            *last = path.trim().to_owned();
        }
    }
    unique_paths(paths)
}

#[cfg(test)]
mod tests;
