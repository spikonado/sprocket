use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

const CAPACITY: usize = 4;

/// The most recent results per file, one per path, keyed by the version they came from.
pub(crate) struct KiCadCache<T = Arc<[u8]>>(Mutex<VecDeque<Entry<T>>>);

impl<T> Default for KiCadCache<T> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

struct Entry<T> {
    path: PathBuf,
    key: String,
    value: T,
}

impl<T: Clone> KiCadCache<T> {
    pub fn get(&self, path: &Path, key: &str) -> Option<T> {
        self.find(|entry| entry.path == path && entry.key == key)
    }

    /// The entry for `path` whatever its version, for callers that check freshness themselves.
    pub fn latest(&self, path: &Path) -> Option<T> {
        self.find(|entry| entry.path == path)
    }

    fn find(&self, matches: impl Fn(&Entry<T>) -> bool) -> Option<T> {
        let mut recent = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let index = recent.iter().position(matches)?;
        let entry = recent.remove(index)?;
        let value = entry.value.clone();
        recent.push_front(entry);
        Some(value)
    }

    pub fn insert(&self, path: PathBuf, key: String, value: T) {
        let mut recent = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        recent.retain(|entry| entry.path != path);
        recent.push_front(Entry { path, key, value });
        recent.truncate(CAPACITY);
    }
}
