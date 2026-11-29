use super::*;

#[test]
fn integrations_stay_enabled_until_the_account_disables_them() {
    let preferences = [IntegrationPreference {
        id: "github".into(),
        enabled: false,
    }];
    assert!(!enabled(&preferences, "github"));
    assert!(enabled(&preferences, "vercel"));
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
    let enabled_github = [IntegrationPreference {
        id: "github".into(),
        enabled: true,
    }];
    let disabled_github = [IntegrationPreference {
        id: "github".into(),
        enabled: false,
    }];
    let _restore_enabled = RestoreGitHubEnabled(sprocket_workspace::github::enabled());

    native_auth.authenticate_for_test("alice").await;
    let alice_generation = native_auth.account_generation().await;
    apply_preferences(&native_auth, "alice", alice_generation, &enabled_github).await;
    assert!(sprocket_workspace::github::enabled());

    native_auth.authenticate_for_test("bob").await;
    let bob_generation = native_auth.account_generation().await;
    apply_preferences(&native_auth, "bob", bob_generation, &disabled_github).await;
    apply_preferences(&native_auth, "alice", alice_generation, &enabled_github).await;
    assert!(!sprocket_workspace::github::enabled());

    native_auth.sign_out().await.unwrap();
    apply_preferences(&native_auth, "bob", bob_generation, &enabled_github).await;
    assert!(!sprocket_workspace::github::enabled());

    native_auth.authenticate_for_test("alice").await;
    apply_preferences(&native_auth, "alice", alice_generation, &enabled_github).await;
    assert!(!sprocket_workspace::github::enabled());

    let current_generation = native_auth.account_generation().await;
    apply_preferences(&native_auth, "alice", current_generation, &enabled_github).await;
    assert!(sprocket_workspace::github::enabled());
}
