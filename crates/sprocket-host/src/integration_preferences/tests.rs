use super::*;

#[test]
fn account_preferences_override_builtin_and_mcp_defaults() {
    assert!(!enabled(&[], "github"));
    assert!(enabled(&[], "local-files"));
    assert!(enabled(&[], "remote:files"));

    let preferences = [
        IntegrationPreference {
            id: "github".into(),
            enabled: true,
        },
        IntegrationPreference {
            id: "local-files".into(),
            enabled: false,
        },
        IntegrationPreference {
            id: "remote:files".into(),
            enabled: false,
        },
    ];
    assert!(enabled(&preferences, "github"));
    assert!(!enabled(&preferences, "local-files"));
    assert!(!enabled(&preferences, "remote:files"));
}
