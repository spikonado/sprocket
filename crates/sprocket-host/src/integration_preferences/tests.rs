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

#[tokio::test]
async fn delayed_preferences_cannot_override_a_new_account_session() {
    struct RestoreGitHubEnabled(bool);

    impl Drop for RestoreGitHubEnabled {
        fn drop(&mut self) {
            sprocket_workspace::github::set_enabled(self.0);
        }
    }

    let native_auth = NativeAuthManager::configured_for_test(
        crate::native_auth::NativeAuthConfig {
            workos_client_id: "client_test".into(),
        },
        "http://127.0.0.1/callback".into(),
    );
    let preferences = [IntegrationPreference {
        id: "github".into(),
        enabled: true,
    }];
    let _restore_enabled = RestoreGitHubEnabled(sprocket_workspace::github::enabled());

    native_auth.authenticate_for_test("alice").await;
    let alice_generation = native_auth.account_generation().await;
    apply_preferences(&native_auth, "alice", alice_generation, &preferences).await;
    assert!(sprocket_workspace::github::enabled());

    native_auth.authenticate_for_test("bob").await;
    let bob_generation = native_auth.account_generation().await;
    apply_preferences(&native_auth, "bob", bob_generation, &[]).await;
    apply_preferences(&native_auth, "alice", alice_generation, &preferences).await;
    assert!(!sprocket_workspace::github::enabled());

    native_auth.sign_out().await.unwrap();
    apply_preferences(&native_auth, "bob", bob_generation, &preferences).await;
    assert!(!sprocket_workspace::github::enabled());

    native_auth.authenticate_for_test("alice").await;
    apply_preferences(&native_auth, "alice", alice_generation, &preferences).await;
    assert!(!sprocket_workspace::github::enabled());

    let current_generation = native_auth.account_generation().await;
    apply_preferences(&native_auth, "alice", current_generation, &preferences).await;
    assert!(sprocket_workspace::github::enabled());
}
