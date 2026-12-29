//! For an entry that stays open: it finds the engine again when it was updated or stopped, and starts it when there is
//! none.

use std::{
    collections::BTreeMap,
    path::PathBuf,
    time::{Duration, Instant},
};

use tokio::sync::Mutex;

use crate::{client::Client, machines, program::Program, wire::Failure};

/// How the engine is reached.
#[derive(Debug, Clone)]
pub enum Way {
    /// The one of this computer, wherever it is each time: the data may have been moved, or WSL chosen.
    Usual,
    /// The one of a side of this computer, whichever is chosen.
    Side(machines::Side),
    /// The one of this folder, on this system.
    Home(PathBuf),
    /// Through a program that passes the channel on (`forge-core relay`, inside WSL while Forge is developed).
    Program(Vec<String>),
    /// The one of another computer, by its id in the list of this one.
    Machine(String),
}

/// Seconds between two attempts at a computer that does not answer: the screens ask again every second.
const PAUSES: [u64; 5] = [1, 2, 5, 15, 30];
/// When only the user can solve it: a server may refuse who insists.
const LONG_PAUSE: u64 = 300;

struct Failed {
    why: Failure,
    until: Instant,
    times: usize,
}

#[derive(Default)]
struct State {
    client: Option<Client>,
    failed: Option<Failed>,
}

pub struct Keeper {
    way: Way,
    entry: String,
    /// What the engine's programs get as environment; None: this entry's own.
    env: Option<BTreeMap<String, String>>,
    state: Mutex<State>,
}

impl Keeper {
    pub fn new(way: Way, entry: &str, env: Option<BTreeMap<String, String>>) -> Self {
        Self {
            way,
            entry: entry.into(),
            env,
            state: Mutex::default(),
        }
    }

    /// The engine, running. Whoever comes while it starts waits for the same one.
    pub async fn client(&self) -> Result<Client, Failure> {
        let mut state = self.state.lock().await;
        if let Some(c) = state.client.as_ref().filter(|c| !c.is_gone()) {
            return Ok(c.clone());
        }
        // those that waited get the same answer, and do not try one after the other
        if let Some(f) = state.failed.as_ref().filter(|f| Instant::now() < f.until) {
            return Err(f.why.clone());
        }
        let (made, far) = self.connect().await;
        match made {
            Ok(new) => {
                state.client = Some(new.clone());
                state.failed = None;
                Ok(new)
            }
            Err(why) => {
                if far {
                    let times = state.failed.as_ref().map_or(0, |f| f.times + 1);
                    let pause = match why.code.as_str() {
                        "unreachable" | "gone" => PAUSES[times.min(PAUSES.len() - 1)],
                        _ => LONG_PAUSE,
                    };
                    let until = Instant::now() + Duration::from_secs(pause);
                    state.failed = Some(Failed {
                        why: why.clone(),
                        until,
                        times,
                    });
                }
                Err(why)
            }
        }
    }

    /// The next call tries at once: the user asked, or changed what was wrong.
    pub async fn again(&self) {
        self.state.lock().await.failed = None;
    }

    async fn connect(&self) -> (Result<Client, Failure>, bool) {
        let own = || self.env.clone().unwrap_or_else(|| std::env::vars().collect());
        let route = match &self.way {
            Way::Home(home) => return (Client::connect_with(home, &self.entry, own()).await, false),
            Way::Program(command) => {
                return (Program::plain(command.clone()).connect(&self.entry, own()).await, false);
            }
            Way::Usual => machines::usual(),
            Way::Side(side) => side.route(),
            Way::Machine(id) => machines::route(id),
        };
        match route {
            Ok(route) => {
                let far = route.is_far();
                (route.connect(&self.entry, own).await, far)
            }
            Err(why) => (Err(why), false),
        }
    }
}

/// An app opened from the desktop does not get the PATH of the user's terminal, where the agents, git and gh are: their
/// shell is asked. None on Windows, or when it does not answer.
#[cfg(unix)]
pub async fn shell_environment() -> Option<BTreeMap<String, String>> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| ["/zsh", "/bash", "/fish"].iter().any(|n| s.ends_with(n)))?;
    let mark = format!("forge-{}", std::process::id()); // what the user's own files print comes before it
    let mut ask = tokio::process::Command::new(shell);
    // apart from this terminal, or an interactive shell would take it for itself
    // SAFETY: setsid may be called between fork and exec
    unsafe {
        ask.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let ask = ask
        .args(["-lic", &format!("printf '%s\\0' {mark}; env -0")])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let said = tokio::time::timeout(std::time::Duration::from_secs(10), ask)
        .await
        .ok()?
        .ok()?
        .stdout;
    let said = String::from_utf8_lossy(&said);
    let (_, vars) = said.split_once(&format!("{mark}\0"))?;
    let vars: BTreeMap<_, _> = vars
        .split('\0')
        .filter_map(|v| v.split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    vars.contains_key("PATH").then_some(vars)
}
#[cfg(windows)]
pub async fn shell_environment() -> Option<BTreeMap<String, String>> {
    None
}
