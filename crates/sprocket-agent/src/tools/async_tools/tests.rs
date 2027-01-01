use super::*;

#[test]
fn max_yield_ends_30_seconds_before_the_cache_expires() {
    for (ttl, expected_ms) in [
        (Some("1h"), 3_570_000),
        (Some("30m"), 1_770_000),
        (Some("implicit"), 270_000),
        (None, 270_000),
    ] {
        assert_eq!(max_yield_ms(ttl), expected_ms, "{ttl:?}");
    }
}
