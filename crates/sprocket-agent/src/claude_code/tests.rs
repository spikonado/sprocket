use super::*;
use serde_json::json;

#[test]
fn rejected_rate_limits_report_the_subscription_limit() {
    let result = json!({ "type": "result", "is_error": true, "api_error_status": 429 });
    let info = json!({ "status": "rejected", "resetsAt": 10_000 + 2 * 3_600 });

    let error = result_error(&result, Some(&info), 10_000);

    assert_eq!(error["error"]["code"], USAGE_LIMIT_CODE);
    assert_eq!(
        error["error"]["message"],
        "Your Claude subscription's usage limit has been reached. It resets in about 2 hours. Try again after it resets, or switch to another provider."
    );
}

#[test]
fn an_outdated_cli_asks_the_user_to_update_it() {
    let result = json!({
        "type": "result",
        "is_error": true,
        "api_error_status": 400,
        "result": "API Error: 400 Claude Code 2.1.274 does not support this model; version 2.1.280 or newer is required. Run 'claude update', or update your package manager.",
    });

    let error = result_error(&result, None, 0);

    assert_eq!(error["error"]["code"], OUTDATED_CODE);
    assert_eq!(
        error["error"]["message"],
        "Claude Code 2.1.274 does not support this model; version 2.1.280 or newer is required. Update it with the update button in the sidebar, or run `claude update` in a terminal."
    );
}
