//! Who follows the conversation of an intent: everything so far, then each change. Each one has a thread of its own, so
//! that one that is slow holds nobody, and no change is told by who holds something.

use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        mpsc,
    },
};

use serde::Serialize;

use super::{super::intents::get_intent, At, live_view, partial};
use crate::{
    error::Result,
    flow::{
        turn::held,
        types::{LiveItem, LiveView},
    },
    system,
};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum LiveEvent {
    /// First, and only once.
    All {
        view: LiveView,
        items: Vec<LiveItem>,
        partial: String,
    },
    Item {
        item: LiveItem,
    },
    /// What it is saying, so far.
    Partial {
        text: String,
    },
    View {
        view: LiveView,
    },
}

#[derive(Clone)]
pub enum Change {
    Item(LiveItem),
    Partial(String),
    /// It is read when it is told, so the last one told is how things are.
    View,
}

struct Watcher {
    id: u64,
    at: At,
    to: mpsc::Sender<Change>,
}
static WATCHERS: Mutex<Vec<Watcher>> = Mutex::new(Vec::new());

pub fn tell(at: &At, change: Change) {
    for w in held(&WATCHERS).iter().filter(|w| w.at == *at) {
        let _ = w.to.send(change.clone());
    }
}

/// Dropping it ends it.
pub struct Watching {
    id: u64,
    over: Arc<AtomicBool>,
}
impl Drop for Watching {
    fn drop(&mut self) {
        self.over.store(true, Relaxed);
        held(&WATCHERS).retain(|w| w.id != self.id);
    }
}

/// Follows an intent's conversation; `f` runs on a thread of its own.
pub fn watch(home: &Path, project: &str, name: &str, f: impl Fn(LiveEvent) + Send + 'static) -> Result<Watching> {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let at = At::of(home, &get_intent(home, project, name)?);
    let id = LAST.fetch_add(1, Relaxed);
    let (to, changes) = mpsc::channel();
    let watching = Watching {
        id,
        over: Arc::default(),
    };
    // from here on nothing is missed; what is in the first event too is not told again
    held(&WATCHERS).push(Watcher { id, at: at.clone(), to });
    let view = live_view(home, &at.project, &at.name)?;
    let items = at.items();
    let last = items.last().map_or(0, |x| x.id);
    let partial = partial(&at);
    let over = watching.over.clone();
    system::spawn(move || {
        let tell = |e| {
            if !over.load(Relaxed) {
                f(e);
            }
        };
        tell(LiveEvent::All { view, items, partial });
        for change in changes {
            match change {
                Change::Item(item) if item.id <= last => {}
                Change::Item(item) => tell(LiveEvent::Item { item }),
                Change::Partial(text) => tell(LiveEvent::Partial { text }),
                // the intent may be gone
                Change::View => {
                    if let Ok(view) = live_view(&at.home, &at.project, &at.name) {
                        tell(LiveEvent::View { view });
                    }
                }
            }
        }
    });
    Ok(watching)
}
