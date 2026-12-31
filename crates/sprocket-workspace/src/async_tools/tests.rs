use std::time::Duration;

use super::{ZeroPollCooldown, ZeroPollCooldownError};

async fn observe(
    cooldown: &mut ZeroPollCooldown,
    key: &str,
    read: Result<(), ZeroPollCooldownError>,
) -> Result<(), ZeroPollCooldownError> {
    cooldown
        .observe(key.to_string(), |error| error, async { read })
        .await
}

fn failed_read() -> Result<(), ZeroPollCooldownError> {
    Err(ZeroPollCooldownError {
        remaining_seconds: 0,
    })
}

fn rejection(result: Result<(), ZeroPollCooldownError>) -> String {
    result.unwrap_err().to_string()
}

#[tokio::test(start_paused = true)]
async fn successful_reads_put_only_their_targets_on_cooldown() {
    let mut cooldown = ZeroPollCooldown::default();
    observe(&mut cooldown, "a", failed_read())
        .await
        .unwrap_err();
    observe(&mut cooldown, "a", Ok(())).await.unwrap();
    assert_eq!(
        rejection(observe(&mut cooldown, "a", Ok(())).await),
        "These targets were just polled. Check again after 10s or use a higher `yieldTimeMs`."
    );
    observe(&mut cooldown, "b", Ok(())).await.unwrap();

    tokio::time::advance(Duration::from_millis(9_001)).await;
    assert_eq!(
        rejection(observe(&mut cooldown, "a", Ok(())).await),
        "These targets were just polled. Check again after 1s or use a higher `yieldTimeMs`."
    );
    tokio::time::advance(Duration::from_millis(999)).await;
    observe(&mut cooldown, "a", Ok(())).await.unwrap();
    assert!(observe(&mut cooldown, "a", Ok(())).await.is_err());
}
