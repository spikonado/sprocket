use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, bail, ensure};
use futures::future::{BoxFuture, join_all};
use futures::{FutureExt, StreamExt};
use rmcp::model::Tool;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sprocket_agent::services::{
    Descriptions, IntegrationAccess, IntegrationCli, IntegrationMcpServer, IntegrationMcpTool,
    IntegrationRequest, IntegrationStatus, JsonObject, SearchHit, SearchResults, ServiceHub,
    ServiceTool, SharedServiceHub, ToolDescription, ToolPolicy, Unavailable, mcp_http_url,
    split_tool_path,
};

use crate::Host;
use crate::integration::{self, Bundle, Component};
use crate::integration_preferences::{IntegrationPreference, enabled};
use crate::mcp_client::McpClient;
use crate::mcp_store::{McpConnector, McpServer, McpTransport};

const RETRY_AFTER: Duration = Duration::from_secs(30);
const CLI_STATUS_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_SEARCH_RESULTS: usize = 10;
const REMOTE_TIMEOUT: Duration = Duration::from_secs(5);
const REMOTE_PREFIX: &str = "remote:";
const LIST_REMOTE_SERVERS: &str = "mcpServers:listMine";
const CUSTOM_MCP_DESCRIPTION: &str = "Custom MCP server.";

fn remote_integration_id(id: &str) -> Option<&str> {
    id.strip_prefix(REMOTE_PREFIX)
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
    catalog_id: Option<String>,
    name: String,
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
    fn id(&self) -> String {
        format!("{REMOTE_PREFIX}{}", self.integration_id)
    }

    fn is_ready(&self, id: &str, preferences: &[IntegrationPreference]) -> bool {
        self.status == ConnectorStatus::Connected && enabled(preferences, id)
    }

    fn catalog_bundle(&self) -> Option<&'static Bundle> {
        self.catalog_id
            .as_deref()
            .and_then(integration::bundle)
            .filter(|bundle| has_mcp(bundle))
    }

    fn skill_integrations(&self, id: String) -> Vec<String> {
        let mut ids = vec![id];
        if let Some(bundle) = self.catalog_bundle().filter(|bundle| bundle.installer.is_none()) {
            ids.push(bundle.id.clone());
        }
        ids
    }

    fn access_target(&self) -> (McpServer, Vec<String>) {
        let server = self.config();
        let skills = self.skill_integrations(server.connector.id.clone());
        (server, skills)
    }

    fn config(&self) -> McpServer {
        McpServer {
            connector: McpConnector {
                id: self.id(),
                name: self.name.clone(),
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

struct RunServiceHub {
    host: Host,
    user_id: String,
    subscription: tokio::sync::Mutex<Option<sprocket_convex::Subscription>>,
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
        tracing::warn!("couldn't list local MCP connectors: {error:#}");
        Vec::new()
    });
    let remote = remote.unwrap_or_else(|error| {
        tracing::warn!("couldn't list remote MCP connectors: {error:#}");
        Vec::new()
    });
    let (lines, ready) = ready_integrations(&preferences, bundles, &local, &remote);
    (Arc::new(hub), lines, ready)
}

fn integration_prompt_line(id: &str, name: &str, description: &str, access: &str) -> String {
    format!("{name} (ID `{id}`): {description} Access: {access}.")
}

fn bundle_prompt_line(bundle: &Bundle) -> String {
    let access = bundle
        .components
        .iter()
        .filter_map(|component| match component {
            Component::Cli { command } => Some(format!("CLI `{command}`")),
            Component::Mcp { .. } => Some("MCP".to_string()),
            Component::Skill { .. } => None,
        })
        .collect::<Vec<_>>()
        .join(", ");
    integration_prompt_line(&bundle.id, &bundle.name, &bundle.description, &access)
}

fn cli_commands(bundle: &Bundle) -> impl Iterator<Item = &str> {
    bundle.components.iter().filter_map(|component| match component {
        Component::Cli { command } => Some(command.as_str()),
        _ => None,
    })
}

fn ready_integrations(
    preferences: &[IntegrationPreference],
    bundles: Vec<&Bundle>,
    local: &[McpServer],
    remote: &[RemoteServer],
) -> (Vec<String>, Vec<String>) {
    let (mut lines, mut ready): (Vec<_>, Vec<_>) = bundles
        .into_iter()
        .map(|bundle| (bundle_prompt_line(bundle), bundle.id.clone()))
        .unzip();
    for server in local {
        let McpConnector { id, name, .. } = &server.connector;
        if enabled(preferences, id) {
            lines.push(integration_prompt_line(id, name, CUSTOM_MCP_DESCRIPTION, "MCP"));
            ready.push(id.clone());
        }
    }
    for server in remote {
        let id = server.id();
        if server.is_ready(&id, preferences) {
            let description = server
                .catalog_bundle()
                .map_or(CUSTOM_MCP_DESCRIPTION, |bundle| bundle.description.as_str());
            lines.push(integration_prompt_line(&id, &server.name, description, "MCP"));
            ready.extend(server.skill_integrations(id));
        }
    }
    (lines, ready)
}

impl RunServiceHub {
    async fn mcp_access(
        &self,
        server: McpServer,
        preferences: &[IntegrationPreference],
    ) -> anyhow::Result<IntegrationMcpServer> {
        require_enabled(preferences, &server.connector.id)?;
        let (_, tools) = self.connect_tools(&server).await?;
        let tools = tools
            .into_iter()
            .filter_map(|tool| {
                let policy = effective_policy(&server, &tool);
                (policy != ToolPolicy::Disabled).then(|| IntegrationMcpTool {
                    path: format!("{}/{}", server.connector.id, tool.name),
                    description: tool.description.map(|d| d.into_owned()).unwrap_or_default(),
                    policy,
                })
            })
            .collect();
        Ok(IntegrationMcpServer {
            integration: server.connector.id,
            name: server.connector.name,
            tools,
        })
    }

    async fn requested_mcp_server(
        &self,
        request: &IntegrationRequest,
    ) -> anyhow::Result<(McpServer, Vec<String>)> {
        match request {
            IntegrationRequest::Known(id)
                if remote_integration_id(id).is_some() || integration::bundle(id).is_some() =>
            {
                let remote = self.remote_servers().await?;
                Ok(find_remote_mcp_server(id, &remote)?.access_target())
            }
            IntegrationRequest::Known(id) => Ok(local_access_target(self.server(id).await?)),
            IntegrationRequest::Custom(custom) => match &custom.transport {
                McpTransport::Stdio { .. } => {
                    let local = self.host.mcp.run(|store| store.list()).await?;
                    find_custom_mcp_server(&custom.transport, &local, &[])
                }
                McpTransport::Http { .. } => {
                    let (local, remote) = tokio::join!(
                        self.host.mcp.run(|store| store.list()),
                        self.remote_servers(),
                    );
                    find_custom_mcp_server(&custom.transport, &local?, &remote?)
                }
            },
        }
    }

    async fn ready_bundles(&self, preferences: &[IntegrationPreference]) -> Vec<&'static Bundle> {
        join_all(
            integration::bundles()
                .iter()
                .filter(|bundle| bundle.installer.is_some())
                .map(|bundle| async {
                    self.integration_ready(bundle, preferences).await.then_some(bundle)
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
            subscription: tokio::sync::Mutex::new(None),
            remote: Mutex::default(),
            connections: Mutex::default(),
        }
    }

    async fn preferences(&self) -> anyhow::Result<Vec<IntegrationPreference>> {
        tokio::time::timeout(
            REMOTE_TIMEOUT,
            self.host.integration_preferences(&self.user_id),
        )
        .await
        .context("Integration preferences did not sync in time.")?
    }

    async fn integration_ready(
        &self,
        bundle: &Bundle,
        preferences: &[IntegrationPreference],
    ) -> bool {
        enabled(preferences, &bundle.id)
            && tokio::time::timeout(CLI_STATUS_TIMEOUT, self.host.integration_ready(&bundle.id))
                .await
                .unwrap_or(false)
    }

    async fn remote_servers(&self) -> anyhow::Result<Vec<RemoteServer>> {
        let mut subscription = self.subscription.lock().await;
        let subscribed = match subscription.take() {
            Some(subscribed) => subscribed,
            None => tokio::time::timeout(REMOTE_TIMEOUT, self.subscribe_remote())
                .await
                .with_context(|| {
                    format!(
                        "Remote connectors did not sync within {} seconds.",
                        REMOTE_TIMEOUT.as_secs()
                    )
                })??,
        };
        let subscribed = subscription.insert(subscribed);
        while let Some(update) = subscribed.next().now_or_never() {
            if let Err(error) = self.apply_remote(update) {
                *subscription = None;
                return Err(error);
            }
        }
        Ok(self
            .remote
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone())
    }

    async fn subscribe_remote(&self) -> anyhow::Result<sprocket_convex::Subscription> {
        let mut subscribed = self
            .host
            .convex_client_for(&self.user_id)
            .await?
            .subscribe(LIST_REMOTE_SERVERS, BTreeMap::new())
            .await?;
        self.apply_remote(subscribed.next().await)?;
        Ok(subscribed)
    }

    fn apply_remote(&self, update: Option<convex::FunctionResult>) -> anyhow::Result<()> {
        let update = update.context("Remote connector subscription closed.")?;
        self.update_remote(sprocket_convex::decode_labeled_function_result(
            update,
            LIST_REMOTE_SERVERS,
        )?);
        Ok(())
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
                connections.remove(&previous.id());
            }
        }
        *remote = servers;
    }

    async fn connection(&self, server: &McpServer) -> anyhow::Result<Arc<McpClient>> {
        let remote = match remote_integration_id(&server.connector.id) {
            Some(id) => {
                let remote = self.remote.lock().unwrap_or_else(|e| e.into_inner());
                let remote = remote
                    .iter()
                    .find(|s| s.integration_id == id)
                    .context("Connector was removed.")?;
                ensure!(
                    remote.status == ConnectorStatus::Connected,
                    "{} needs you to connect it in Settings → Connectors.",
                    remote.name
                );
                Some((id, remote.url.clone()))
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
            Some((id, url)) => McpClient::connect_remote(&self.host, &self.user_id, id, url).await,
            None => McpClient::connect(&self.host, server).await,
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

    async fn server(&self, id: &str) -> anyhow::Result<McpServer> {
        if let Some(remote_id) = remote_integration_id(id) {
            return self
                .remote_servers()
                .await?
                .into_iter()
                .find(|s| s.integration_id == remote_id)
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
        let (id, name) =
            split_tool_path(path).context("Use an MCP tool path from service_describe.")?;
        let (server, client, tools) = self.server_tools(id, preferences).await?;
        let tool = tools
            .into_iter()
            .find(|tool| tool.name == name)
            .with_context(|| format!("No service tool has the path '{path}'."))?;
        Ok((server, client, tool))
    }

    async fn server_tools(
        &self,
        id: &str,
        preferences: &[IntegrationPreference],
    ) -> anyhow::Result<(McpServer, Arc<McpClient>, Vec<Tool>)> {
        ensure!(
            enabled(preferences, id),
            "This integration is disabled in Settings."
        );
        let server = self.server(id).await?;
        let client = self.connection(&server).await?;
        let tools = client.tools().await?;
        Ok((server, client, tools))
    }

    async fn installed_hits(
        &self,
        keywords: &[String],
        preferences: &[IntegrationPreference],
    ) -> Vec<(usize, SearchHit)> {
        join_all(integration::bundles().iter().filter_map(|bundle| {
            bundle.installer.as_ref()?;
            let mut fields = vec![bundle.id.as_str(), &bundle.name, &bundle.description];
            fields.extend(bundle.components.iter().filter_map(|component| {
                if let Component::Cli { command, .. } = component {
                    Some(command.as_str())
                } else {
                    None
                }
            }));
            let score = keyword_score(keywords, &fields);
            if score == 0 {
                return None;
            }
            Some(async move {
                let status = if self.integration_ready(bundle, preferences).await {
                    IntegrationStatus::Connected
                } else {
                    IntegrationStatus::NotConnected
                };
                (
                    score,
                    SearchHit {
                        integration: bundle.id.clone(),
                        name: bundle.name.clone(),
                        status,
                        description: bundle.description.clone(),
                    },
                )
            })
        }))
        .await
    }

    async fn describe_tools(
        &self,
        paths: &[String],
        preferences: &[IntegrationPreference],
    ) -> Descriptions {
        let mut result = Descriptions::default();
        for (path, id, resolved) in join_all(paths.iter().map(|path| async move {
            let id = split_tool_path(path).map_or(path.as_str(), |(id, _)| id);
            (path, id, self.server_tools(id, preferences).await)
        }))
        .await
        {
            match resolved {
                Ok((server, _, tools)) => {
                    let descriptions = describe_server_tools(path, &server, tools);
                    if descriptions.is_empty() {
                        result.missing.push(path.clone());
                    }
                    result.tools.extend(descriptions);
                }
                Err(error) => result.unavailable.push(Unavailable {
                    integration: Some(id.to_string()),
                    error: format!("{error:#}"),
                }),
            }
        }
        result
    }
}

impl ServiceHub for RunServiceHub {
    fn integration_access<'a>(
        &'a self,
        request: &'a IntegrationRequest,
    ) -> BoxFuture<'a, anyhow::Result<IntegrationAccess>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            if let IntegrationRequest::Known(id) = request
                && let Some(bundle) = integration::bundle(id).filter(|b| b.installer.is_some())
            {
                ensure!(
                    self.integration_ready(bundle, &preferences).await,
                    "{} is not enabled and ready on this computer.",
                    bundle.name
                );
                return Ok(IntegrationAccess {
                    integration: bundle.id.clone(),
                    clis: bundle
                        .components
                        .iter()
                        .filter_map(|component| match component {
                            Component::Cli { command } => Some(IntegrationCli {
                                command: command.clone(),
                            }),
                            _ => None,
                        })
                        .collect(),
                    mcp_servers: Vec::new(),
                    skill_integrations: vec![bundle.id.clone()],
                });
            }
            let (server, skill_integrations) = self.requested_mcp_server(request).await?;
            let mcp = self.mcp_access(server, &preferences).await?;
            Ok(IntegrationAccess {
                integration: mcp.integration.clone(),
                clis: Vec::new(),
                mcp_servers: vec![mcp],
                skill_integrations,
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
                    result.unavailable.push(Unavailable {
                        integration: None,
                        error: format!("Integration preferences: {error:#}"),
                    });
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
                    result.unavailable.push(Unavailable {
                        integration: None,
                        error: format!("Local MCP connectors: {error:#}"),
                    });
                    Vec::new()
                }
            };
            let remote = match remote {
                Ok(remote) => remote,
                Err(error) => {
                    result.unavailable.push(Unavailable {
                        integration: None,
                        error: format!("Remote MCP connectors: {error:#}"),
                    });
                    self.remote
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone()
                }
            };
            hits.extend(local_hits(&keywords, &local, &preferences));
            hits.extend(connector_hits(&keywords, &remote, &preferences));
            hits.sort_by_key(|hit| std::cmp::Reverse(hit.0));
            result.results = hits
                .into_iter()
                .take(MAX_SEARCH_RESULTS)
                .map(|(_, hit)| hit)
                .collect();
            result
        })
    }

    fn describe<'a>(&'a self, paths: &'a [String]) -> BoxFuture<'a, Descriptions> {
        Box::pin(async move {
            let preferences = match self.preferences().await {
                Ok(preferences) => preferences,
                Err(error) => {
                    return Descriptions {
                        unavailable: vec![Unavailable {
                            integration: None,
                            error: format!("Integration preferences: {error:#}"),
                        }],
                        ..Descriptions::default()
                    };
                }
            };
            self.describe_tools(paths, &preferences).await
        })
    }

    fn tool<'a>(&'a self, path: &'a str) -> BoxFuture<'a, anyhow::Result<ServiceTool>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            let (server, _, tool) = self.resolve(path, &preferences).await?;
            Ok(ServiceTool {
                policy: effective_policy(&server, &tool),
                connector: server.connector.name,
                tool: tool.name.into_owned(),
            })
        })
    }

    fn call<'a>(
        &'a self,
        path: &'a str,
        arguments: JsonObject,
    ) -> BoxFuture<'a, anyhow::Result<Value>> {
        Box::pin(async move {
            let preferences = self.preferences().await?;
            let (server, client, tool) = self.resolve(path, &preferences).await?;
            ensure!(
                effective_policy(&server, &tool) != ToolPolicy::Disabled,
                "This service tool is disabled in Settings."
            );
            client.call(&tool.name, arguments).await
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
        if let Some(bundle) = integration::bundle(id) {
            return Some(bundle.name.clone());
        }
        let remote_id = remote_integration_id(id)?;
        self.remote
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|s| s.integration_id == remote_id)
            .map(|s| s.name.clone())
    }
}

fn requested_mcp_server(
    request: &IntegrationRequest,
    local: &[McpServer],
    remote: &[RemoteServer],
) -> anyhow::Result<(McpServer, Vec<String>)> {
    let mut matches = Vec::new();
    for server in local {
        let matches_request = match request {
            IntegrationRequest::Known(id) => server.connector.id == *id,
            IntegrationRequest::Custom(custom) => {
                same_mcp_endpoint(&server.connector.transport, &custom.transport)
            }
        };
        if matches_request {
            matches.push((server.clone(), vec![server.connector.id.clone()]));
        }
    }
    for server in remote {
        let matches_request = match request {
            IntegrationRequest::Known(id) => match remote_integration_id(id) {
                Some(remote_id) => server.integration_id == remote_id,
                None => server.catalog_id.as_deref() == Some(id),
            },
            IntegrationRequest::Custom(custom) => {
                same_mcp_endpoint(&server.config().connector.transport, &custom.transport)
            }
        };
        if matches_request {
            let mut skill_integrations = vec![server.id()];
            if let Some(bundle) = server
                .catalog_id
                .as_deref()
                .and_then(integration::bundle)
                .filter(|bundle| bundle.installer.is_none())
            {
                skill_integrations.push(bundle.id.clone());
            }
            matches.push((server.config(), skill_integrations));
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
                let mut url = sprocket_agent::services::mcp_http_url(url).ok()?;
                url.set_fragment(None);
                Some(url)
            };
            normalize(left).is_some_and(|left| normalize(right).as_ref() == Some(&left))
        }
        _ => false,
    }
}

fn has_mcp(bundle: &Bundle) -> bool {
    bundle
        .components
        .iter()
        .any(|component| matches!(component, Component::Mcp { .. }))
}

fn connector_hits(
    keywords: &[String],
    remote: &[RemoteServer],
    preferences: &[IntegrationPreference],
) -> Vec<(usize, SearchHit)> {
    let configured = remote.iter().map(|server| {
        let id = server.id();
        let catalog = server
            .catalog_id
            .as_deref()
            .and_then(integration::bundle)
            .filter(|bundle| has_mcp(bundle));
        let status = if server.status == ConnectorStatus::Connected && enabled(preferences, &id) {
            IntegrationStatus::Connected
        } else {
            IntegrationStatus::NotConnected
        };
        (id, &server.name, catalog, status)
    });
    let not_added = integration::bundles()
        .iter()
        .filter(|bundle| has_mcp(bundle))
        .filter(|bundle| bundle.installer.is_none())
        .filter(|connector| {
            !remote
                .iter()
                .any(|server| server.catalog_id.as_deref() == Some(connector.id.as_str()))
        })
        .map(|connector| {
            (
                connector.id.clone(),
                &connector.name,
                Some(connector),
                IntegrationStatus::NotConnected,
            )
        });
    configured
        .chain(not_added)
        .filter_map(|(id, name, catalog, status)| {
            let score = keyword_score(
                keywords,
                &[
                    &id,
                    name,
                    catalog.map_or("", |c| &c.id),
                    catalog.map_or("", |c| &c.name),
                    catalog.map_or("", |c| &c.description),
                ],
            );
            (score > 0).then(|| {
                (
                    score,
                    SearchHit {
                        integration: id,
                        name: name.clone(),
                        status,
                        description: catalog
                            .map_or("Remote MCP server.", |bundle| bundle.description.as_str())
                            .to_string(),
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
                        name: server.connector.name.clone(),
                        status: if enabled(preferences, &server.connector.id) {
                            IntegrationStatus::Connected
                        } else {
                            IntegrationStatus::NotConnected
                        },
                        description: "MCP server configured on this computer.".into(),
                    },
                )
            })
        })
        .collect()
}

fn describe_server_tools(path: &str, server: &McpServer, tools: Vec<Tool>) -> Vec<ToolDescription> {
    let name = split_tool_path(path).map(|(_, name)| name);
    tools
        .into_iter()
        .filter(|tool| name.is_none_or(|name| tool.name == name))
        .filter_map(|tool| {
            let policy = effective_policy(server, &tool);
            (policy != ToolPolicy::Disabled).then(|| ToolDescription {
                path: format!("{}/{}", server.connector.id, tool.name),
                policy,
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
            })
        })
        .collect()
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
    if let Some(id) = remote_integration_id(id) {
        let _: Value = host
            .convex_client_for(user_id)
            .await?
            .mutate(
                "mcpServers:setPolicy",
                BTreeMap::from([
                    ("integrationId".into(), id.to_owned().into()),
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
    let client = hub.connection(&server).await?;
    Ok(client
        .tools()
        .await?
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
