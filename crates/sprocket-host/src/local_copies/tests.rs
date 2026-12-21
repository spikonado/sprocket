use super::*;

fn local(value: serde_json::Value) -> Option<Duration> {
    let period = serde_json::from_value::<ThreadRetention>(serde_json::json!({
        "cloud": "forever",
        "cloudMax": "forever",
        "local": value,
    }))
    .unwrap()
    .local;
    // The saved copy, applied while Convex is unreachable, reads back the same.
    let saved = serde_json::to_vec(&period).unwrap();
    assert_eq!(
        serde_json::from_slice::<RetentionPeriod>(&saved).unwrap(),
        period
    );
    period.length()
}

#[test]
fn reads_the_local_retention_period() {
    assert_eq!(local(serde_json::json!("forever")), None);
    assert_eq!(
        local(serde_json::json!({ "count": 2.0, "unit": "week" })),
        Some(DAY * 14)
    );
    assert_eq!(
        local(serde_json::json!({ "count": 3.0, "unit": "month" })),
        Some(DAY * 90)
    );
}
