use super::*;

fn local(value: serde_json::Value) -> Option<Duration> {
    serde_json::from_value::<ThreadRetention>(serde_json::json!({
        "cloud": "forever",
        "cloudMax": "forever",
        "local": value,
    }))
    .unwrap()
    .local
    .length()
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
