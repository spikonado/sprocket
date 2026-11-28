use std::collections::HashMap;
use std::ffi::OsStr;

use super::*;

fn token_for(host: &str, vars: &[(&str, &str)]) -> Option<String> {
    let vars: HashMap<_, _> = vars.iter().copied().collect();
    env_token(host, |name| vars.get(name).map(|value| value.to_string()))
}

#[test]
fn github_dot_com_hosts_prefer_gh_token() {
    let vars = [("GH_TOKEN", "gh"), ("GITHUB_TOKEN", "github")];
    assert_eq!(token_for("github.com", &vars).as_deref(), Some("gh"));
    assert_eq!(token_for("acme.ghe.com", &vars).as_deref(), Some("gh"));
    assert_eq!(
        token_for("github.com", &[("GITHUB_TOKEN", " github \n")]).as_deref(),
        Some("github")
    );
}

#[test]
fn enterprise_token_only_reaches_the_configured_host() {
    let vars = [
        ("GH_TOKEN", "public"),
        ("GH_HOST", "ghe.example.com"),
        ("GH_ENTERPRISE_TOKEN", "enterprise"),
    ];
    assert_eq!(
        token_for("GHE.example.com", &vars).as_deref(),
        Some("enterprise")
    );
    assert_eq!(token_for("evil.example.com", &vars), None);
}

#[test]
fn gh_runs_without_prompts_or_inherited_tokens() {
    let command = gh_command(&["auth", "token", "--hostname", "ghe.example.com"]);
    let command = command.as_std();
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["auth", "token", "--hostname", "ghe.example.com"]
    );
    let envs: HashMap<_, _> = command.get_envs().collect();
    assert_eq!(
        envs.get(OsStr::new("GH_PROMPT_DISABLED")),
        Some(&Some(OsStr::new("1")))
    );
    for name in TOKEN_VARIABLES.iter().chain(&["GH_DEBUG"]) {
        assert_eq!(envs.get(OsStr::new(name)), Some(&None), "{name}");
    }
}

#[test]
fn gh_switches_to_the_updated_owned_binary() {
    let directory = tempfile::tempdir().unwrap();
    let old = directory.path().join("old-gh");
    let updated = directory.path().join("updated-gh");
    std::fs::write(&old, b"old").unwrap();
    std::fs::write(&updated, b"updated").unwrap();
    let previous = PINNED_GH.lock().unwrap().clone();

    use_pinned_gh(old.clone());
    assert_eq!(gh_command(&[]).as_std().get_program(), old.as_os_str());
    use_pinned_gh(updated.clone());
    assert_eq!(gh_command(&[]).as_std().get_program(), updated.as_os_str());
    std::fs::remove_file(updated).unwrap();
    assert_eq!(gh_command(&[]).as_std().get_program(), "gh");

    *PINNED_GH.lock().unwrap() = previous;
}

#[tokio::test]
async fn disabled_integration_can_still_report_its_native_login() {
    use crate::github::{GitHubApi, apply_host_settings, apply_settings, set_enabled, settings};

    let previous = settings();
    let mut disabled = previous.clone();
    disabled.disabled = true;
    apply_settings(disabled);
    let host = "status.integration-test.example";
    lock_tokens().insert(
        host.into(),
        (Some("native-token".into()), Instant::now() + TOKEN_TTL),
    );

    let status = GitHubApi::connect_for_status(host).await.unwrap();
    assert!(matches!(status.source(), CredentialSource::GitHubCli));
    assert!(matches!(
        GitHubApi::connect(host).await,
        Err(GitHubError::Disabled(_))
    ));
    let mut host_update = previous.clone();
    host_update.disabled_hosts.insert("blocked.example".into());
    apply_host_settings(host_update);
    assert!(settings().disabled);
    set_enabled(true);
    assert!(settings().disabled_hosts.contains("blocked.example"));
    lock_tokens().insert(
        host.into(),
        (Some("native-token".into()), Instant::now() + TOKEN_TTL),
    );
    assert!(GitHubApi::connect(host).await.is_ok());
    apply_settings(previous);
}
