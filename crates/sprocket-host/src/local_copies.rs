use std::collections::BTreeMap;
use std::time::{Duration, SystemTime};

use anyhow::Context;
use convex::Value;
use serde::{Deserialize, Serialize};
use sprocket_transcript::LocalCopyStatus;

use crate::{DAY, Host};

/// `threads:localCopyStatus` takes at most this many threads per call.
const STATUS_BATCH: usize = 64;

#[derive(Deserialize)]
struct ThreadRetention {
    local: RetentionPeriod,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum RetentionPeriod {
    Forever(Forever),
    Span {
        #[serde(deserialize_with = "sprocket_convex::deserialize_convex_u32")]
        count: u32,
        unit: RetentionUnit,
    },
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Forever {
    Forever,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum RetentionUnit {
    Day,
    Week,
    Month,
    Year,
}

impl RetentionPeriod {
    /// `None` keeps copies forever. Unit lengths match the cloud's, so every machine agrees.
    fn length(&self) -> Option<Duration> {
        let Self::Span { count, unit } = self else {
            return None;
        };
        let days = match unit {
            RetentionUnit::Day => 1,
            RetentionUnit::Week => 7,
            RetentionUnit::Month => 30,
            RetentionUnit::Year => 365,
        };
        Some(DAY * days * *count)
    }
}

/// Brings the signed-in user's cached threads in line with the cloud, then applies their local
/// retention, the last-known one while Convex is unreachable.
pub(crate) async fn reconcile(host: &Host) -> anyhow::Result<()> {
    let Some(session) = host.native_auth.browser_session(false).await? else {
        return Ok(());
    };
    let user = session.user.id.as_str();
    let retention = local_retention(host, user).await;
    let synced = sync_statuses(host, user).await;
    if let Some(length) = retention?.and_then(|period| period.length()) {
        let cutoff = SystemTime::now()
            .checked_sub(length)
            .context("local retention reaches before the epoch")?;
        host.transcript
            .remove_threads_opened_before(user, cutoff)
            .await?;
    }
    synced
}

/// `None` when Convex is unreachable and this machine never learned the user's policy.
async fn local_retention(host: &Host, user: &str) -> anyhow::Result<Option<RetentionPeriod>> {
    let store = &host.transcript;
    let fetched = async {
        let client = host.convex_client_for(user).await?;
        client
            .query::<ThreadRetention>("uiPreferences:getThreadRetention", BTreeMap::new())
            .await
    };
    match fetched.await {
        Ok(retention) => {
            store
                .save_local_retention(user, serde_json::to_vec(&retention.local)?)
                .await?;
            Ok(Some(retention.local))
        }
        Err(error) => {
            tracing::warn!("couldn't fetch local retention, using the last known: {error:#}");
            store
                .saved_local_retention(user)
                .await?
                .map(|policy| serde_json::from_slice(&policy))
                .transpose()
                .context("failed to read the saved local retention")
        }
    }
}

async fn sync_statuses(host: &Host, user: &str) -> anyhow::Result<()> {
    let client = host.convex_client_for(user).await?;
    let store = &host.transcript;
    let threads = store.cached_thread_ids(user).await?;
    for batch in threads.chunks(STATUS_BATCH) {
        let args = BTreeMap::from([(
            "threadIds".into(),
            Value::Array(batch.iter().cloned().map(Value::from).collect()),
        )]);
        let statuses: Vec<LocalCopyStatus> = client.query("threads:localCopyStatus", args).await?;
        anyhow::ensure!(
            statuses.len() == batch.len()
                && statuses
                    .iter()
                    .zip(batch)
                    .all(|(status, thread)| status.thread_id == *thread),
            "thread statuses don't match the threads asked for"
        );
        for LocalCopyStatus { thread_id, status } in statuses {
            let thread = thread_id.as_str();
            let result = store
                .reconcile_local_copy(
                    user,
                    thread,
                    status,
                    |start, end| client.transcript_parts_page(thread, start, end),
                    |file_id| {
                        let client = &client;
                        async move {
                            Ok(client
                                .file_download(&file_id)
                                .await?
                                .map(|file| file.url))
                        }
                    },
                )
                .await;
            if let Err(error) = result {
                tracing::warn!("couldn't sync the local copy of {thread}: {error:#}");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
