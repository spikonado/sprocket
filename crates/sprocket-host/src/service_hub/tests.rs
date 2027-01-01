use super::*;

fn test_host(directory: &tempfile::TempDir) -> Host {
    Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap()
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
