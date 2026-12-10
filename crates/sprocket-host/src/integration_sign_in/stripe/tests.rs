use super::*;

fn response(next_step: &str, code: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({
        "browser_url": "https://dashboard.stripe.com/stripecli/confirm_auth?t=123",
        "verification_code": code,
        "next_step": next_step,
    }))
    .unwrap()
}

#[test]
fn completion_uses_the_managed_binary_and_returns_the_initial_browser_prompt() {
    let poll_url = "https://api.stripe.com/stripecli/auth?token=$(not-a-command)&other=1";
    for (next_step, expected) in [
        (
            format!("stripe login --complete '{poll_url}'"),
            vec!["login", "--complete", poll_url],
        ),
        (
            "stripe login --complete-device".to_owned(),
            vec!["login", "--complete-device"],
        ),
        (
            "stripe login --complete-reauth".to_owned(),
            vec!["login", "--complete-reauth"],
        ),
    ] {
        let executable = OsStr::new("managed stripe");
        let login = parse_login(executable, &response(&next_step, "happy-word-code")).unwrap();
        assert_eq!(login.command.as_std().get_program(), executable);
        assert_eq!(
            login.command.as_std().get_args().collect::<Vec<_>>(),
            expected.iter().map(OsStr::new).collect::<Vec<_>>()
        );
        assert_eq!(
            login.initial_prompt,
            Some(SignInStatus::Waiting {
                url: "https://dashboard.stripe.com/stripecli/confirm_auth?t=123".into(),
                code: Some("happy-word-code".into()),
            })
        );
    }
    let login = parse_login(
        OsStr::new("stripe"),
        &response("stripe login --complete-reauth", ""),
    )
    .unwrap();
    assert!(matches!(
        login.initial_prompt,
        Some(SignInStatus::Waiting { code: None, .. })
    ));
}

#[test]
fn only_the_exact_completion_protocol_is_accepted() {
    for invalid in [
        "not json".as_bytes().to_vec(),
        b"{}".to_vec(),
        response("stripe login --complete-device; echo injected", "code"),
        response("stripe login --complete-reauth --extra", "code"),
        response("stripe login --complete 'http://example.com/poll'", "code"),
        response(
            "stripe login --complete 'https://example.com/poll' && echo injected",
            "code",
        ),
        response(
            "stripe login --complete 'https://example.com/poll\n'",
            "code",
        ),
        response(
            "stripe login --complete 'https://example.com/poll'\n",
            "code",
        ),
        response("other-executable login --complete-device", "code"),
        response("stripe login --complete-device", "code\ninjected"),
    ] {
        assert!(parse_login(OsStr::new("stripe"), &invalid).is_err());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn initiation_checks_exit_status_and_bounds_both_output_streams_and_duration() {
    let mut command = Command::new("sh");
    command.args(["-c", "printf '%s' \"$STRIPE_RESPONSE\""]);
    command.env(
        "STRIPE_RESPONSE",
        String::from_utf8(response("stripe login --complete-device", "ABCD-EFGH")).unwrap(),
    );
    let login = initiate(command, Duration::from_secs(5)).await.unwrap();
    assert_eq!(login.command.as_std().get_program(), OsStr::new("sh"));
    assert!(matches!(
        login.initial_prompt,
        Some(SignInStatus::Waiting { .. })
    ));

    for (script, error) in [
        ("printf 'auth failed' >&2; exit 7", "auth failed"),
        (
            "while :; do printf 'too much output'; done",
            "output is too large",
        ),
        (
            "while :; do printf 'too much output' >&2; done",
            "output is too large",
        ),
    ] {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        let result = initiate(command, Duration::from_secs(5)).await.unwrap_err();
        assert!(format!("{result:#}").contains(error), "{result:#}");
    }
    let mut command = Command::new("sh");
    command.args(["-c", "exec sleep 60"]);
    let error = initiate(command, Duration::from_millis(100))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("timed out"));
}
