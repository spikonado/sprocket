use super::*;
use crate::mcp_store::{McpConnector, McpTransport};

fn test_host(directory: &tempfile::TempDir) -> Host {
    Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap()
}

fn remote_server(integration_id: &str, name: Option<&str>, status: &str) -> RemoteServer {
    serde_json::from_value(serde_json::json!({
        "integrationId": integration_id,
        "name": name,
        "url": "https://work.example/mcp",
        "headerNames": [],
        "status": status,
        "policies": []
    }))
    .unwrap()
}

fn local_server(id: &str, name: &str) -> McpServer {
    McpServer {
        connector: McpConnector {
            id: id.into(),
            name: name.into(),
            transport: McpTransport::Stdio {
                command: "tracker-mcp".into(),
                args: vec!["--work".into()],
                env: vec!["TOKEN".into()],
            },
        },
        policies: Default::default(),
    }
}

#[test]
fn connection_results_resolve_actual_ids_without_guessing_slugs() {
    let custom = |value| serde_json::from_value::<IntegrationRequest>(value).unwrap();
    let local = local_server("custom:local:work-tracker", "Work tracker");
    let built_in = remote_server("built-in:atlassian", None, "connected");
    let mut custom_remote = remote_server("custom:work-tracker", Some("Work tracker"), "connected");
    custom_remote.url = "https://custom.example/mcp".into();
    let locals = [local.clone()];
    let remotes = [built_in, custom_remote];
    let stdio = custom(serde_json::json!({
        "name": "Work tracker", "type": "stdio", "command": " tracker-mcp ", "args": ["--work"], "env": ["TOKEN"]
    }));
    let http = custom(serde_json::json!({
        "name": "Work tracker", "type": "http", "url": "https://CUSTOM.example:443/mcp#setup"
    }));
    let cases = [
        (
            stdio.clone(),
            "custom:local:work-tracker",
            "custom:local:work-tracker",
        ),
        (
            IntegrationRequest::Known("custom:local:work-tracker".into()),
            "custom:local:work-tracker",
            "custom:local:work-tracker",
        ),
        (http, "custom:work-tracker", "custom:work-tracker"),
        (
            IntegrationRequest::Known("custom:work-tracker".into()),
            "custom:work-tracker",
            "custom:work-tracker",
        ),
        (
            IntegrationRequest::Known("built-in:atlassian".into()),
            "built-in:atlassian",
            "built-in:atlassian",
        ),
    ];
    for (request, server_id, integration_id) in cases {
        let (server, integration) = find_mcp_server(&request, &locals, &remotes).unwrap();
        assert_eq!(server.connector.id, server_id);
        assert_eq!(integration, integration_id);
    }
    assert!(
        find_mcp_server(
            &IntegrationRequest::Known("built-in:notion".into()),
            &locals,
            &remotes
        )
        .is_err()
    );
    let other = local_server("custom:local:other-tracker", "Other tracker");
    let error = find_mcp_server(&stdio, &[local, other], &remotes).unwrap_err();
    assert!(error.to_string().contains("exact integration ID"));
}

#[test]
fn built_in_server_ids_map_back_to_their_integration_rows() {
    assert_eq!(
        remote_integration_id("built-in:atlassian").as_deref(),
        Some("built-in:atlassian")
    );
    assert_eq!(
        remote_integration_id("custom:files").as_deref(),
        Some("custom:files")
    );
    assert_eq!(remote_integration_id("custom:local:files"), None);
    assert_eq!(remote_integration_id("built-in:local:solidcraft"), None);
    assert_eq!(remote_integration_id("built-in:github"), None);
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
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    let server = McpServer {
        connector: McpConnector {
            id: "custom:local:files".into(),
            name: "Files".into(),
            transport: McpTransport::Http {
                url,
                headers: vec![],
            },
        },
        policies: BTreeMap::from([("hidden".into(), ToolPolicy::Disabled)]),
    };
    let id = server.connector.id.clone();
    let disabled = [IntegrationPreference {
        id: id.clone(),
        enabled: false,
    }];
    assert!(
        hub.mcp_access(server.clone(), &id, &disabled)
            .await
            .unwrap_err()
            .to_string()
            .contains("disabled")
    );
    assert!(hub.connections.lock().unwrap().is_empty());
    assert!(
        hub.mcp_access(server.clone(), &id, &[])
            .await
            .unwrap_err()
            .to_string()
            .contains("Discovery unavailable")
    );
    fail.store(false, Ordering::SeqCst);
    let server_id = hub.mcp_access(server, &id, &[]).await.unwrap();
    assert_eq!(lists.load(Ordering::SeqCst), 2);
    assert_eq!(server_id, "custom:local:files");

    let remote = remote_server("built-in:atlassian", None, "needs_auth");
    let config = remote.config();
    hub.update_remote(vec![remote]);
    assert!(
        hub.mcp_access(config, "built-in:atlassian", &[])
            .await
            .unwrap_err()
            .to_string()
            .contains("Atlassian Rovo needs you to connect")
    );
    task.abort();
}

#[test]
fn unannotated_tools_need_approval_and_saved_policy_wins() {
    let mut server = local_server("custom:local:files", "Files");
    let mut tool = Tool::new("read", "Read files", serde_json::Map::new());
    assert_eq!(effective_policy(&server, &tool), ToolPolicy::Ask);
    tool.annotations = Some(rmcp::model::ToolAnnotations::new().read_only(true));
    assert_eq!(effective_policy(&server, &tool), ToolPolicy::Enabled);
    server.policies.insert("read".into(), ToolPolicy::Disabled);
    assert_eq!(effective_policy(&server, &tool), ToolPolicy::Disabled);

    let mut remote = remote_server("custom:files", Some("Files"), "connected");
    remote.policies = vec![RemotePolicy {
        tool: "read".into(),
        policy: ToolPolicy::Ask,
    }];
    let tools = [server, remote.config()].map(|s| {
        (
            format!("{}/dir/read", s.connector.id),
            effective_policy(&s, &tool),
        )
    });
    let paths: HashMap<_, _> = tools.into_iter().collect();
    assert_eq!(paths.len(), 2);
    assert_eq!(paths["custom:local:files/dir/read"], ToolPolicy::Disabled);
    assert_eq!(paths["custom:files/dir/read"], ToolPolicy::Ask);
    assert_eq!(
        split_tool_path("custom:local:files/dir/read"),
        Some(("custom:local:files", "dir/read"))
    );
}

#[tokio::test]
async fn convex_is_discoverable_after_its_managed_install() {
    let directory = tempfile::tempdir().unwrap();
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    let bundle = integration::bundle("convex").unwrap();
    let id = bundle.integration_id.as_str();
    let cli = host
        .convex_integration
        .bin_dir()
        .parent()
        .unwrap()
        .join("node_modules/convex/bin/main.js");
    std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
    std::fs::write(cli, "").unwrap();
    host.integration_setups.remember_signed_in("convex");

    let bundles = hub.ready_bundles(&[]).await;
    let (lines, ready) = ready_integrations(&[], bundles, &[], &[]);
    assert!(ready.iter().any(|integration| integration == id));
    let line = lines.iter().find(|line| line.contains(id)).unwrap();
    assert!(line.contains("CLI `convex`"));
    assert!(line.contains(&mcp_access_line(id)));
    assert!(hub.server(id).await.is_ok());
    let keywords = ["convex".into()];
    let mut hits = hub.installed_hits(&keywords, &[]).await;
    hits.extend(remote_hits(&keywords, &[], &[]));
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].1.status, IntegrationStatus::Connected);

    let disabled = [IntegrationPreference {
        id: id.into(),
        enabled: false,
    }];
    assert!(!hub.integration_ready(bundle, &disabled).await);
    let hits = hub.installed_hits(&keywords, &disabled).await;
    assert_eq!(hits[0].1.status, IntegrationStatus::NotConnected);
    assert!(hub.connections.lock().unwrap().is_empty());

    let unavailable: Bundle = serde_json::from_value(serde_json::json!({
        "id": "missing-runtime", "name": "Missing runtime", "description": "", "keywords": [],
        "components": [{ "type": "mcp", "command": directory.path().join("missing-runtime") }]
    }))
    .unwrap();
    assert!(!hub.integration_ready(&unavailable, &[]).await);
}

#[test]
fn external_cli_bundles_require_their_local_commands() {
    let executable = std::env::current_exe().unwrap();
    let missing = executable.with_file_name("missing-cloud-command");
    let mut bundle: Bundle = serde_json::from_value(serde_json::json!({
        "id": "cloud", "name": "Cloud", "description": "", "keywords": [],
        "components": [
            { "type": "cli", "command": executable },
            { "type": "mcp", "url": "https://example.com/mcp" }
        ]
    }))
    .unwrap();
    assert!(bundle.has_local_access());
    assert!(local_commands_available(&bundle, &[]));

    bundle.components.push(integration::Component::Mcp {
        transport: integration::McpComponent::Local {
            command: missing.to_string_lossy().into_owned(),
            args: Vec::new(),
        },
    });
    assert!(!local_commands_available(&bundle, &[]));
    bundle.components.pop();
    bundle.components[0] = integration::Component::Cli {
        command: missing.to_string_lossy().into_owned(),
    };
    assert!(!local_commands_available(&bundle, &[]));
}

#[test]
fn workspace_advertises_only_enabled_ready_integrations() {
    let kicad = integration::built_in("built-in:kicad").unwrap();
    let cli = bundle_prompt_line(kicad, false);
    assert!(cli.starts_with("KiCad (ID `built-in:kicad`): "));
    assert!(cli.contains(&kicad.description));
    assert!(cli.contains("Access: CLI `kicad-cli`"));

    let local = local_server("custom:local:files", "Local files");
    let disabled_local = local_server("custom:local:disabled-files", "Disabled files");
    let connected = remote_server("built-in:atlassian", None, "connected");
    let custom = remote_server("custom:tools", Some("Custom tools"), "connected");
    let needs_auth = remote_server("built-in:notion", None, "needs_auth");
    let disabled_remote = remote_server("built-in:linear", None, "connected");
    let preferences =
        ["custom:local:disabled-files", "built-in:linear"].map(|id| IntegrationPreference {
            id: id.into(),
            enabled: false,
        });

    let (instructions, ready) = ready_integrations(
        &preferences,
        vec![kicad],
        &[local, disabled_local],
        &[connected, custom, needs_auth, disabled_remote],
    );
    assert_eq!(
        ready,
        [
            "built-in:kicad",
            "custom:local:files",
            "built-in:atlassian",
            "custom:tools"
        ]
    );
    assert_eq!(instructions.len(), 4);
    assert_eq!(
        instructions[1],
        "Local files (ID `custom:local:files`): Custom MCP server. Access: MCP server `custom:local:files`."
    );
    assert!(instructions[2].starts_with("Atlassian Rovo (ID `built-in:atlassian`): "));
    assert!(instructions[2].ends_with("Access: MCP server `built-in:atlassian`."));
    assert_eq!(
        instructions[3],
        "Custom tools (ID `custom:tools`): Custom MCP server. Access: MCP server `custom:tools`."
    );
}

#[test]
fn search_keeps_built_in_ids_before_and_after_setup() {
    let search = |remote: &[RemoteServer], preferences: &[IntegrationPreference]| {
        remote_hits(&["jira".into()], remote, preferences)
            .into_iter()
            .map(|(_, hit)| (hit.integration, hit.status))
            .collect::<Vec<_>>()
    };
    let not_connected = vec![(
        "built-in:atlassian".to_string(),
        IntegrationStatus::NotConnected,
    )];
    assert_eq!(search(&[], &[]), not_connected);

    let mut remote = remote_server("built-in:atlassian", None, "needs_auth");
    assert_eq!(search(std::slice::from_ref(&remote), &[]), not_connected);
    remote.status = ConnectorStatus::Connected;
    assert_eq!(
        search(std::slice::from_ref(&remote), &[]),
        [(
            "built-in:atlassian".to_string(),
            IntegrationStatus::Connected
        )]
    );
    let disabled = [IntegrationPreference {
        id: "built-in:atlassian".into(),
        enabled: false,
    }];
    assert_eq!(search(&[remote], &disabled), not_connected);
}

#[tokio::test]
async fn connector_requests_resolve_names_and_disabled_integrations() {
    let directory = tempfile::tempdir().unwrap();
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    hub.update_remote(vec![remote_server(
        "custom:tracker",
        Some("Work tracker"),
        "needs_auth",
    )]);

    assert_eq!(
        hub.integration_name("built-in:atlassian").as_deref(),
        Some("Atlassian Rovo")
    );
    assert_eq!(
        hub.integration_name("built-in:github").as_deref(),
        Some("GitHub")
    );
    assert_eq!(
        hub.integration_name("custom:tracker").as_deref(),
        Some("Work tracker")
    );
    for unknown in ["atlassian", "custom:other", "custom:local:files"] {
        assert_eq!(hub.integration_name(unknown), None, "{unknown}");
    }

    let preferences =
        ["built-in:atlassian", "custom:local:files"].map(|id| IntegrationPreference {
            id: id.into(),
            enabled: false,
        });
    for path in ["built-in:atlassian/read", "custom:local:files/read"] {
        let error = hub.resolve(path, &preferences).await.err().unwrap();
        assert!(error.to_string().contains("integration is disabled"));
    }
    assert!(hub.connections.lock().unwrap().is_empty());

    let error = hub
        .resolve("custom:local:new-files/read", &preferences)
        .await
        .err()
        .unwrap();
    assert!(
        error
            .to_string()
            .contains("No MCP server has the ID 'custom:local:new-files'")
    );
}

#[tokio::test]
async fn integration_search_returns_one_entry_per_bundle_and_configured_mcp_server() {
    let directory = tempfile::tempdir().unwrap();
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    let preferences = [IntegrationPreference {
        id: "built-in:kicad".into(),
        enabled: false,
    }];
    let hits = hub.installed_hits(&["drc".into()], &preferences).await;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].1.integration, "built-in:kicad");
    assert_eq!(hits[0].1.status, IntegrationStatus::NotConnected);
    assert!(hits[0].1.description.contains("PCB"));

    let server = local_server("custom:local:files", "Files");
    for (preferences, status) in [
        (vec![], IntegrationStatus::Connected),
        (
            vec![IntegrationPreference {
                id: "custom:local:files".into(),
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
        assert_eq!(hits[0].1.integration, "custom:local:files");
        assert_eq!(hits[0].1.status, status);
    }
    assert!(hub.connections.lock().unwrap().is_empty());
}

#[test]
fn workspace_tool_resolution_excludes_reads_outside_the_granted_scope() {
    let read = |name: &'static str| {
        let mut tool = Tool::new(name, "Read", JsonObject::new());
        tool.annotations = Some(rmcp::model::ToolAnnotations::new().read_only(true));
        tool
    };
    let mut tools = vec![read("get_message"), read("list_drafts")];
    retain_scoped_tools("built-in:gmail", &mut tools);
    assert!(find_tool(&tools, "built-in:gmail/get_message", "get_message").is_ok());
    assert!(find_tool(&tools, "built-in:gmail/list_drafts", "list_drafts").is_err());
}

#[test]
fn mcp_discovery_reports_disabled_tools_by_policy() {
    let mut server = remote_server("custom:files", Some("Files"), "connected").config();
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
    let delete = Tool::new("delete", "Delete a file", JsonObject::new());
    let listed = list_tools(&server, &[read.clone(), delete.clone()]);
    assert_eq!(listed[0].path, "custom:files/dir/read");
    assert_eq!(listed[0].policy, ToolPolicy::Enabled);
    assert_eq!(listed[1].path, "custom:files/delete");
    assert_eq!(listed[1].policy, ToolPolicy::Disabled);
    let described = describe_tool(&server, read);
    assert_eq!(described.path, "custom:files/dir/read");
    assert_eq!(described.description, "Read a file");
    assert_eq!(described.policy, ToolPolicy::Enabled);
    assert_eq!(described.input_schema["required"][0], "path");
    assert_eq!(describe_tool(&server, delete).policy, ToolPolicy::Disabled);
}

#[tokio::test]
async fn discovery_reports_preference_and_connection_failures() {
    let directory = tempfile::tempdir().unwrap();
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    let search = hub.search("files").await;
    assert_eq!(search.unavailable.len(), 1);
    assert!(search.unavailable[0].contains("Integration preferences"));
    let error = hub
        .mcp_server_tools("custom:local:files")
        .await
        .unwrap_err();
    assert!(format!("{error:#}").contains("Integration preferences"));

    let connector = host
        .mcp
        .add(
            "files",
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
    let Err(error) = hub.server_tools(&connector.id, &[]).await else {
        panic!("connecting to a missing MCP server succeeded");
    };
    assert!(format!("{error:#}").contains("Could not connect to MCP server 'Files'"));
}

#[tokio::test]
async fn managed_mcp_requires_available_software_before_using_connection_cache() {
    let directory = tempfile::tempdir().unwrap();
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    let id = "built-in:local:solidcraft";
    hub.connections.lock().unwrap().insert(
        id.into(),
        Arc::new(tokio::sync::Mutex::new(Some(Connection::Failed {
            error: "cached connection failure".into(),
            at: Instant::now(),
        }))),
    );
    let Err(error) = hub.server_tools(id, &[]).await else {
        panic!("unavailable managed MCP server was accessible");
    };
    assert_eq!(
        error.to_string(),
        "SolidCraft is not ready on this computer."
    );
}

#[test]
fn hybrid_bundle_merges_cli_and_remote_mcp_without_duplicates() {
    let supabase = integration::built_in("built-in:supabase").unwrap();
    assert!(supabase.has_remote_mcp());
    assert!(!supabase.has_local_mcp());

    // CLI ready only: advertises CLI, not disconnected remote MCP.
    let (lines, ready) = ready_integrations(&[], vec![supabase], &[], &[]);
    assert_eq!(ready, ["built-in:supabase"]);
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains("Access: CLI `supabase`."));
    assert!(!lines[0].contains("MCP server"));

    // Remote MCP ready only: advertises remote MCP, not uninstalled CLI.
    let connected = remote_server("built-in:supabase", None, "connected");
    let (lines, ready) = ready_integrations(&[], vec![], &[], std::slice::from_ref(&connected));
    assert_eq!(ready, ["built-in:supabase"]);
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains("Access: MCP server `built-in:supabase`."));
    assert!(!lines[0].contains("CLI `supabase`"));

    // Both CLI and remote MCP ready: single entry advertising both.
    let (lines, ready) =
        ready_integrations(&[], vec![supabase], &[], std::slice::from_ref(&connected));
    assert_eq!(ready, ["built-in:supabase"]);
    assert_eq!(lines.len(), 1);
    assert!(lines[0].contains("Access: CLI `supabase`, MCP server `built-in:supabase`."));

    // remote_hits skips hybrid bundles so search doesn't duplicate installed_hits.
    assert!(remote_hits(&["supabase".into()], &[connected], &[]).is_empty());
}

#[tokio::test]
async fn hybrid_remote_mcp_does_not_require_local_cli_to_connect() {
    let directory = tempfile::tempdir().unwrap();
    let host = test_host(&directory);
    let hub = RunServiceHub::new(&host, "user");
    let remote = remote_server("built-in:supabase", None, "needs_auth");
    let config = remote.config();
    hub.update_remote(vec![remote]);

    let error = hub
        .mcp_access(config, "built-in:supabase", &[])
        .await
        .unwrap_err();
    // Fails on remote auth, NOT on missing local CLI software.
    assert!(
        error.to_string().contains("Supabase needs you to connect"),
        "unexpected error: {error}"
    );
}
