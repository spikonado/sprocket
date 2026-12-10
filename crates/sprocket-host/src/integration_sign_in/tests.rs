use super::*;

#[test]
fn status_requires_an_authenticated_account_not_just_a_successful_process() {
    assert!(is_authenticated(
        "cloudflare",
        true,
        br#"{"loggedIn":true}"#
    ));
    assert!(!is_authenticated(
        "cloudflare",
        true,
        br#"{"loggedIn":false}"#
    ));
    assert!(!is_authenticated("cloudflare", true, b"unexpected output"));
    assert!(is_authenticated(
        "google-cloud",
        true,
        b"user@example.com\n"
    ));
    assert!(!is_authenticated("google-cloud", true, b" \n"));
    for id in [
        "cloudflare",
        "convex",
        "aws",
        "azure",
        "google-cloud",
        "supabase",
        "fly",
        "railway",
        "stripe",
    ] {
        assert!(!is_authenticated(id, false, b"user@example.com"));
    }
}

#[tokio::test]
async fn missing_managed_cli_is_an_install_error_and_unrelated_integrations_are_ignored() {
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
        "cloudflare",
        "convex",
        "aws",
        "azure",
        "google-cloud",
        "supabase",
        "fly",
        "railway",
        "stripe",
    ] {
        let error = host.integration_login_command(id).await.unwrap_err();
        assert!(error.to_string().contains("not installed"), "{id}: {error}");
    }
    for id in ["github", "vercel", "unknown"] {
        assert!(host.integration_login_command(id).await.unwrap().is_none());
    }
}

#[test]
fn login_protocols_avoid_browser_and_name_confirmation_prompts() {
    let convex = login_args("convex");
    assert!(
        convex
            .windows(2)
            .any(|args| args == ["--device-name", "Sprocket"])
    );
    assert!(convex.contains(&"--accept-opt-ins"));
    assert!(convex.contains(&"--no-open"));
    assert!(login_args("cloudflare").contains(&"--device"));
    assert!(login_args("cloudflare").contains(&"--browser=false"));
    assert!(login_args("azure").contains(&"--use-device-code"));
    assert!(login_args("railway").contains(&"--browserless"));
    assert!(login_args("google-cloud").contains(&"--no-launch-browser"));
    assert!(login_args("supabase").contains(&"--no-browser"));
}

#[test]
fn fly_headless_login_is_not_disabled_by_the_host_ci_environment() {
    let mut command = Command::new("unused");
    configure(&mut command, "fly");
    let environment = command
        .as_std()
        .get_envs()
        .collect::<std::collections::BTreeMap<_, _>>();
    for name in [
        "CI",
        "GITHUB_ACTIONS",
        "CONTINUOUS_INTEGRATION",
        "BUILD_NUMBER",
        "RUN_ID",
    ] {
        assert_eq!(environment.get(std::ffi::OsStr::new(name)), Some(&None));
    }
    assert_eq!(
        environment.get(std::ffi::OsStr::new("BROWSER")),
        Some(&Some(std::ffi::OsStr::new("sprocket-no-browser")))
    );
}
