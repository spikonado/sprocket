use super::*;

#[test]
fn manual_lifecycle_resolves_only_user_managed_installers() {
    let directory = tempfile::tempdir().unwrap();
    let host = Host::load(crate::HostConfig {
        data_dir: directory.path().into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();

    for id in [
        "kicad",
        "vercel",
        "solidcraft",
        "supabase",
        "fly",
        "railway",
        "stripe",
    ] {
        assert!(host.software_installer(id).is_ok(), "{id}");
    }
    for id in ["github", "atlassian", "unknown"] {
        assert!(host.software_installer(id).is_err(), "{id}");
    }
}
