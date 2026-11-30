use super::*;
use crate::mcp_store::{McpConnector, McpTransport};

#[test]
fn connection_results_resolve_actual_ids_without_guessing_slugs() {
    let custom = |value| serde_json::from_value::<IntegrationRequest>(value).unwrap();
    let local = McpServer {
        connector: McpConnector {
            id: "work-tracker-2".into(),
            name: "Work tracker".into(),
            transport: McpTransport::Stdio {
                command: "tracker-mcp".into(),
                args: vec!["--work".into()],
                env: vec!["TOKEN".into()],
            },
        },
        policies: Default::default(),
    };
    let mut remote = remote_server(Some("atlassian"), "connected");
    remote.integration_id = "work-tracker-2".into();
    let locals = [local.clone()];
    let remotes = [remote.clone()];
    let stdio = custom(serde_json::json!({
        "name": "Work tracker", "type": "stdio", "command": " tracker-mcp ", "args": ["--work"], "env": ["TOKEN"]
    }));
    let http = custom(serde_json::json!({
        "name": "Work tracker", "type": "http", "url": "https://WORK.example:443/mcp#setup"
    }));
    for request in [
        stdio.clone(),
        IntegrationRequest::Known(local.connector.id.clone()),
    ] {
        let (server, skills) = requested_mcp_server(&request, &locals, &remotes).unwrap();
        assert_eq!(server.connector.id, "work-tracker-2");
        assert_eq!(skills, ["work-tracker-2"]);
    }
    for request in [
        http,
        IntegrationRequest::Known("atlassian".into()),
        IntegrationRequest::Known("remote:work-tracker-2".into()),
    ] {
        let (server, skills) = requested_mcp_server(&request, &locals, &remotes).unwrap();
        assert_eq!(server.connector.id, "remote:work-tracker-2");
        assert_eq!(skills, ["remote:work-tracker-2", "atlassian"]);
    }
    assert!(
        requested_mcp_server(
            &IntegrationRequest::Known("notion".into()),
            &locals,
            &remotes
        )
        .is_err()
    );
    let mut other = local;
    other.connector.id = "work-tracker-3".into();
    let error = requested_mcp_server(&stdio, &[locals[0].clone(), other], &remotes).unwrap_err();
    assert!(error.to_string().contains("exact integration ID"));
    remote.catalog_id = None;
    assert!(
        requested_mcp_server(
            &IntegrationRequest::Known("atlassian".into()),
            &[],
            &[remote]
        )
        .is_err()
    );
}

#[tokio::test]
async fn connection_access_requires_live_discovery_and_reports_allowed_tool_paths() {
    use axum::{Json, routing::post};
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    let fail = Arc::new(AtomicBool::new(true));
    let lists = Arc::new(AtomicUsize::new(0));
    let app = axum::Router::new().route("/", post({
        let fail = fail.clone();
        let lists = lists.clone();
        move |Json(request): Json<Value>| {
            let fail = fail.clone();
            let lists = lists.clone();
            async move {
                let result = match request["method"].as_str().unwrap() {
                    "server/discover" => json!({
                        "resultType": "complete", "supportedVersions": ["2026-07-28"],
                        "capabilities": { "tools": {} }, "ttlMs": 0, "cacheScope": "private"
                    }),
                    "tools/list" => {
                        lists.fetch_add(1, Ordering::SeqCst);
                        if fail.load(Ordering::SeqCst) {
                            return Json(json!({ "jsonrpc": "2.0", "id": request["id"],
                                "error": { "code": -32603, "message": "Discovery unavailable" }
                            }));
                        }
                        json!({ "tools": [
                            { "name": "dir/read", "description": "Read files", "inputSchema": { "type": "object" }, "annotations": { "readOnlyHint": true } },
                            { "name": "write", "inputSchema": { "type": "object" } },
                            { "name": "hidden", "inputSchema": { "type": "object" } }
                        ] })
                    }
                    _ => return Json(json!({ "jsonrpc": "2.0", "id": request["id"],
                        "error": { "code": -32601, "message": "Method not found" }
                    })),
                };
                Json(json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }))
            }
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let hub = RunServiceHub::new(&host, "user");
    let server = McpServer {
        connector: McpConnector {
            id: "local-files-2".into(),
            name: "Files".into(),
            transport: McpTransport::Http {
                url,
                headers: vec![],
            },
        },
        policies: BTreeMap::from([("hidden".into(), ToolPolicy::Disabled)]),
    };
    let disabled = [IntegrationPreference {
        id: server.connector.id.clone(),
        enabled: false,
    }];
    assert!(
        hub.mcp_access(server.clone(), &disabled)
            .await
            .unwrap_err()
            .to_string()
            .contains("disabled")
    );
    assert!(hub.connections.lock().unwrap().is_empty());
    assert!(
        hub.mcp_access(server.clone(), &[])
            .await
            .unwrap_err()
            .to_string()
            .contains("Discovery unavailable")
    );
    fail.store(false, Ordering::SeqCst);
    let access = hub.mcp_access(server, &[]).await.unwrap();
    assert_eq!(lists.load(Ordering::SeqCst), 2);
    assert_eq!(access.integration, "local-files-2");
    assert_eq!(access.tools.len(), 2);
    assert_eq!(access.tools[0].path, "local-files-2/dir/read");
    assert_eq!(access.tools[0].policy, ToolPolicy::Enabled);
    assert_eq!(access.tools[1].path, "local-files-2/write");
    assert_eq!(access.tools[1].policy, ToolPolicy::Ask);

    let remote = remote_server(Some("atlassian"), "needs_auth");
    let config = remote.config();
    hub.update_remote(vec![remote]);
    assert!(
        hub.mcp_access(config, &[])
            .await
            .unwrap_err()
            .to_string()
            .contains("needs you to connect")
    );
    task.abort();
}

#[test]
fn unannotated_tools_need_approval_and_saved_policy_wins() {
    let mut server = McpServer {
        connector: McpConnector {
            id: "files".into(),
            name: "Files".into(),
            transport: McpTransport::Stdio {
                command: "files".into(),
                args: vec![],
                env: vec![],
            },
        },
        policies: Default::default(),
    };
    let mut tool = Tool::new("read", "Read files", serde_json::Map::new());
    assert_eq!(effective_policy(&server, &tool), ToolPolicy::Ask);
    tool.annotations = Some(rmcp::model::ToolAnnotations::new().read_only(true));
    assert_eq!(effective_policy(&server, &tool), ToolPolicy::Enabled);
    server.policies.insert("read".into(), ToolPolicy::Disabled);
    assert_eq!(effective_policy(&server, &tool), ToolPolicy::Disabled);

    let remote = RemoteServer {
        integration_id: server.connector.id.clone(),
        catalog_id: None,
        name: "Files".into(),
        url: "https://files.example/mcp".into(),
        header_names: vec![],
        status: ConnectorStatus::Connected,
        policies: vec![RemotePolicy {
            tool: "read".into(),
            policy: ToolPolicy::Ask,
        }],
    }
    .config();
    let tools = [server, remote].map(|s| {
        (
            format!("{}/dir/read", s.connector.id),
            effective_policy(&s, &tool),
        )
    });
    let paths: HashMap<_, _> = tools.into_iter().collect();
    assert_eq!(paths.len(), 2);
    assert_eq!(paths["files/dir/read"], ToolPolicy::Disabled);
    assert_eq!(paths["remote:files/dir/read"], ToolPolicy::Ask);
    assert_eq!(
        split_tool_path("remote:files/dir/read"),
        Some(("remote:files", "dir/read"))
    );
}

fn remote_server(catalog_id: Option<&str>, status: &str) -> RemoteServer {
    serde_json::from_value(serde_json::json!({
        "integrationId": "atlassian",
        "catalogId": catalog_id,
        "name": "Work tracker",
        "url": "https://work.example/mcp",
        "headerNames": [],
        "status": status,
        "policies": []
    }))
    .unwrap()
}

#[tokio::test]
async fn workspace_advertises_only_enabled_ready_integrations_without_connecting_mcp() {
    let kicad = integration::bundle("kicad").unwrap();
    let cli = bundle_prompt_line(kicad);
    assert!(cli.starts_with("KiCad (ID `kicad`): "));
    assert!(cli.contains(&kicad.description));
    assert!(cli.contains("Access: CLI `kicad-cli`"));

    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let hub = RunServiceHub::new(&host, "user");
    let local = McpServer {
        connector: McpConnector {
            id: "local-files".into(),
            name: "Local files".into(),
            transport: McpTransport::Stdio {
                command: "/nonexistent/mcp-server".into(),
                args: vec![],
                env: vec![],
            },
        },
        policies: Default::default(),
    };
    let mut disabled_local = local.clone();
    disabled_local.connector.id = "disabled-files".into();
    let connected = remote_server(Some("atlassian"), "connected");
    let mut custom = remote_server(None, "connected");
    custom.integration_id = "custom".into();
    custom.name = "Custom tools".into();
    let mut needs_auth = remote_server(Some("notion"), "needs_auth");
    needs_auth.integration_id = "auth-pending".into();
    let mut disabled_remote = remote_server(Some("linear"), "connected");
    disabled_remote.integration_id = "disabled-remote".into();
    let preferences = integration::bundles()
        .iter()
        .filter(|bundle| bundle.installer.is_some())
        .map(|bundle| bundle.id.clone())
        .chain([disabled_local.connector.id.clone(), disabled_remote.id()])
        .map(|id| IntegrationPreference { id, enabled: false })
        .collect::<Vec<_>>();

    let (instructions, ready) = hub
        .ready_integrations(
            &preferences,
            &[local, disabled_local],
            &[connected, custom, needs_auth, disabled_remote],
        )
        .await;
    assert_eq!(
        ready,
        [
            "local-files",
            "remote:atlassian",
            "atlassian",
            "remote:custom"
        ]
    );
    assert_eq!(instructions.len(), 3);
    assert_eq!(
        instructions[0],
        "Local files (ID `local-files`): Custom MCP server. Access: MCP."
    );
    assert!(instructions[1].starts_with("Work tracker (ID `remote:atlassian`): "));
    assert!(instructions[1].contains(&integration::bundle("atlassian").unwrap().description));
    assert!(instructions[1].ends_with("Access: MCP."));
    assert_eq!(
        instructions[2],
        "Custom tools (ID `remote:custom`): Custom MCP server. Access: MCP."
    );
    assert!(hub.connections.lock().unwrap().is_empty());
}

fn not_connected(query: &str, remote: &[RemoteServer]) -> Vec<String> {
    let keywords = query
        .split_whitespace()
        .map(str::to_lowercase)
        .collect::<Vec<_>>();
    connector_hits(&keywords, remote, &[])
        .into_iter()
        .filter(|(_, hit)| hit.status == IntegrationStatus::NotConnected)
        .map(|(_, hit)| hit.integration)
        .collect()
}

#[test]
fn catalog_search_reuses_remote_request_until_auth_completes() {
    let mut remote = remote_server(Some("atlassian"), "needs_auth");
    remote.integration_id = "work-tracker-2".into();
    for query in ["atlassian", "Rovo", "Jira", "work-tracker-2"] {
        assert_eq!(
            not_connected(query, std::slice::from_ref(&remote)),
            ["remote:work-tracker-2"]
        );
    }
    assert!(remote.ready_integration_ids(&[]).is_empty());

    remote.status = ConnectorStatus::Connected;
    assert!(not_connected("Jira", std::slice::from_ref(&remote)).is_empty());
    let hits = connector_hits(&["jira".into()], std::slice::from_ref(&remote), &[]);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].1.integration, "remote:work-tracker-2");
    assert_eq!(hits[0].1.name, "Work tracker");
    assert_eq!(hits[0].1.status, IntegrationStatus::Connected);
    assert!(hits[0].1.description.contains("Jira"));
    assert_eq!(
        remote.ready_integration_ids(&[]),
        ["remote:work-tracker-2", "atlassian"]
    );

    let preferences = [IntegrationPreference {
        id: remote.id(),
        enabled: false,
    }];
    assert!(remote.ready_integration_ids(&preferences).is_empty());
    let hits = connector_hits(&["jira".into()], &[remote], &preferences);
    assert_eq!(hits[0].1.integration, "remote:work-tracker-2");
    assert_eq!(hits[0].1.status, IntegrationStatus::NotConnected);
    assert_eq!(hits.len(), 1);
}

#[test]
fn remote_slug_does_not_suppress_an_unrelated_catalog_service() {
    for catalog_id in [None, Some("notion")] {
        let remote = remote_server(catalog_id, "connected");
        assert_eq!(
            not_connected("Jira", std::slice::from_ref(&remote)),
            ["atlassian"]
        );
        if catalog_id.is_some() {
            assert!(not_connected("notion", &[remote]).is_empty());
        }
    }
}

#[tokio::test]
async fn connector_requests_resolve_catalog_ids_and_remote_ids_separately() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let hub = RunServiceHub::new(&host, "user");
    hub.update_remote(vec![remote_server(Some("notion"), "needs_auth")]);

    assert_eq!(
        hub.integration_name("atlassian").as_deref(),
        Some("Atlassian Rovo")
    );
    assert_eq!(hub.integration_name("notion").as_deref(), Some("Notion"));
    assert_eq!(
        hub.integration_name("remote:atlassian").as_deref(),
        Some("Work tracker")
    );
    assert_eq!(hub.integration_name("github").as_deref(), Some("GitHub"));
    assert_eq!(hub.integration_name("remote:notion"), None);
    assert_eq!(hub.integration_name("unknown"), None);

    let preferences = [
        IntegrationPreference {
            id: "github".into(),
            enabled: false,
        },
        IntegrationPreference {
            id: "remote:atlassian".into(),
            enabled: false,
        },
        IntegrationPreference {
            id: "local-files".into(),
            enabled: false,
        },
    ];
    for path in ["remote:atlassian/read", "local-files/read"] {
        let error = hub.resolve(path, &preferences).await.err().unwrap();
        assert!(error.to_string().contains("integration is disabled"));
    }
    assert!(hub.connections.lock().unwrap().is_empty());

    let error = hub
        .resolve("new-files/read", &preferences)
        .await
        .err()
        .unwrap();
    assert!(
        error
            .to_string()
            .contains("No MCP server has the ID 'new-files'")
    );

    let mut remote = remote_server(Some("github"), "connected");
    remote.integration_id = "github".into();
    remote.name = "Remote GitHub".into();
    assert_eq!(
        remote.ready_integration_ids(&preferences),
        ["remote:github"]
    );
    let hits = connector_hits(&["github".into()], &[remote], &preferences);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].1.integration, "remote:github");
    assert_eq!(hits[0].1.name, "Remote GitHub");
    assert_eq!(hits[0].1.status, IntegrationStatus::Connected);
}

#[tokio::test]
async fn integration_search_returns_one_entry_per_bundle_and_configured_mcp_server() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let hub = RunServiceHub::new(&host, "user");
    let preferences = [IntegrationPreference {
        id: "kicad".into(),
        enabled: false,
    }];
    let hits = hub.installed_hits(&["kicad".into()], &preferences).await;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].1.integration, "kicad");
    assert_eq!(hits[0].1.name, "KiCad");
    assert_eq!(hits[0].1.status, IntegrationStatus::NotConnected);
    assert!(hits[0].1.description.contains("PCB"));

    let server = McpServer {
        connector: McpConnector {
            id: "files".into(),
            name: "Files".into(),
            transport: McpTransport::Stdio {
                command: "/nonexistent/mcp-server".into(),
                args: vec![],
                env: vec![],
            },
        },
        policies: Default::default(),
    };
    for (preferences, status) in [
        (vec![], IntegrationStatus::Connected),
        (
            vec![IntegrationPreference {
                id: "files".into(),
                enabled: false,
            }],
            IntegrationStatus::NotConnected,
        ),
    ] {
        let hits = local_hits(
            &["files".into()],
            std::slice::from_ref(&server),
            &preferences,
        );
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].1.integration, "files");
        assert_eq!(hits[0].1.name, "Files");
        assert_eq!(hits[0].1.status, status);
        assert!(!hits[0].1.description.is_empty());
    }
    assert!(hub.connections.lock().unwrap().is_empty());
}

#[test]
fn mcp_discovery_describes_enabled_tools_and_still_accepts_exact_paths() {
    let mut server = McpServer {
        connector: McpConnector {
            id: "remote:files".into(),
            name: "Files".into(),
            transport: McpTransport::Http {
                url: "https://files.example/mcp".into(),
                headers: vec![],
            },
        },
        policies: Default::default(),
    };
    server
        .policies
        .insert("delete".into(), ToolPolicy::Disabled);
    let mut read = Tool::new(
        "dir/read",
        "Read a file",
        serde_json::from_value::<JsonObject>(serde_json::json!({
            "type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]
        }))
        .unwrap(),
    );
    read.annotations = Some(rmcp::model::ToolAnnotations::new().read_only(true));
    let tools = vec![
        read,
        Tool::new("delete", "Delete a file", JsonObject::new()),
    ];
    for path in ["remote:files", "remote:files/dir/read"] {
        let described = describe_server_tools(path, &server, tools.clone());
        assert_eq!(described.len(), 1);
        assert_eq!(described[0].path, "remote:files/dir/read");
        assert_eq!(described[0].description, "Read a file");
        assert_eq!(described[0].policy, ToolPolicy::Enabled);
        assert_eq!(described[0].input_schema["required"][0], "path");
    }
}

#[tokio::test]
async fn discovery_reports_preference_and_connection_failures_instead_of_missing_tools() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let hub = RunServiceHub::new(&host, "user");
    let search = hub.search("files").await;
    assert_eq!(search.unavailable.len(), 1);
    assert!(
        search.unavailable[0]
            .error
            .contains("Integration preferences")
    );
    let described = hub.describe(&["files".into()]).await;
    assert!(described.missing.is_empty());
    assert_eq!(described.unavailable.len(), 1);
    assert!(
        described.unavailable[0]
            .error
            .contains("Integration preferences")
    );

    let connector = host
        .mcp
        .add(
            "Files",
            crate::mcp_store::NewMcpTransport::Stdio {
                command: directory
                    .path()
                    .join("missing-mcp-server")
                    .display()
                    .to_string(),
                args: vec![],
                env: Default::default(),
            },
        )
        .unwrap();
    let described = hub.describe_tools(&[connector.id.clone()], &[]).await;
    assert!(described.missing.is_empty());
    assert_eq!(described.unavailable.len(), 1);
    assert_eq!(
        described.unavailable[0].integration.as_deref(),
        Some(connector.id.as_str())
    );
    assert!(
        described.unavailable[0]
            .error
            .contains("Could not connect to MCP server 'Files'")
    );
}
