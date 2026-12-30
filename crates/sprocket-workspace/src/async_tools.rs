use std::collections::HashMap;
use std::future::Future;
use std::time::Duration;

use tokio::time::{Instant, sleep_until};
use tokio_util::sync::CancellationToken;

const ZERO_POLL_COOLDOWN: Duration = Duration::from_secs(10);

/// The wait that every target of one poll shares. It closes at its deadline or
/// as soon as any target settles, so a poll returns on its first news.
#[derive(Clone, Debug)]
pub struct PollWindow {
    deadline: Instant,
    immediate: bool,
    settled: CancellationToken,
}

impl PollWindow {
    pub fn after_ms(yield_time_ms: u64) -> Self {
        Self {
            deadline: Instant::now() + Duration::from_millis(yield_time_ms),
            immediate: yield_time_ms == 0,
            settled: CancellationToken::new(),
        }
    }

    /// Whether the caller asked for a snapshot without waiting.
    pub fn is_immediate(&self) -> bool {
        self.immediate
    }

    pub fn close(&self) {
        self.settled.cancel();
    }

    pub async fn closed(&self) {
        tokio::select! {
            _ = sleep_until(self.deadline) => {}
            _ = self.settled.cancelled() => {}
        }
    }
}

/// Zero-wait polls of the same targets, keyed by those targets.
#[derive(Debug, Default)]
pub struct ZeroPollCooldown {
    last_success: HashMap<String, Instant>,
}

impl ZeroPollCooldown {
    /// Runs `read`, rejecting it while `key` is on cooldown. Only a successful
    /// read starts the cooldown.
    pub async fn observe<T, E>(
        &mut self,
        key: String,
        on_cooldown: impl FnOnce(ZeroPollCooldownError) -> E,
        read: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        let now = Instant::now();
        self.last_success
            .retain(|_, success| now.duration_since(*success) < ZERO_POLL_COOLDOWN);
        if let Some(success) = self.last_success.get(&key) {
            let remaining = ZERO_POLL_COOLDOWN - now.duration_since(*success);
            return Err(on_cooldown(ZeroPollCooldownError {
                remaining_seconds: remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0),
            }));
        }
        let value = read.await?;
        self.last_success.insert(key, Instant::now());
        Ok(value)
    }
}

#[derive(Debug, thiserror::Error)]
#[error("zero poll is on cooldown for {remaining_seconds}s")]
pub struct ZeroPollCooldownError {
    remaining_seconds: u64,
}

impl ZeroPollCooldownError {
    pub fn message(&self, pending_message: &str) -> String {
        format!(
            "{pending_message} Check again after {}s or use a higher `yieldTimeMs`.",
            self.remaining_seconds
        )
    }
}

#[cfg(test)]
mod tests;
