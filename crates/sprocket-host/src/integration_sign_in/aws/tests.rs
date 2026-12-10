#![cfg(unix)]

use std::path::Path;
use std::time::Duration;

use crate::Host;
use crate::integration_setup::SetupStatus;

fn host(directory: &Path, script: &str) -> Host {
    let host = Host::load(crate::HostConfig {
        data_dir: directory.into(),
        convex_deployment_url: "https://example.convex.cloud".into(),
        native_login_callback_url: "http://localhost/auth/callback".into(),
        browser_sessions: None,
        temporary: true,
    })
    .unwrap();
    let executable = host.aws.bin_dir().join("aws");
    std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
    std::fs::write(&executable, script).unwrap();
    crate::tool_install::set_executable(&executable).unwrap();
    host
}

async fn wait_for(host: &Host, expected: impl Fn(&SetupStatus) -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(setup) = host.integration_setup("aws").await
                && expected(&setup.status)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn authenticated_aws_skips_login() {
    let directory = tempfile::tempdir().unwrap();
    let host = host(
        directory.path(),
        "#!/bin/sh\n[ \"$*\" = 'sts get-caller-identity --output json' ] || exit 99\nprintf '{\"Account\":\"123456789012\",\"Arn\":\"arn:aws:iam::123456789012:user/test\"}'\n",
    );
    assert!(
        host.integration_login_command("aws")
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn aws_code_entry_precedes_remote_mcp_and_cancellation_removes_managed_cli() {
    let directory = tempfile::tempdir().unwrap();
    let host = host(
        directory.path(),
        r#"#!/bin/sh
case "$*" in
  'sts get-caller-identity --output json') exit 1 ;;
  'configure get region') printf 'eu-west-1\n' ;;
  'login --remote --region '*)
    [ "$AWS_PAGER" = '' ] && [ "$AWS_CLI_AUTO_PROMPT" = off ] || exit 98
    printf 'https://eu-west-1.signin.aws.amazon.com/v1/authorize?state=example\nEnter the authorization code displayed in your browser: '
    IFS= read -r code
    [ "$code" = expected-code ] || exit 97
    ;;
  *) exit 99 ;;
esac
"#,
    );
    let executable = host.aws.bin_dir().join("aws");

    let setup = host.start_integration_setup("aws").await.unwrap();
    wait_for(&host, |status| {
        matches!(
            status,
            SetupStatus::Waiting {
                input_prompt: Some(_),
                ..
            }
        )
    })
    .await;
    host.submit_integration_setup_input("aws", &setup.id, "expected-code")
        .await
        .unwrap();
    wait_for(&host, |status| {
        matches!(status, SetupStatus::AwaitingRemote)
    })
    .await;
    assert!(executable.is_file());

    let canceled = host
        .cancel_integration_setup("aws", &setup.id)
        .await
        .unwrap();
    assert!(matches!(canceled.status, SetupStatus::Failed { .. }));
    assert!(!executable.exists());
}
