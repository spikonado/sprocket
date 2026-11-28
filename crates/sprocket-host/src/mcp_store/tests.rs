use super::*;

fn store(directory: &Path) -> McpStore {
    McpStore::new(directory, crate::sealed_file::os_key_store())
}

#[test]
fn managed_and_custom_connector_permissions_stay_independent() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(directory.path());
    let added = store
        .add(
            "SolidCraft",
            NewMcpTransport::Stdio {
                command: "custom-cad".into(),
                args: vec!["--project".into(), "design.sc".into()],
                env: BTreeMap::new(),
            },
        )
        .unwrap();
    assert_eq!(added.id, "solidcraft");
    store
        .set_policy(&added.id, "save", ToolPolicy::Ask)
        .unwrap();
    store
        .set_policy(MCP_ID, "save", ToolPolicy::Disabled)
        .unwrap();
    assert_eq!(
        store.get(&added.id).unwrap().policies["save"],
        ToolPolicy::Ask
    );
    store
        .set_policy(&added.id, "save", ToolPolicy::Enabled)
        .unwrap();
    let restarted = self::store(directory.path());
    assert_eq!(
        restarted.solidcraft_policies().unwrap()["save"],
        ToolPolicy::Disabled
    );
    assert_eq!(restarted.list().unwrap().len(), 1);
    let custom = restarted.get(&added.id).unwrap();
    assert_eq!(custom.connector.transport, added.transport);
    assert_eq!(custom.policies["save"], ToolPolicy::Enabled);

    restarted.delete(&added.id).unwrap();
    assert!(restarted.list().unwrap().is_empty());
    assert_eq!(
        restarted.solidcraft_policies().unwrap()["save"],
        ToolPolicy::Disabled
    );
}

#[test]
fn secret_values_stay_out_of_the_servers_file() {
    let directory = tempfile::tempdir().unwrap();
    let store = store(directory.path());
    let added = store
        .add(
            "GitHub",
            NewMcpTransport::Stdio {
                command: "github-mcp".into(),
                args: vec![],
                env: BTreeMap::from([("GITHUB_TOKEN".into(), "ghp_secret_value".into())]),
            },
        )
        .unwrap();

    assert_eq!(added.id, "github-2");
    let servers = std::fs::read_to_string(directory.path().join(SERVERS_FILE)).unwrap();
    assert!(servers.contains("GITHUB_TOKEN"));
    assert!(!servers.contains("ghp_secret_value"));
    let restarted = self::store(directory.path());
    assert_eq!(
        restarted.secrets("github-2").unwrap()["GITHUB_TOKEN"],
        "ghp_secret_value"
    );

    restarted.delete("github-2").unwrap();
    assert!(restarted.list().unwrap().is_empty());
    assert!(restarted.secrets("github-2").unwrap().is_empty());
}
