use super::*;

#[tokio::test(start_paused = true)]
async fn successful_zero_polls_put_only_their_targets_on_cooldown() {
    let mut cooldown = ZeroPollCooldown::default();
    let mut observe = async |targets: &str, read: Result<(), ToolExecutionError>| {
        cooldown
            .observe(targets.to_string(), async { read })
            .await
            .map_err(|error| error.to_string())
    };
    observe("a", Err(tool_failure("offline")))
        .await
        .unwrap_err();
    observe("a", Ok(())).await.unwrap();
    assert_eq!(
        observe("a", Ok(())).await.unwrap_err(),
        "These targets were just polled. Check again after 10s or use a higher `yieldTimeMs`."
    );
    observe("b", Ok(())).await.unwrap();

    tokio::time::advance(Duration::from_millis(9_001)).await;
    assert_eq!(
        observe("a", Ok(())).await.unwrap_err(),
        "These targets were just polled. Check again after 1s or use a higher `yieldTimeMs`."
    );
    tokio::time::advance(Duration::from_millis(999)).await;
    observe("a", Ok(())).await.unwrap();
    assert!(observe("a", Ok(())).await.is_err());
}

#[test]
fn runs_only_see_the_kinds_they_can_poll() {
    let all = poll_parameters(270_000, &[]);
    let child = poll_parameters(270_000, &["checkouts"]);
    let kinds = |schema: &Value| {
        let mut keys: Vec<_> = schema["properties"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        keys.sort();
        keys
    };
    assert_eq!(
        kinds(&all),
        [
            "checkouts",
            "commands",
            "pullRequests",
            "questions",
            "subagents",
            "yieldTimeMs"
        ]
    );
    assert_eq!(
        kinds(&child),
        [
            "commands",
            "pullRequests",
            "questions",
            "subagents",
            "yieldTimeMs"
        ]
    );
    assert!(
        all.get("required")
            .is_none_or(|required| required == &json!([]))
    );
}
