use super::*;

#[test]
fn every_installer_and_login_manifest_resolves() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        model_gateway_url: "http://127.0.0.1:9".to_owned(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();

    for bundle in bundles() {
        if bundle.installer.is_some() {
            assert!(host.software(bundle).is_some(), "{}", bundle.id);
        }
        if let Some(login) = &bundle.login {
            assert!(
                bundle.installer.is_some(),
                "{} signs in without software",
                bundle.id
            );
            assert!(
                bundle.cli_commands().next().is_some(),
                "{} has no CLI",
                bundle.id
            );
            assert!(!login.steps.is_empty(), "{} has no login steps", bundle.id);
        }
    }
}
