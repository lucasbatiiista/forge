//! What goes on after the call that started it: an agent at work, a summary being written, a construction. The engine does
//! not leave while there is any, and ends them when it is told to.

use std::{
    collections::BTreeMap,
    sync::{
        LazyLock, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

type Stop = Box<dyn Fn() + Send>;

static GOING: LazyLock<Mutex<BTreeMap<u64, Stop>>> = LazyLock::new(Mutex::default);
static LAST: AtomicU64 = AtomicU64::new(0);
static VERSION: AtomicU64 = AtomicU64::new(0);

fn going() -> MutexGuard<'static, BTreeMap<u64, Stop>> {
    GOING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// It goes on for as long as this lives.
pub struct Work(u64);

/// `stop` ends it soon, without waiting: the engine leaves. It must not begin nor end a work by itself.
pub fn begin(stop: impl Fn() + Send + 'static) -> Work {
    let id = LAST.fetch_add(1, Ordering::Relaxed);
    going().insert(id, Box::new(stop));
    changed();
    Work(id)
}
impl Drop for Work {
    fn drop(&mut self) {
        going().remove(&self.0);
        changed();
    }
}

pub fn is_going() -> bool {
    !going().is_empty()
}

/// Something that shows and is in no file changed: whoever watches looks again.
pub fn changed() {
    VERSION.fetch_add(1, Ordering::Relaxed);
}
pub fn version() -> u64 {
    VERSION.load(Ordering::Relaxed)
}

/// Tells all of them to stop and waits; false when some took longer than that.
pub fn end_all(most: Duration) -> bool {
    going().values().for_each(|stop| stop());
    let start = Instant::now();
    while is_going() {
        if start.elapsed() >= most {
            return false;
        }
        thread::sleep(Duration::from_millis(20));
    }
    true
}
