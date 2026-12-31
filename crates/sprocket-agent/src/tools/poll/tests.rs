use super::*;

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
