use std::hash::Hash;

use super::{WatchRegistry, lock};

impl<K: Eq + Hash, E, S> WatchRegistry<K, E, S> {
    pub fn active_count(&self) -> usize {
        lock(&self.inner).slots.len()
    }
}
