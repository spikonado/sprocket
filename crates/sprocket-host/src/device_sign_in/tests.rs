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
