use super::*;

fn prompt(output: &str) -> Option<SignInStatus> {
    let mut prompt = Prompt::default();
    for line in output.lines() {
        prompt.read(line);
    }
    prompt.status()
}

#[test]
fn reads_the_github_cli_code_and_url() {
    let output = "\n! First copy your one-time code: 5FA1-D4A6\nOpen this URL to continue in your web browser: https://github.com/login/device\n";
    assert_eq!(
        prompt(output),
        Some(SignInStatus::Waiting {
            url: "https://github.com/login/device".to_string(),
            code: Some("5FA1-D4A6".to_string()),
        })
    );
}

#[test]
fn reads_the_vercel_code_from_its_url() {
    let output = "Vercel CLI 65.14.0\n> \n  Visit https://vercel.com/oauth/device?user_code=ZRGV-CPJR\n\nWaiting for authentication...\n";
    assert_eq!(
        prompt(output),
        Some(SignInStatus::Waiting {
            url: "https://vercel.com/oauth/device?user_code=ZRGV-CPJR".to_string(),
            code: Some("ZRGV-CPJR".to_string()),
        })
    );
}

#[test]
fn reads_device_codes_and_ignores_provider_documentation_links() {
    let mut azure = Prompt {
        provider: "azure".into(),
        ..Prompt::default()
    };
    azure.read("Read https://learn.microsoft.com/cli/azure");
    azure.read(
        "Open https://microsoft.com/devicelogin and enter the code ABCDE1234 to authenticate.",
    );
    assert_eq!(
        azure.status(),
        Some(SignInStatus::Waiting {
            url: "https://microsoft.com/devicelogin".into(),
            code: Some("ABCDE1234".into()),
        })
    );
    assert_eq!(
        prompt(
            "Verification code: bright-blue-cloud\nhttps://dashboard.stripe.com/stripecli/confirm_auth"
        ),
        Some(SignInStatus::Waiting {
            url: "https://dashboard.stripe.com/stripecli/confirm_auth".into(),
            code: Some("bright-blue-cloud".into()),
        })
    );
}

#[test]
fn aws_remote_login_ignores_docs_and_does_not_invent_a_device_code() {
    let mut aws = Prompt {
        provider: "aws".into(),
        ..Prompt::default()
    };
    aws.read("Read https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html");
    aws.read("https://us-east-1.signin.aws.amazon.com/v1/authorize?state=example&code_challenge=challenge");
    aws.read("Enter the authorization code displayed in your browser: ");
    assert_eq!(
        aws.status(),
        Some(SignInStatus::Waiting {
            url: "https://us-east-1.signin.aws.amazon.com/v1/authorize?state=example&code_challenge=challenge".into(),
            code: None,
        })
    );
}

#[cfg(unix)]
#[tokio::test]
async fn submits_a_code_after_a_prompt_without_a_newline_and_closes_stdin() {
    let sign_ins = Arc::new(DeviceSignIns::default());
    let mut command = Command::new("sh");
    command.args(["-c", "printf 'https://accounts.google.com/o/oauth2/auth\nEnter authorization code: '; code=$(cat); test \"$code\" = expected-code"]);
    let (finished, result) = oneshot::channel();
    sign_ins.start_login(
        "google-cloud",
        command,
        Some(LoginInput {
            prompt: "Authorization code",
            marker: "enter authorization code",
        }),
        None,
        |result| async move {
            let _ = finished.send(result);
        },
    );
    tokio::time::timeout(Duration::from_secs(3), async {
        while sign_ins.input_prompt("google-cloud").is_none() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(matches!(
        sign_ins.status("google-cloud"),
        SignInStatus::Waiting { .. }
    ));
    sign_ins
        .submit_input("google-cloud", "expected-code")
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_secs(3), result)
            .await
            .unwrap()
            .unwrap()
            .is_ok()
    );
    assert!(sign_ins.input_prompt("google-cloud").is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_leaves_other_integration_logins_running() {
    let sign_ins = Arc::new(DeviceSignIns::default());
    for key in ["first", "second"] {
        let mut command = Command::new("sh");
        command.args(["-c", "exec sleep 60"]);
        sign_ins.start(key, command, |_| async {});
    }
    sign_ins.cancel_and_wait("first").await;
    assert_eq!(sign_ins.status("second"), SignInStatus::Starting);
    sign_ins.cancel_all().await;
}

#[cfg(unix)]
#[tokio::test]
async fn cancel_finishes_cleanup_before_allowing_another_login() {
    let sign_ins = Arc::new(DeviceSignIns::default());
    let mut command = Command::new("sh");
    command.args(["-c", "exec sleep 60"]);
    let (entered, cleanup_started) = oneshot::channel();
    let (release, cleanup_released) = oneshot::channel();
    sign_ins.start("setup", command, |result| async move {
        assert!(result.is_err());
        entered.send(()).unwrap();
        cleanup_released.await.unwrap();
    });
    sign_ins.cancel("setup");
    tokio::time::timeout(Duration::from_secs(3), cleanup_started)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sign_ins.status("setup"), SignInStatus::Starting);
    assert_eq!(
        sign_ins.start("setup", Command::new("not-a-tool"), |_| async {}),
        SignInStatus::Starting,
    );
    release.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while sign_ins.status("setup") != SignInStatus::Idle {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}
