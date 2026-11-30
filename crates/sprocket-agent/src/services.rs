use std::sync::Arc;

use anyhow::{bail, ensure};
use futures::future::BoxFuture;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub type JsonObject = Map<String, Value>;
pub type SharedServiceHub = Arc<dyn ServiceHub>;

/// How to start or reach an MCP server. Secret values stay out: `env` and `headers` only name them.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum McpTransport {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        /// Names of the environment variables the user must fill in.
        #[serde(default)]
        env: Vec<String>,
    },
    Http {
        url: String,
        /// Names of the HTTP headers the user must fill in.
        #[serde(default)]
        headers: Vec<String>,
    },
}

impl McpTransport {
    pub fn validate(&self) -> anyhow::Result<()> {
        match self {
            Self::Stdio { command, env, .. } => {
                ensure!(
                    !command.trim().is_empty(),
                    "Enter the command that starts the server."
                );
                for name in env {
                    ensure!(
                        !name.is_empty() && !name.contains(['=', '\0']),
                        "'{name}' isn't a valid environment variable name."
                    );
                }
            }
            Self::Http { url, headers } => {
                mcp_http_url(url)?;
                for name in headers {
                    ensure!(
                        http::HeaderName::from_bytes(name.as_bytes()).is_ok(),
                        "'{name}' isn't a valid HTTP header name."
                    );
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
pub struct CustomMcpServer {
    pub name: String,
    #[serde(flatten)]
    pub transport: McpTransport,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(untagged)]
#[schemars(inline)]
pub enum IntegrationRequest {
    Known(String),
    Custom(CustomMcpServer),
}

// Preserve field errors that derived untagged deserialization would hide.
impl<'de> Deserialize<'de> for IntegrationRequest {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::String(id) => Ok(Self::Known(id)),
            value => serde_json::from_value(value)
                .map(Self::Custom)
                .map_err(serde::de::Error::custom),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationAccess {
    pub integration: String,
    pub clis: Vec<IntegrationCli>,
    pub mcp_servers: Vec<IntegrationMcpServer>,
    // Match skills against the verified components, which can have their own IDs.
    #[serde(skip)]
    pub skill_integrations: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct IntegrationCli {
    pub command: String,
}

#[derive(Debug, Serialize)]
pub struct IntegrationMcpServer {
    pub integration: String,
    pub name: String,
    pub tools: Vec<IntegrationMcpTool>,
}

#[derive(Debug, Serialize)]
pub struct IntegrationMcpTool {
    pub path: String,
    pub description: String,
    pub policy: ToolPolicy,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolPolicy {
    Enabled,
    Ask,
    Disabled,
}

impl ToolPolicy {
    pub fn default_for(read_only: bool) -> Self {
        if read_only { Self::Enabled } else { Self::Ask }
    }
}

#[derive(Debug, Serialize)]
pub struct SearchHit {
    pub integration: String,
    pub name: String,
    pub status: IntegrationStatus,
    pub description: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationStatus {
    Connected,
    NotConnected,
}

#[derive(Debug, Serialize)]
pub struct Unavailable {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integration: Option<String>,
    pub error: String,
}

#[derive(Debug, Default, Serialize)]
pub struct SearchResults {
    pub results: Vec<SearchHit>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<Unavailable>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDescription {
    pub path: String,
    pub description: String,
    pub input_schema: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub annotations: Option<Value>,
    pub policy: ToolPolicy,
}

#[derive(Debug, Default, Serialize)]
pub struct Descriptions {
    pub tools: Vec<ToolDescription>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<Unavailable>,
}

#[derive(Debug, Serialize)]
pub struct IntegrationTools {
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<Unavailable>,
}

/// A tool ready to call, named for the approval prompt.
#[derive(Clone, Debug)]
pub struct ServiceTool {
    pub connector: String,
    pub tool: String,
    pub policy: ToolPolicy,
}

/// The machine's connected services for one run. Dropping it disconnects them.
pub trait ServiceHub: Send + Sync {
    fn search<'a>(&'a self, query: &'a str) -> BoxFuture<'a, SearchResults>;

    fn describe<'a>(&'a self, paths: &'a [String]) -> BoxFuture<'a, Descriptions>;

    fn tool<'a>(&'a self, path: &'a str) -> BoxFuture<'a, anyhow::Result<ServiceTool>>;

    fn call<'a>(
        &'a self,
        path: &'a str,
        arguments: JsonObject,
    ) -> BoxFuture<'a, anyhow::Result<Value>>;

    fn save_policy<'a>(
        &'a self,
        path: &'a str,
        policy: ToolPolicy,
    ) -> BoxFuture<'a, anyhow::Result<()>>;

    /// The name of an integration `request_integration` can set up by ID.
    fn integration_name(&self, id: &str) -> Option<String>;

    fn integration_access<'a>(
        &'a self,
        request: &'a IntegrationRequest,
    ) -> BoxFuture<'a, anyhow::Result<IntegrationAccess>>;
}

/// Splits `<integrationId>/<toolName>`. Integration IDs never contain `/`, tool names may.
pub fn split_tool_path(path: &str) -> Option<(&str, &str)> {
    let (connector, tool) = path.split_once('/')?;
    (!connector.is_empty() && !tool.is_empty()).then_some((connector, tool))
}

pub fn mcp_http_url(raw: &str) -> anyhow::Result<url::Url> {
    let url = url::Url::parse(raw.trim())?;
    ensure!(
        matches!(url.scheme(), "http" | "https"),
        "MCP server URLs must use http or https."
    );
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "Enter credentials separately from the MCP server URL."
    );
    ensure!(
        is_loopback(&url) || url.scheme() == "https",
        "Remote MCP server URLs must use https."
    );
    Ok(url)
}

fn is_loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

pub fn loopback_http_url(raw: &str) -> anyhow::Result<url::Url> {
    let url = mcp_http_url(raw)?;
    if !is_loopback(&url) {
        bail!("Only loopback MCP servers can be stored on this machine.");
    }
    Ok(url)
}

#[cfg(test)]
mod tests;
