use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::path::Path;
use std::time::SystemTime;

use super::store::{TranscriptStore, atomic_write, safe_segment};

pub(super) const LAST_OPENED_FILE: &str = "last-opened";
const LOCAL_RETENTION_FILE: &str = "local-retention.json";

/// The marker's modification time is the thread's last open on this machine.
pub(super) fn mark_opened(dir: &Path) -> io::Result<()> {
    File::options()
        .create(true)
        .append(true)
        .open(dir.join(LAST_OPENED_FILE))?
        .set_modified(SystemTime::now())
}

impl TranscriptStore {
    /// Every account with cached threads on this machine, signed in or not.
    pub async fn cached_users(&self) -> anyhow::Result<Vec<String>> {
        let root = self.root();
        tokio::task::spawn_blocking(move || {
            let entries = match fs::read_dir(&root) {
                Ok(entries) => entries,
                Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error.into()),
            };
            let mut users = Vec::new();
            for entry in entries {
                let entry = entry?;
                if entry.file_type()?.is_dir()
                    && let Ok(name) = entry.file_name().into_string()
                {
                    users.push(name);
                }
            }
            Ok(users)
        })
        .await?
    }

    /// Keeps the user's last-known local retention, so it applies while Convex is unreachable.
    pub async fn save_local_retention(&self, user: &str, policy: Vec<u8>) -> anyhow::Result<()> {
        let dir = self.root.join(safe_segment(user));
        tokio::task::spawn_blocking(move || {
            fs::create_dir_all(&dir)?;
            atomic_write(&dir.join(LOCAL_RETENTION_FILE), &policy)
        })
        .await?
    }

    pub async fn saved_local_retention(&self, user: &str) -> anyhow::Result<Option<Vec<u8>>> {
        let path = self
            .root
            .join(safe_segment(user))
            .join(LOCAL_RETENTION_FILE);
        match tokio::fs::read(path).await {
            Ok(policy) => Ok(Some(policy)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Open threads stay, which includes runs on this machine because a run watches its transcript.
    pub async fn remove_threads_opened_before(
        &self,
        user: &str,
        cutoff: SystemTime,
    ) -> anyhow::Result<()> {
        for thread in self.cached_thread_ids(user).await? {
            let dir = self.thread_dir(user, &thread);
            let Some(idle) = self.lock_idle_thread(&dir).await else {
                continue;
            };
            tokio::task::spawn_blocking(move || {
                let _idle = idle;
                if let Err(error) = remove_if_opened_before(&dir, cutoff) {
                    tracing::warn!("failed to remove cached thread {}: {error}", dir.display());
                }
            })
            .await?;
        }
        Ok(())
    }
}

fn remove_if_opened_before(dir: &Path, cutoff: SystemTime) -> io::Result<()> {
    match fs::metadata(dir.join(LAST_OPENED_FILE)) {
        Ok(marker) if marker.modified()? < cutoff => fs::remove_dir_all(dir),
        Ok(_) => Ok(()),
        // Directory times record writes, not opens, so caches from before the marker
        // start their retention now.
        Err(error) if error.kind() == ErrorKind::NotFound => mark_opened(dir),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests;
