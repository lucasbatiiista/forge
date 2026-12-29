//! One change at a time of the same thing, by name. The engine is the only one that writes, so a lock lives in its memory.
//!
//! Order, always: the turn of the action (`actions::writing`), then a lock of these, then whatever is inside. Who holds a
//! lock never asks for the turn, nor for the same lock again.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, PoisonError},
};

pub fn with_lock<T>(home: &Path, name: &str, run: impl FnOnce() -> T) -> T {
    type Locks = HashMap<(PathBuf, String), Arc<Mutex<()>>>;
    static LOCKS: LazyLock<Mutex<Locks>> = LazyLock::new(Mutex::default);
    let lock = {
        let mut locks = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
        locks.entry((home.to_path_buf(), name.to_string())).or_default().clone()
    };
    let _held = lock.lock().unwrap_or_else(PoisonError::into_inner);
    run()
}
