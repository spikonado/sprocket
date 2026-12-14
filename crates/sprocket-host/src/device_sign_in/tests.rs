use super::*;

fn prompt(output: &str) -> Option<(String, Option<String>)> {
    let mut prompt = Prompt::default();
    for line in output.lines() {
        prompt.read_link(line);
    }
    Some((prompt.url?, prompt.code))
}

fn expect(url: &str, code: Option<&str>) -> Option<(String, Option<String>)> {
    Some((url.to_string(), code.map(str::to_string)))
}

#[test]
fn reads_each_cli_login_prompt() {
    let cases = [
        (
            "\n! First copy your one-time code: 5FA1-D4A6\nOpen this URL to continue in your web browser: https://github.com/login/device\n",
            expect("https://github.com/login/device", Some("5FA1-D4A6")),
        ),
        (
            "  Visit https://vercel.com/oauth/device?user_code=ZRGV-CPJR\n\nWaiting for authentication...\n",
            expect(
                "https://vercel.com/oauth/device?user_code=ZRGV-CPJR",
                Some("ZRGV-CPJR"),
            ),
        ),
        (
            "To authorize Wrangler, please visit:\n\n  https://dash.cloudflare.com/oauth2/device/verify\n\nand enter the code:\n\n  KtAhrPwz\n",
            expect(
                "https://dash.cloudflare.com/oauth2/device/verify",
                Some("KtAhrPwz"),
            ),
        ),
        (
            "To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ABCD12345 to authenticate.",
            expect("https://microsoft.com/devicelogin", Some("ABCD12345")),
        ),
        (
            "{\n  \"browser_url\": \"https://access.stripe.com/stripecli/oauth2/device?user_code=KRWM-KTBS\",\n  \"verification_code\": \"KRWM-KTBS\",\n}",
            expect(
                "https://access.stripe.com/stripecli/oauth2/device?user_code=KRWM-KTBS",
                Some("KRWM-KTBS"),
            ),
        ),
        (
            "Go to the following link in your browser:\n\n    https://accounts.google.com/o/oauth2/auth?client_id=1\n\nOnce finished, enter the verification code provided in your browser:",
            expect(
                "https://accounts.google.com/o/oauth2/auth?client_id=1",
                None,
            ),
        ),
        (
            "Open this URL in a browser and approve the login:\n\n    https://fly.io/app/auth/cli/6a77\n\nThis terminal is not interactive, so the code cannot be pasted here.",
            expect("https://fly.io/app/auth/cli/6a77", None),
        ),
    ];
    for (output, expected) in cases {
        assert_eq!(prompt(output), expected, "{output}");
    }
}

#[cfg(unix)]
fn sh(script: &str) -> Command {
    let mut command = Command::new("sh");
    command.args(["-c", script]);
    command
}

#[cfg(unix)]
async fn wait_for(sign_ins: &DeviceSignIns, key: &str, done: impl Fn(&SignInStatus) -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !done(&sign_ins.status(key)) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn runs_steps_in_order_and_passes_a_pasted_code() {
    let sign_ins = Arc::new(DeviceSignIns::default());
    let (sender, received) = oneshot::channel();
    sign_ins.start(
        "setup",
        vec![
            sh("echo https://example.com/login"),
            sh("read code; test \"$code\" = abc-123"),
        ],
        LoginPrompt::PastedCode,
        None,
        |result| async move { sender.send(result).unwrap() },
    );
    wait_for(&sign_ins, "setup", |status| {
        matches!(status, SignInStatus::Waiting { .. })
    })
    .await;
    // The second step owns stdin once it starts; retry until it does.
    tokio::time::timeout(Duration::from_secs(5), async {
        while sign_ins.submit_code("setup", " abc-123 ").await.is_err() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(received.await.unwrap(), Ok(()));
    assert_eq!(sign_ins.status("setup"), SignInStatus::Idle);
}

#[cfg(unix)]
#[tokio::test]
async fn shows_the_latest_qr_code() {
    let sign_ins = Arc::new(DeviceSignIns::default());
    sign_ins.start(
        "setup",
        vec![sh(
            "echo https://wa.me/1; echo Scan it; echo https://wa.me/2; exec sleep 60",
        )],
        LoginPrompt::Qr,
        None,
        |_| async {},
    );
    wait_for(&sign_ins, "setup", |status| {
        *status
            == SignInStatus::Waiting {
                prompt: SignInPrompt::Qr {
                    qr: "https://wa.me/2".into(),
                },
            }
    })
    .await;
    sign_ins.cancel("setup");
}

#[cfg(unix)]
#[tokio::test]
async fn cancel_finishes_cleanup_before_allowing_another_login() {
    let sign_ins = Arc::new(DeviceSignIns::default());
    let (entered, cleanup_started) = oneshot::channel();
    let (release, cleanup_released) = oneshot::channel();
    sign_ins.start(
        "setup",
        vec![sh("exec sleep 60")],
        LoginPrompt::Link,
        None,
        |result| async move {
            assert_eq!(result, Err(CANCELED.to_string()));
            entered.send(()).unwrap();
            cleanup_released.await.unwrap();
        },
    );
    sign_ins.cancel("setup");
    tokio::time::timeout(Duration::from_secs(3), cleanup_started)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sign_ins.status("setup"), SignInStatus::Starting);
    assert_eq!(
        sign_ins.start(
            "setup",
            vec![Command::new("not-a-tool")],
            LoginPrompt::Link,
            None,
            |_| async {}
        ),
        SignInStatus::Starting,
    );
    release.send(()).unwrap();
    wait_for(&sign_ins, "setup", |status| *status == SignInStatus::Idle).await;
}
