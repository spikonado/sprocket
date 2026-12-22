use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, bail, ensure};
use futures::future::{BoxFuture, join_all, try_join_all};
use futures::{FutureExt, StreamExt};
use rmcp::model::Tool;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sprocket_agent::services::{
    IntegrationAccess, IntegrationCli, IntegrationRequest, IntegrationStatus, JsonObject,
    McpServerTool, McpServerTools, SearchHit, SearchResults, ServiceApproval, ServiceHub,
    ServiceTool, SharedServiceHub, ToolDescription, ToolDescriptions, ToolPolicy,
    loopback_http_url, mcp_http_url, split_tool_path,
};

use crate::Host;
use crate::integration::{self, Bundle};
use crate::integration_preferences::{IntegrationPreference, enabled};
use crate::mcp_client::McpClient;
use crate::mcp_store::{CUSTOM_LOCAL_PREFIX, McpConnector, McpServer, McpTransport};

const RETRY_AFTER: Duration = Duration::from_secs(30);
const CLI_STATUS_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_SEARCH_RESULTS: usize = 10;
const REMOTE_TIMEOUT: Duration = Duration::from_secs(5);
const CUSTOM_PREFIX: &str = "custom:";
const LIST_REMOTE_SERVERS: &str = "mcpServers:listMine";
const LIST_PREFERENCES: &str = "integrations:listMine";
const CUSTOM_MCP_DESCRIPTION: &str = "Custom MCP server.";

/// The integration whose Convex row stores the remote MCP server `server_id`.
fn remote_integration_id(server_id: &str) -> Option<String> {
    if server_id.starts_with(CUSTOM_LOCAL_PREFIX)
        || server_id.starts_with(integration::BUILT_IN_LOCAL_PREFIX)
    {
        return None;
    }
    if server_id.starts_with(CUSTOM_PREFIX) {
        return Some(server_id.to_owned());
    }
    integration::built_in_with_server(server_id).map(|bundle| bundle.integration_id.clone())
}

fn mcp_access_line(server_id: &str) -> String {
    format!("MCP server `{server_id}`")
}

fn integration_status(ready: bool) -> IntegrationStatus {
    if ready {
        IntegrationStatus::Connected
    } else {
        IntegrationStatus::NotConnected
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum ConnectorStatus {
    Connected,
    NeedsAuth,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteServer {
    integration_id: String,
    name: Option<String>,
    url: String,
    header_names: Vec<String>,
    status: ConnectorStatus,
    policies: Vec<RemotePolicy>,
}

#[derive(Clone, Deserialize)]
struct RemotePolicy {
    tool: String,
    policy: ToolPolicy,
}

impl RemoteServer {
    fn built_in(&self) -> Option<&'static Bundle> {
        integration::built_in(&self.integration_id)
    }

    fn name(&self) -> &str {
        self.name
            .as_deref()
            .or_else(|| self.built_in().map(|bundle| bundle.name.as_str()))
            .unwrap_or(&self.integration_id)
    }

    fn description(&self) -> &str {
        self.built_in()
            .map_or(CUSTOM_MCP_DESCRIPTION, |bundle| bundle.description.as_str())
    }

    fn server_id(&self) -> String {
        self.built_in()
            .and_then(Bundle::mcp_server_id)
            .unwrap_or_else(|| self.integration_id.clone())
    }

    fn is_ready(&self, preferences: &[IntegrationPreference]) -> bool {
        self.status == ConnectorStatus::Connected && enabled(preferences, &self.integration_id)
    }

    fn config(&self) -> McpServer {
        McpServer {
            connector: McpConnector {
                id: self.server_id(),
                name: self.name().to_owned(),
                transport: McpTransport::Http {
                    url: self.url.clone(),
                    headers: self.header_names.clone(),
                },
            },
            policies: self
                .policies
                .iter()
                .map(|p| (p.tool.clone(), p.policy))
                .collect(),
        }
    }
}

enum Connection {
    Connected(Arc<McpClient>),
    Failed { error: String, at: Instant },
}

type ConnectionSlot = Arc<tokio::sync::Mutex<Option<Connection>>>;

/// Only the first read waits on Convex. Later reads take the newest pushed result, so a
/// tool call never stalls on a round trip while the shared connection reconnects.
struct LiveQuery<T> {
    function: &'static str,
    name: &'static str,
    state: tokio::sync::Mutex<Option<(sprocket_convex::Subscription, T)>>,
}

impl<T: DeserializeOwned + Clone> LiveQuery<T> {
    fn new(function: &'static str, name: &'static str) -> Self {
        Self {
            function,
            name,
            state: tokio::sync::Mutex::new(None),
        }
    }

    async fn latest(
        &self,
        host: &Host,
        user_id: &str,
        on_change: impl FnOnce(&T),
    ) -> anyhow::Result<T> {
        let mut state = self.state.lock().await;
        let (mut subscription, mut value, mut changed) = match state.take() {
            Some((subscription, value)) => (subscription, value, false),
            None => {
                let (subscription, value) =
                    tokio::time::timeout(REMOTE_TIMEOUT, self.subscribe(host, user_id))
                        .await
                        .with_context(|| {
                            format!(
                                "{} did not sync within {} seconds.",
                                self.name,
                                REMOTE_TIMEOUT.as_secs()
                            )
                        })??;
                (subscription, value, true)
            }
        };
        while let Some(update) = subscription.next().now_or_never() {
            value = self.decode(update)?;
            changed = true;
        }
        if changed {
            on_change(&value);
        }
        Ok(state.insert((subscription, value)).1.clone())
    }

    async fn subscribe(
        &self,
        host: &Host,
        user_id: &str,
    ) -> anyhow::Result<(sprocket_convex::Subscription, T)> {
        let mut subscription = host
            .convex_client_for(user_id)
            .await?
            .subscribe(self.function, BTreeMap::new())
            .await?;
        let value = self.decode(subscription.next().await)?;
        Ok((subscription, value))
    }

    fn decode(&self, update: Option<convex::FunctionResult>) -> anyhow::Result<T> {
        let update = update.with_context(|| format!("{} subscription closed.", self.name))?;
        sprocket_convex::decode_labeled_function_result(update, self.function)
    }
}

struct RunServiceHub {
    host: Host,
    user_id: String,
    preference_query: LiveQuery<Vec<IntegrationPreference>>,
    remote_query: LiveQuery<Vec<RemoteServer>>,
    remote: Mutex<Vec<RemoteServer>>,
    connections: Mutex<HashMap<String, ConnectionSlot>>,
}

pub async fn for_run(host: &Host, user_id: &str) -> (SharedServiceHub, Vec<String>, Vec<String>) {
    let hub = RunServiceHub::new(host, user_id);
    let preferences = match hub.preferences().await {
        Ok(preferences) => preferences,
        Err(error) => {
            tracing::warn!("couldn't sync integration preferences: {error:#}");
            return (Arc::new(hub), Vec::new(), Vec::new());
        }
    };
    let (local, remote, bundles) = tokio::join!(
        host.mcp.run(|store| store.list()),
        hub.remote_servers(),
        hub.ready_bundles(&preferences),
    );
    let local = local.unwrap_or_else(|error| {
        tracing::warn!("couldn't list local MCP servers: {error:#}");
        Vec::new()
    });
    let remote = remote.unwrap_or_else(|error| {
        tracing::warn!("couldn't list remote MCP servers: {error:#}");
        Vec::new()
    });
    let (lines, ready) = ready_integrations(&preferences, bundles, &local, &remote);
    (Arc::new(hub), lines, ready)
}

fn integration_prompt_line(id: &str, name: &str, description: &str, access: &str) -> String {
    format!("{name} (ID `{id}`): {description} Access: {access}.")
}

fn bundle_prompt_line(bundle: &Bundle, remote_ready: bool) -> String {
    let mut access: Vec<_> = bundle
        .cli_commands()
        .map(|command| format!("CLI `{command}`"))
        .collect();
    if bundle.has_local_mcp() || remote_ready {
        access.extend(bundle.mcp_server_id().as_deref().map(mcp_access_line));
    }
    integration_prompt_line(
        &bundle.integration_id,
        &bundle.name,
        &bundle.description,
        &access.join(", "),
    )
}

fn ready_integrations(
    preferences: &[IntegrationPreference],
    bundles: Vec<&Bundle>,
    local: &[McpServer],
    remote: &[RemoteServer],
) -> (Vec<String>, Vec<String>) {
    let ready_remote: HashSet<&str> = remote
        .iter()
        .filter(|server| server.is_ready(preferences))
        .map(|server| server.integration_id.as_str())
        .collect();
    let mut emitted = HashSet::new();
    let mut lines = Vec::new();
    let mut ready = Vec::new();
    for bundle in bundles {
        let remote_ready = ready_remote.contains(bundle.integration_id.as_str());
        lines.push(bundle_prompt_line(bundle, remote_ready));
        ready.push(bundle.integration_id.clone());
        emitted.insert(bundle.integration_id.as_str());
    }
    for server in local {
        let McpConnector { id, name, .. } = &server.connector;
        if enabled(preferences, id) {
            lines.push(integration_prompt_line(
                id,
                name,
                CUSTOM_MCP_DESCRIPTION,
                &mcp_access_line(id),
            ));
            ready.push(id.clone());
        }
    }
    for server in remote {
        if server.is_ready(preferences) && !emitted.contains(server.integration_id.as_str()) {
            lines.push(integration_prompt_line(
                &server.integration_id,
                server.name(),
                server.description(),
                &mcp_access_line(&server.server_id()),
            ));
            ready.push(server.integration_id.clone());
        }
    }
    (lines, ready)
}

fn require_enabled(preferences: &[IntegrationPreference], id: &str) -> anyhow::Result<()> {
    ensure!(
        enabled(preferences, id),
        "This integration is disabled in Settings."
    );
    Ok(())
}

impl RunServiceHub {
    async fn mcp_access(
        &self,
        server: McpServer,
        integration_id: &str,
        preferences: &[IntegrationPreference],
    ) -> anyhow::Result<String> {
        require_enabled(preferences, integration_id)?;
        self.connect_tools(&server).await?;
        Ok(server.connector.id)
    }

    async fn requested_mcp_server(
        &self,
        request: &IntegrationRequest,
    ) -> anyhow::Result<(McpServer, String)> {
        let needs_remote = match request {
            IntegrationRequest::Known(id) => !id.starts_with(CUSTOM_LOCAL_PREFIX),
            // Local HTTP servers are loopback-only and remote ones are public HTTPS.
            IntegrationRequest::Custom(custom) => match &custom.transport {
                McpTransport::Http { url, .. } => loopback_http_url(url).is_err(),
                McpTransport::Stdio { .. } => false,
            },
        };
        let (local, remote) = tokio::join!(self.host.mcp.run(|store| store.list()), async {
            if needs_remote {
                self.remote_servers().await
            } else {
                Ok(Vec::new())
            }
        });
        find_mcp_server(request, &local?, &remote?)
    }

    async fn ready_bundles(&self, preferences: &[IntegrationPreference]) -> Vec<&'static Bundle> {
        join_all(
            integration::bundles()
                .iter()
                .filter(|bundle| bundle.has_local_access())
                .map(|bundle| async move {
                    self.integration_ready(bundle, preferences)
                        .await
                        .then_some(bundle)
                }),
        )
        .await
        .into_iter()
        .flatten()
        .collect()
    }

    fn new(host: &Host, user_id: &str) -> Self {
        Self {
            host: host.clone(),
            user_id: user_id.to_owned(),
            preference_query: LiveQuery::new(LIST_PREFERENCES, "Integration preferences"),
            remote_query: LiveQuery::new(LIST_REMOTE_SERVERS, "Remote integrations"),
            remote: Mutex::default(),
            connections: Mutex::default(),
        }
    }

    async fn preferences(&self) -> anyhow::Result<Vec<IntegrationPreference>> {
        self.preference_query
            .latest(&self.host, &self.user_id, |_| {})
            .await
    }

    async fn integration_ready(
        &self,
        bundle: &Bundle,
        preferences: &[IntegrationPreference],
    ) -> bool {
        if !enabled(preferences, &bundle.integration_id) {
            return false;
        }
        if self.host.software(bundle).is_none() {
            return local_commands_available(bundle, &self.host.tool_environment());
        }
        tokio::time::timeout(CLI_STATUS_TIMEOUT, self.host.integration_ready(bundle))
            .await
            .unwrap_or(false)
    }

    async fn remote_servers(&self) -> anyhow::Result<Vec<RemoteServer>> {
        self.remote_query
            .latest(&self.host, &self.user_id, |servers| {
                self.update_remote(servers.clone());
            })
            .await
    }

    fn update_remote(&self, servers: Vec<RemoteServer>) {
        let mut remote = self.remote.lock().unwrap_or_else(|e| e.into_inner());
        let mut connections = self.connections.lock().unwrap_or_else(|e| e.into_inner());
        for previous in remote.iter() {
            if !servers.iter().any(|s| {
                s.integration_id == previous.integration_id
                    && s.url == previous.url
                    && s.status == previous.status
            }) {
                connections.remove(&previous.server_id());
            }
        }
        *remote = servers;
    }

    async fn connection(&self, server: &McpServer) -> anyhow::Result<Arc<McpClient>> {
        if let Some(bundle) = integration::built_in(&server.connector.id)
            && bundle.has_local_mcp()
            && let Some(installer) = self.host.software(bundle)
        {
            ensure!(
                tokio::time::timeout(CLI_STATUS_TIMEOUT, installer.ready())
                    .await
                    .unwrap_or(false),
                "{} is not ready on this computer.",
                bundle.name
            );
        }
        let remote = match remote_integration_id(&server.connector.id) {
            Some(integration_id) => {
                let remote = self.remote.lock().unwrap_or_else(|e| e.into_inner());
                let remote = remote
                    .iter()
                    .find(|s| s.integration_id == integration_id)
                    .context("This integration was removed.")?;
                ensure!(
                    remote.status == ConnectorStatus::Connected,
                    "{} needs you to connect it in Settings → Integrations.",
                    remote.name()
                );
                Some((integration_id, remote.url.clone()))
            }
            None => None,
        };
        let slot = self
            .connections
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(server.connector.id.clone())
            .or_default()
            .clone();
        let mut slot = slot.lock().await;
        match slot.as_ref() {
            Some(Connection::Connected(client)) if !client.is_closed() => return Ok(client.clone()),
            Some(Connection::Failed { error, at }) if at.elapsed() < RETRY_AFTER => {
                bail!("{error}")
            }
            _ => {}
        }
        *slot = None;
        let connected = match &remote {
            Some((id, url)) => {
                Box::pin(McpClient::connect_remote(
                    &self.host,
                    &self.user_id,
                    id,
                    url,
                ))
                .await
            }
            None => Box::pin(McpClient::connect(&self.host, server)).await,
        };
        match connected {
            Ok(client) => {
                let client = Arc::new(client);
                *slot = Some(Connection::Connected(client.clone()));
                Ok(client)
            }
            Err(error) => {
                *slot = Some(Connection::Failed {
                    error: format!("{error:#}"),
                    at: Instant::now(),
                });
                Err(error)
            }
        }
    }

    async fn connect_tools(
        &self,
        server: &McpServer,
    ) -> anyhow::Result<(Arc<McpClient>, Vec<Tool>)> {
        let client = self.connection(server).await?;
        let tools = client.tools().await?;
        Ok((client, tools))
    }

    async fn server(&self, id: &str) -> anyhow::Result<McpServer> {
        if let Some(integration_id) = remote_integration_id(id) {
            return self
                .remote_servers()
                .await?
                .into_iter()
                .find(|s| s.integration_id == integration_id)
                .map(|s| s.config())
                .with_context(|| format!("No MCP server has the ID '{id}'."));
        }
        let id = id.to_string();
        self.host.mcp.run(move |store| store.get(&id)).await
    }

    async fn resolve(
        &self,
        path: &str,
        preferences: &[IntegrationPreference],
    ) -> anyhow::Result<(McpServer, Arc<McpClient>, Tool)> {
        let (id, name) = tool_path(path)?;
        let (server, client, tools) = self.server_tools(id, preferences).await?;
        let tool = find_tool(&tools, path, name)?.clone();
        Ok((server, client, tool))
    }

    async fn server_tools(
        &self,
        id: &str,
        preferences: &[IntegrationPreference],
    ) -> anyhow::Result<(McpServer, Arc<McpClient>, Vec<Tool>)> {
        let integration_id = remote_integration_id(id).unwrap_or_else(|| id.to_owned());
        require_enabled(preferences, &integration_id)?;
        let server = self.server(id).await?;
        let (client, tools) = self.connect_tools(&server).await?;
        Ok((server, client, tools))
    }

    async fn installed_hits(
        &self,
        keywords: &[String],
        preferences: &[IntegrationPreference],
    ) -> Vec<(usize, SearchHit)> {
        join_all(integration::bundles().iter().filter_map(|bundle| {
            if !bundle.has_local_access() {
                return None;
            }
            let mut fields = vec![
                bundle.integration_id.as_str(),
                &bundle.name,
                &bundle.description,
            ];
            fields.extend(bundle.cli_commands());
            fields.extend(bundle.keywords.iter().map(String::as_str));
            let score = keyword_score(keywords, &fields);
            if score == 0 {
                return None;
            }
            Some(async move {
                (
                    score,
                    SearchHit {
                        integration: bundle.integration_id.clone(),
                        status: integration_status(
                            self.integration_ready(bundle, preferences).await,
                        ),
                        description: bundle.description.clone(),
                    },
                )
            })
        }))
        .await
    }
}

fn local_commands_available(
    bundle: &Bundle,
    environment: &[(std::ffi::OsString, std::ffi::OsString)],
) -> bool {
    bundle.local_commands().next().is_some()
        && bundle
            .local_commands()
            .all(|command| crate::mcp_client::resolve_command(command, environment).is_ok())
}

impl ServiceHub for RunServiceHub {
    fn integration_access<'a>(
        &'a self,
        request: &'a IntegrationRequest,
    ) -> BoxFuture<'a, anyhow::Result<IntegrationAccess>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            if let IntegrationRequest::Known(id) = request
                && let Some(bundle) = integration::built_in(id).filter(|b| b.has_local_access())
            {
                let bundle_clis = || -> Vec<IntegrationCli> {
                    bundle
                        .cli_commands()
                        .map(|command| IntegrationCli {
                            command: command.into(),
                        })
                        .collect()
                };
                if !bundle.has_remote_mcp() {
                    ensure!(
                        self.integration_ready(bundle, &preferences).await,
                        "{} is not enabled and ready on this computer.",
                        bundle.name
                    );
                    return Ok(IntegrationAccess {
                        clis: bundle_clis(),
                        mcp_servers: match bundle.mcp_server_id() {
                            Some(id) => {
                                let server = self.server(&id).await?;
                                vec![
                                    self.mcp_access(server, &bundle.integration_id, &preferences)
                                        .await?,
                                ]
                            }
                            None => Vec::new(),
                        },
                        integration_id: bundle.integration_id.clone(),
                    });
                }
                require_enabled(&preferences, &bundle.integration_id)?;
                let clis = if self.integration_ready(bundle, &preferences).await {
                    bundle_clis()
                } else {
                    Vec::new()
                };
                let mut mcp_servers = Vec::new();
                let mut mcp_error = None;
                let remote_server = match self.remote_servers().await {
                    Ok(servers) => servers
                        .into_iter()
                        .find(|s| s.integration_id == bundle.integration_id),
                    Err(error) => {
                        mcp_error = Some(error);
                        None
                    }
                };
                if let Some(server) = remote_server
                    && server.status == ConnectorStatus::Connected
                {
                    match self
                        .mcp_access(server.config(), &bundle.integration_id, &preferences)
                        .await
                    {
                        Ok(id) => mcp_servers.push(id),
                        Err(error) => mcp_error = Some(error),
                    }
                }
                if clis.is_empty() && mcp_servers.is_empty() {
                    if let Some(error) = mcp_error {
                        return Err(error);
                    }
                    bail!(
                        "{} is not connected or installed on this computer.",
                        bundle.name
                    );
                }
                return Ok(IntegrationAccess {
                    clis,
                    mcp_servers,
                    integration_id: bundle.integration_id.clone(),
                });
            }
            let (server, integration_id) = self.requested_mcp_server(request).await?;
            let mcp = self
                .mcp_access(server, &integration_id, &preferences)
                .await?;
            Ok(IntegrationAccess {
                clis: Vec::new(),
                mcp_servers: vec![mcp],
                integration_id,
            })
        })
    }

    fn search<'a>(&'a self, query: &'a str) -> BoxFuture<'a, SearchResults> {
        Box::pin(async move {
            let mut result = SearchResults::default();
            let keywords: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
            let preferences = match self.preferences().await {
                Ok(preferences) => preferences,
                Err(error) => {
                    result
                        .unavailable
                        .push(format!("Integration preferences: {error:#}"));
                    return result;
                }
            };
            let (local, remote, mut hits) = tokio::join!(
                self.host.mcp.run(|store| store.list()),
                self.remote_servers(),
                self.installed_hits(&keywords, &preferences)
            );
            let local = match local {
                Ok(local) => local,
                Err(error) => {
                    result
                        .unavailable
                        .push(format!("Local MCP servers: {error:#}"));
                    Vec::new()
                }
            };
            let remote = match remote {
                Ok(remote) => remote,
                Err(error) => {
                    result
                        .unavailable
                        .push(format!("Remote MCP servers: {error:#}"));
                    self.remote
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone()
                }
            };
            for (_, hit) in &mut hits {
                if remote.iter().any(|server| {
                    server.integration_id == hit.integration && server.is_ready(&preferences)
                }) {
                    hit.status = IntegrationStatus::Connected;
                }
            }
            hits.extend(local_hits(&keywords, &local, &preferences));
            hits.extend(remote_hits(&keywords, &remote, &preferences));
            hits.sort_by_key(|hit| std::cmp::Reverse(hit.0));
            result.results = hits
                .into_iter()
                .take(MAX_SEARCH_RESULTS)
                .map(|(_, hit)| hit)
                .collect();
            result
        })
    }

    fn mcp_server_tools<'a>(
        &'a self,
        server: &'a str,
    ) -> BoxFuture<'a, anyhow::Result<McpServerTools>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            let (server, _, tools) = self.server_tools(server, &preferences).await?;
            Ok(McpServerTools {
                tools: list_tools(&server, &tools),
            })
        })
    }

    fn describe_tools<'a>(
        &'a self,
        paths: &'a [String],
    ) -> BoxFuture<'a, anyhow::Result<ToolDescriptions>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            let preferences = &preferences;
            let paths = paths
                .iter()
                .map(|path| Ok((path.as_str(), tool_path(path)?)))
                .collect::<anyhow::Result<Vec<_>>>()?;
            let ids: BTreeSet<_> = paths.iter().map(|(_, (id, _))| *id).collect();
            let catalogs: HashMap<_, _> = try_join_all(ids.into_iter().map(|id| async move {
                let (server, _, tools) = self.server_tools(id, preferences).await?;
                anyhow::Ok((id, (server, tools)))
            }))
            .await?
            .into_iter()
            .collect();
            let tools = paths
                .into_iter()
                .map(|(path, (id, name))| {
                    let (server, tools) = &catalogs[id];
                    Ok(describe_tool(server, find_tool(tools, path, name)?.clone()))
                })
                .collect::<anyhow::Result<_>>()?;
            Ok(ToolDescriptions { tools })
        })
    }

    fn tool<'a>(&'a self, path: &'a str) -> BoxFuture<'a, anyhow::Result<ServiceTool>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            let (server, _, tool) = self.resolve(path, &preferences).await?;
            Ok(ServiceTool {
                policy: effective_policy(&server, &tool),
                integration: server.connector.name,
                tool: tool.name.into_owned(),
            })
        })
    }

    fn call<'a>(
        &'a self,
        path: &'a str,
        arguments: JsonObject,
        approval: &'a dyn ServiceApproval,
    ) -> BoxFuture<'a, anyhow::Result<Value>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            let (server, client, tool) = self.resolve(path, &preferences).await?;
            ensure!(
                effective_policy(&server, &tool) != ToolPolicy::Disabled,
                "This service tool is disabled in Settings."
            );
            client.call(&tool.name, arguments, approval).await
        })
    }

    fn save_policy<'a>(
        &'a self,
        path: &'a str,
        policy: ToolPolicy,
    ) -> BoxFuture<'a, anyhow::Result<()>> {
        Box::pin(async move {
            let (id, tool) = split_tool_path(path).context("Invalid service tool path.")?;
            set_tool_policy(&self.host, &self.user_id, id, tool, policy).await
        })
    }

    fn integration_name(&self, id: &str) -> Option<String> {
        if let Some(bundle) = integration::built_in(id) {
            return Some(bundle.name.clone());
        }
        if id.starts_with(CUSTOM_LOCAL_PREFIX) {
            return self
                .host
                .mcp
                .get(id)
                .ok()
                .map(|server| server.connector.name);
        }
        self.remote
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|s| s.integration_id == id)
            .map(|s| s.name().to_owned())
    }

    fn uninstall_if_signed_out<'a>(&'a self, id: &'a str) -> BoxFuture<'a, anyhow::Result<()>> {
        Box::pin(async move {
            match integration::built_in(id) {
                Some(bundle) => self.host.uninstall_if_signed_out(&bundle.id).await,
                None => Ok(()),
            }
        })
    }
}

fn find_mcp_server(
    request: &IntegrationRequest,
    local: &[McpServer],
    remote: &[RemoteServer],
) -> anyhow::Result<(McpServer, String)> {
    let mut matches = Vec::new();
    for server in local {
        let matches_request = match request {
            IntegrationRequest::Known(id) => server.connector.id == *id,
            IntegrationRequest::Custom(custom) => {
                same_mcp_endpoint(&server.connector.transport, &custom.transport)
            }
        };
        if matches_request {
            matches.push((server.clone(), server.connector.id.clone()));
        }
    }
    for server in remote {
        let matches_request = match request {
            IntegrationRequest::Known(id) => server.integration_id == *id,
            IntegrationRequest::Custom(custom) => {
                same_mcp_endpoint(&server.config().connector.transport, &custom.transport)
            }
        };
        if matches_request {
            matches.push((server.config(), server.integration_id.clone()));
        }
    }
    ensure!(
        matches.len() <= 1,
        "Multiple MCP servers match this request. Use the exact integration ID to select one."
    );
    matches
        .pop()
        .context("No configured MCP server matches this request.")
}

fn same_mcp_endpoint(left: &McpTransport, right: &McpTransport) -> bool {
    match (left, right) {
        (
            McpTransport::Stdio {
                command: left,
                args: left_args,
                ..
            },
            McpTransport::Stdio {
                command: right,
                args: right_args,
                ..
            },
        ) => left.trim() == right.trim() && left_args == right_args,
        (McpTransport::Http { url: left, .. }, McpTransport::Http { url: right, .. }) => {
            let normalize = |url: &str| {
                let mut url = mcp_http_url(url).ok()?;
                url.set_fragment(None);
                Some(url)
            };
            normalize(left).is_some_and(|left| normalize(right).as_ref() == Some(&left))
        }
        _ => false,
    }
}

fn remote_hits(
    keywords: &[String],
    remote: &[RemoteServer],
    preferences: &[IntegrationPreference],
) -> Vec<(usize, SearchHit)> {
    let configured = remote
        .iter()
        .filter(|server| {
            integration::built_in(&server.integration_id)
                .is_none_or(|bundle| !bundle.has_local_access())
        })
        .map(|server| {
            (
                server.integration_id.as_str(),
                server.name(),
                server.description(),
                integration_status(server.is_ready(preferences)),
            )
        });
    let not_added = integration::bundles()
        .iter()
        .filter(|bundle| bundle.has_remote_mcp() && !bundle.has_local_access())
        .filter(|bundle| {
            !remote
                .iter()
                .any(|server| server.integration_id == bundle.integration_id)
        })
        .map(|bundle| {
            (
                bundle.integration_id.as_str(),
                bundle.name.as_str(),
                bundle.description.as_str(),
                IntegrationStatus::NotConnected,
            )
        });
    configured
        .chain(not_added)
        .filter_map(|(id, name, description, status)| {
            let mut fields = vec![id, name, description];
            if let Some(bundle) = integration::built_in(id) {
                fields.extend(bundle.keywords.iter().map(String::as_str));
            }
            let score = keyword_score(keywords, &fields);
            (score > 0).then(|| {
                (
                    score,
                    SearchHit {
                        integration: id.to_owned(),
                        status,
                        description: description.to_owned(),
                    },
                )
            })
        })
        .collect()
}

fn local_hits(
    keywords: &[String],
    local: &[McpServer],
    preferences: &[IntegrationPreference],
) -> Vec<(usize, SearchHit)> {
    local
        .iter()
        .filter_map(|server| {
            let score = keyword_score(keywords, &[&server.connector.id, &server.connector.name]);
            (score > 0).then(|| {
                (
                    score,
                    SearchHit {
                        integration: server.connector.id.clone(),
                        status: integration_status(enabled(preferences, &server.connector.id)),
                        description: CUSTOM_MCP_DESCRIPTION.into(),
                    },
                )
            })
        })
        .collect()
}

fn tool_path(path: &str) -> anyhow::Result<(&str, &str)> {
    split_tool_path(path).context("Use an MCP tool path from service_describe.")
}

fn find_tool<'a>(tools: &'a [Tool], path: &str, name: &str) -> anyhow::Result<&'a Tool> {
    tools
        .iter()
        .find(|tool| tool.name == name)
        .with_context(|| format!("No service tool has the path '{path}'."))
}

fn list_tools(server: &McpServer, tools: &[Tool]) -> Vec<McpServerTool> {
    tools
        .iter()
        .map(|tool| McpServerTool {
            path: format!("{}/{}", server.connector.id, tool.name),
            policy: effective_policy(server, tool),
        })
        .collect()
}

fn describe_tool(server: &McpServer, tool: Tool) -> ToolDescription {
    ToolDescription {
        path: format!("{}/{}", server.connector.id, tool.name),
        policy: effective_policy(server, &tool),
        description: tool
            .description
            .map(|value| value.into_owned())
            .unwrap_or_default(),
        input_schema: Value::Object((*tool.input_schema).clone()),
        output_schema: tool
            .output_schema
            .map(|value| Value::Object((*value).clone())),
        annotations: tool
            .annotations
            .map(|value| serde_json::to_value(value).expect("serializable annotations")),
    }
}

fn read_only(tool: &Tool) -> bool {
    tool.annotations
        .as_ref()
        .and_then(|hints| hints.read_only_hint)
        == Some(true)
}

fn effective_policy(server: &McpServer, tool: &Tool) -> ToolPolicy {
    server
        .policies
        .get(tool.name.as_ref())
        .copied()
        .unwrap_or_else(|| ToolPolicy::default_for(read_only(tool)))
}

fn keyword_score(keywords: &[String], fields: &[&str]) -> usize {
    let text = fields.join(" ").to_lowercase();
    keywords
        .iter()
        .filter(|keyword| text.contains(keyword.as_str()))
        .count()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerTool {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    read_only: bool,
    destructive: bool,
    policy: ToolPolicy,
}

pub async fn set_tool_policy(
    host: &Host,
    user_id: &str,
    id: &str,
    tool: &str,
    policy: ToolPolicy,
) -> anyhow::Result<()> {
    if let Some(integration_id) = remote_integration_id(id) {
        let _: Value = host
            .convex_client_for(user_id)
            .await?
            .mutate(
                "mcpServers:setPolicy",
                BTreeMap::from([
                    ("integrationId".into(), integration_id.into()),
                    ("tool".into(), tool.to_owned().into()),
                    (
                        "policy".into(),
                        convex::Value::try_from(serde_json::to_value(policy)?)?,
                    ),
                ]),
            )
            .await?;
        return Ok(());
    }
    let (id, tool) = (id.to_owned(), tool.to_owned());
    host.mcp
        .run(move |store| store.set_policy(&id, &tool, policy))
        .await
}

pub async fn list_server_tools(
    host: &Host,
    user_id: &str,
    id: &str,
) -> anyhow::Result<Vec<ServerTool>> {
    if remote_integration_id(id).is_some() {
        host.machines.register(user_id).await?;
    }
    let hub = RunServiceHub::new(host, user_id);
    let server = hub.server(id).await?;
    let (_, tools) = hub.connect_tools(&server).await?;
    Ok(tools
        .into_iter()
        .map(|tool| {
            let read_only = read_only(&tool);
            ServerTool {
                read_only,
                destructive: !read_only
                    && tool
                        .annotations
                        .as_ref()
                        .and_then(|hints| hints.destructive_hint)
                        .unwrap_or(true),
                policy: effective_policy(&server, &tool),
                name: tool.name.into_owned(),
                title: tool.title,
                description: tool.description.map(|value| value.into_owned()),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests;
