use serde_json::json;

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

#[test]
fn payloads_keep_only_the_polled_kinds() {
    let args: PollArgs = serde_json::from_value(json!({
        "commands": [{ "sessionId": "s1" }],
        "pullRequests": [{ "repository": "github.com/o/r", "number": 7 }],
        "yieldTimeMs": 0
    }))
    .unwrap();
    assert_eq!(
        serde_json::to_value(&args).unwrap(),
        json!({
            "commands": [{ "sessionId": "s1" }],
            "pullRequests": [{ "repository": "github.com/o/r", "number": 7 }],
            "yieldTimeMs": 0
        })
    );
    assert!(serde_json::from_value::<PollArgs>(json!({ "sessionIds": ["s1"] })).is_err());
}
