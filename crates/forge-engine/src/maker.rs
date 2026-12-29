//! Who creates what: an item an agent created keeps the agent's name in `made_by`, and one the user created has none.
//! The name is never an argument of an action: the entry of the agents runs each one inside `as_agent`, so nothing the
//! app or the terminal sends can claim an agent.

use std::cell::RefCell;

use serde_json::Value;

thread_local! {
    static AGENT: RefCell<Option<String>> = const { RefCell::new(None) };
}

pub fn as_agent<T>(name: Option<&str>, run: impl FnOnce() -> T) -> T {
    struct Restore(Option<String>);
    impl Drop for Restore {
        fn drop(&mut self) {
            AGENT.set(self.0.take());
        }
    }
    let _restore = Restore(AGENT.replace(name.map(str::to_string)));
    run()
}

pub fn agent_now() -> Option<String> {
    AGENT.with_borrow(Clone::clone)
}

/// What a file says; anything else in it is nobody's name.
pub fn made_by_in(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    let name = s.trim();
    (!name.is_empty() && crate::text::len(s) <= 60 && !s.chars().any(|c| c < ' ')).then(|| name.to_string())
}
