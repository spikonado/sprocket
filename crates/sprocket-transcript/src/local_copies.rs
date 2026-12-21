use std::fs;
use std::future::Future;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use sprocket_convex::{deserialize_convex_u32, deserialize_convex_u64};

use super::attachment_store::PENDING_ATTACHMENTS_DIR;
use super::attachments::cache_attachment;
use super::store::{TranscriptStore, atomic_write, safe_segment};
use super::types::TranscriptPart;

pub(super) const LOCAL_COPY_FILE: &str = "thread.json";

/// One entry of `threads:localCopyStatus`.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCopyStatus {
    pub thread_id: String,
    #[serde(flatten)]
    pub status: CloudStatus,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CloudStatus {
    Present(CloudThread),
    /// The user deleted the thread, so its copies go too.
    Deleted,
    /// Cloud retention removed the thread; complete copies of root threads stay.
    Expired,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudThread {
    pub title: Option<String>,
    pub repository_key: String,
    pub parent_thread_id: Option<String>,
    #[serde(deserialize_with = "deserialize_convex_u64")]
    pub last_message_at: u64,
    #[serde(deserialize_with = "deserialize_convex_u32")]
    pub total_parts: u32,
}

/// What this machine knows about a cached thread. Only threads with this file, which is written
/// once their copy was complete, can be shown after the cloud drops them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCopy {
    pub title: Option<String>,
    pub repository_key: String,
    pub parent_thread_id: Option<String>,
    pub last_message_at: u64,
    /// Parts `0..saved_parts` are saved, and their attachments are cached or were deleted.
    pub saved_parts: u32,
    pub cloud: CloudState,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CloudState {
    Present,
    Expired,
}

impl LocalCopy {
    fn is_local_only(&self) -> bool {
        self.cloud == CloudState::Expired
    }
}

fn read_local_copy(dir: &Path) -> anyhow::Result<Option<LocalCopy>> {
    let path = dir.join(LOCAL_COPY_FILE);
    match fs::read(&path) {
        Ok(bytes) => {
            Ok(Some(serde_json::from_slice(&bytes).with_context(|| {
                format!("failed to parse {}", path.display())
            })?))
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

impl TranscriptStore {
    pub async fn cached_thread_ids(&self, user: &str) -> anyhow::Result<Vec<String>> {
        let dir = self.root.join(safe_segment(user));
        tokio::task::spawn_blocking(move || {
            let entries = match fs::read_dir(&dir) {
                Ok(entries) => entries,
                Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error.into()),
            };
            let mut threads = Vec::new();
            for entry in entries {
                let entry = entry?;
                if entry.file_type()?.is_dir()
                    && let Ok(name) = entry.file_name().into_string()
                    && name != PENDING_ATTACHMENTS_DIR
                {
                    threads.push(name);
                }
            }
            Ok(threads)
        })
        .await?
    }

    pub async fn local_copy(&self, user: &str, thread: &str) -> anyhow::Result<Option<LocalCopy>> {
        let dir = self.thread_dir(user, thread);
        tokio::task::spawn_blocking(move || read_local_copy(&dir)).await?
    }

    pub async fn is_local_only(&self, user: &str, thread: &str) -> anyhow::Result<bool> {
        Ok(self
            .local_copy(user, thread)
            .await?
            .is_some_and(|copy| copy.is_local_only()))
    }

    /// Threads that only this machine still has, newest first.
    pub async fn local_only_threads(&self, user: &str) -> anyhow::Result<Vec<(String, LocalCopy)>> {
        let mut threads = Vec::new();
        for thread in self.cached_thread_ids(user).await? {
            match self.local_copy(user, &thread).await {
                Ok(Some(copy)) if copy.is_local_only() => threads.push((thread, copy)),
                Ok(_) => {}
                Err(error) => tracing::warn!("skipping cached thread {thread}: {error:#}"),
            }
        }
        threads.sort_by_key(|(_, copy)| std::cmp::Reverse(copy.last_message_at));
        Ok(threads)
    }

    /// Changes the copy's metadata unless its directory was removed.
    async fn update_local_copy(
        &self,
        user: &str,
        thread: &str,
        update: impl FnOnce(Option<LocalCopy>) -> Option<LocalCopy> + Send + 'static,
    ) -> anyhow::Result<()> {
        self.with_thread_dir(user, thread, move |dir| {
            if !dir.is_dir() {
                return Ok(());
            }
            let current = read_local_copy(dir)?;
            match update(current.clone()) {
                Some(next) if Some(&next) != current.as_ref() => {
                    atomic_write(&dir.join(LOCAL_COPY_FILE), &serde_json::to_vec(&next)?)
                }
                _ => Ok(()),
            }
        })
        .await
    }

    /// Removes the thread's copy even while it is open, so a deleted thread can't come back.
    /// Waits for reads, writes and page downloads in progress, so none lands after the removal.
    pub async fn remove_thread(&self, user: &str, thread: &str) -> anyhow::Result<()> {
        let download = self.lock_key(format!("download/{user}/{thread}")).await;
        let _download = download.lock().await;
        self.with_thread_dir(user, thread, |dir| match fs::remove_dir_all(dir) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        })
        .await
    }

    /// Applies the cloud's status to the thread's copy. A present thread's copy is completed, so
    /// it stays readable once the cloud drops it. Subagent copies go with the cloud's, since only
    /// root threads are shown once the cloud drops them.
    ///
    /// `fetch(from, to)` returns the newest parts of `from..to`, newest first, and `file_url`
    /// signs an attachment download, or returns `None` for a deleted file. A failed attachment
    /// download is retried on the next call.
    pub async fn reconcile_local_copy<F, Fut, U, UFut>(
        &self,
        user: &str,
        thread: &str,
        status: CloudStatus,
        fetch: F,
        mut file_url: U,
    ) -> anyhow::Result<()>
    where
        F: FnMut(u32, u32) -> Fut,
        Fut: Future<Output = anyhow::Result<Vec<TranscriptPart>>>,
        U: FnMut(String) -> UFut,
        UFut: Future<Output = anyhow::Result<Option<String>>>,
    {
        let cloud = match status {
            CloudStatus::Deleted => return self.remove_thread(user, thread).await,
            CloudStatus::Expired => {
                return match self.local_copy(user, thread).await? {
                    Some(copy) if copy.parent_thread_id.is_none() => {
                        self.update_local_copy(user, thread, |copy| {
                            Some(LocalCopy {
                                cloud: CloudState::Expired,
                                ..copy?
                            })
                        })
                        .await
                    }
                    _ => self.remove_thread(user, thread).await,
                };
            }
            CloudStatus::Present(cloud) => cloud,
        };
        let saved = self
            .local_copy(user, thread)
            .await?
            .map_or(0, |copy| copy.saved_parts);
        let total = cloud.total_parts;
        let mut saved_parts = total;
        if saved < total {
            self.download_parts(user, thread, 0, total, fetch).await?;
            'parts: for part in self.read_parts_range(user, thread, saved, total).await? {
                for attachment in part.prompt.iter().flat_map(|prompt| &prompt.image_uploads) {
                    let Some(file_id) = attachment.file_id.clone() else {
                        continue;
                    };
                    let deleted = AtomicBool::new(false);
                    let url = async {
                        let url = file_url(file_id).await?;
                        deleted.store(url.is_none(), Ordering::Relaxed);
                        url.context("attachment file was deleted")
                    };
                    if let Err(error) =
                        cache_attachment(self, user, thread, attachment, || url).await
                        && !deleted.load(Ordering::Relaxed)
                    {
                        tracing::debug!("could not cache an attachment of {thread}: {error:#}");
                        saved_parts = part.number;
                        break 'parts;
                    }
                }
            }
        }
        self.update_local_copy(user, thread, move |_| {
            Some(LocalCopy {
                title: cloud.title,
                repository_key: cloud.repository_key,
                parent_thread_id: cloud.parent_thread_id,
                last_message_at: cloud.last_message_at,
                saved_parts,
                cloud: CloudState::Present,
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests;
