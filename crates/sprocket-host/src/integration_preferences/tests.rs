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
