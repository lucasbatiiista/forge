//! The agent's own terminal inside the app: the same `forge-core continue <intent>` that a terminal window would run, on a
//! pseudo-terminal of the engine, for every agent. One for each intent; it outlives the page that shows it, and ends with
//! the engine. Whoever writes to it can make the agent do anything the user can: every call needs the terminal's own id.

use std::{
    collections::{BTreeMap, VecDeque, hash_map::RandomState},
    hash::{BuildHasher, Hasher},
    path::Path,
    sync::{
        Arc, LazyLock, Mutex, MutexGuard, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        mpsc,
    },
};

use serde_json::{Value, json};

use super::{
    agents::{self, choose_agent, continue_command, folder_of, openable},
    intents::get_intent,
    live::{self, At, TERMINAL},
    turn::{NOT_FOR_AGENTS, held},
    types::*,
};
use crate::{
    error::*,
    pty::{self, Pty, Size, Start},
    system, text, work,
};

const MAX_TERMINALS: usize = 4;
/// What a page that comes back gets again.
const KEEP_BYTES: usize = 512 * 1024;
const INPUT_MAX: usize = 200_000;

struct Terminal {
    id: String,
    at: At,
    agent: String,
    /// None only while it starts.
    pty: OnceLock<Arc<Pty>>,
    stopped: AtomicBool,
    screen: Mutex<Screen>,
}
#[derive(Default)]
struct Screen {
    kept: VecDeque<Vec<u8>>,
    size: usize,
    viewer: Option<(u64, mpsc::Sender<TerminalEvent>)>,
    /// A page showed it already.
    seen: bool,
    /// How it ended: a page may have found it just before.
    over: Option<TerminalEvent>,
}
static OPEN: LazyLock<Mutex<BTreeMap<At, Arc<Terminal>>>> = LazyLock::new(Mutex::default);
fn open() -> MutexGuard<'static, BTreeMap<At, Arc<Terminal>>> {
    held(&OPEN)
}

pub fn can_terminal() -> bool {
    true
}
pub(super) fn terminal_of(at: &At) -> Option<String> {
    open().get(at).map(|t| t.id.clone())
}

fn number(n: &Value, min: u16, max: u16, or: u16) -> u16 {
    n.as_f64()
        .map_or(or, |n| (n + 0.5).floor().clamp(min.into(), max.into()) as u16)
}
fn size(cols: &Value, rows: &Value) -> Size {
    Size {
        cols: number(cols, 20, 500, 100),
        rows: number(rows, 5, 200, 28),
    }
}

impl Terminal {
    /// As closing its window does.
    fn end(&self) {
        self.stopped.store(true, Relaxed);
        if let Some(pty) = self.pty.get() {
            pty.end();
        }
    }
    fn wrote(&self, bytes: &[u8]) {
        let mut s = held(&self.screen);
        s.kept.push_back(bytes.to_vec());
        s.size += bytes.len();
        while s.size > KEEP_BYTES && s.kept.len() > 1 {
            s.size -= s.kept.pop_front().map_or(0, |p| p.len());
        }
        if let Some((_, viewer)) = &s.viewer {
            let data = bytes.to_vec();
            let _ = viewer.send(TerminalEvent::Data { data });
        }
    }
    /// It ended here, and did not go to a window of its own: inside Forge is where the agent goes on again.
    fn over(self: &Arc<Self>, code: Option<i32>) {
        let At { home, project, name } = &self.at;
        if let_go(self) && self.at.chosen() == Some(format!("{}{TERMINAL}", self.agent)) {
            // the intent may have been canceled or gone meanwhile
            let _ = live::choose_for(home, project, name, &json!(self.agent));
        }
        let stopped = self.stopped.load(Relaxed);
        {
            let mut s = held(&self.screen);
            let end = TerminalEvent::End { code, stopped };
            if let Some((_, viewer)) = s.viewer.take() {
                let _ = viewer.send(end.clone());
            }
            s.over = Some(end);
        }
        live::show(&self.at);
    }
}
/// Whether it was still the one of its intent.
fn let_go(t: &Arc<Terminal>) -> bool {
    let mut open = open();
    let its = open.get(&t.at).is_some_and(|x| Arc::ptr_eq(x, t));
    if its {
        open.remove(&t.at);
    }
    its
}
/// Nobody else can guess it.
fn new_id() -> String {
    let part = || RandomState::new().build_hasher().finish();
    format!("{:016x}{:016x}", part(), part())
}

/// Opens it, or answers with the one that is open: `{ agent?, cols?, rows? }`. Like any terminal, it takes the intent over
/// from the conversation in the app.
pub fn start_terminal(home: &Path, project: &str, name: &str, input: &Value) -> Result<String> {
    let i = get_intent(home, project, name)?;
    openable(&i)?;
    let at = At::of(home, &i);
    let agent = choose_agent(home, project, &input["agent"], true)?;
    let same = |t: &Arc<Terminal>| t.agent == agent.id && !t.stopped.load(Relaxed);
    if let Some(id) = open().get(&at).filter(|t| same(t)).map(|t| t.id.clone()) {
        return Ok(id);
    }
    live::need_rest(home, &i)?;
    let cwd = folder_of(home, project)?;
    let t = Arc::new(Terminal {
        id: new_id(),
        at: at.clone(),
        agent: agent.id.clone(),
        pty: OnceLock::new(),
        stopped: AtomicBool::new(false),
        screen: Mutex::default(),
    });
    let before = {
        let mut open = open();
        if let Some(there) = open.get(&at).filter(|t| same(t)) {
            return Ok(there.id.clone()); // another entry opened it meanwhile
        }
        if open.len() - usize::from(open.contains_key(&at)) >= MAX_TERMINALS {
            return invalid(format!("{MAX_TERMINALS} terminals are already open; end one first"));
        }
        open.insert(at.clone(), t.clone())
    };
    if let Some(before) = before {
        before.end();
    }
    // now that this has the place, no conversation starts
    let started = live::need_rest(home, &i)
        .and_then(|()| run(&t, &i, &cwd, size(&input["cols"], &input["rows"])))
        .and_then(|begun| {
            agents::take_over(&at, &agent)?;
            Ok(begun)
        });
    match started {
        Ok(begun) => {
            drop(begun);
            if t.stopped.load(Relaxed) {
                t.end(); // asked while it started
            }
            Ok(t.id.clone())
        }
        Err(e) => {
            let_go(&t);
            t.end();
            Err(e)
        }
    }
}
/// Its end waits for the answer to be dropped: a program can leave before what is written of its start.
fn run(t: &Arc<Terminal>, i: &IntentView, cwd: &Path, size: Size) -> Result<mpsc::Sender<()>> {
    let command = continue_command(i, &t.agent);
    let (program, args) = command.split_first().expect("a program");
    let home = system::normal(&t.at.home);
    let env = [
        ("TERM", Some("xterm-256color")),
        ("COLORTERM", Some("truecolor")),
        ("FORGE_HOME", home.to_str()),
        (NOT_FOR_AGENTS, None),
    ];
    let how = Start {
        program,
        args,
        cwd,
        env: &env,
        size,
    };
    let (begun, ready) = mpsc::channel::<()>();
    let (its, writes, ends) = (t.clone(), t.clone(), t.clone());
    let work = work::begin(move || its.end());
    let pty = pty::start(
        &how,
        move |bytes| writes.wrote(bytes),
        move |code| {
            let _ = ready.recv();
            ends.over(code);
            drop(work); // the engine may leave
        },
    )?;
    let _ = t.pty.set(pty);
    Ok(begun)
}

fn find(home: &Path, id: &Value) -> Result<Arc<Terminal>> {
    let found = open()
        .values()
        .find(|t| *id == t.id.as_str() && t.at.home == home)
        .cloned();
    found.map_or_else(|| not_found("that terminal is not open"), Ok)
}

/// Dropping it ends it; the terminal goes on.
pub struct Watching {
    id: u64,
    terminal: Arc<Terminal>,
}
impl Drop for Watching {
    fn drop(&mut self) {
        let mut screen = held(&self.terminal.screen);
        if screen.viewer.as_ref().is_some_and(|(id, _)| *id == self.id) {
            screen.viewer = None;
        }
    }
}

/// Shows it: everything so far, then each piece. Only the newest one, since two of different sizes would fight over it; the
/// one before is told. `f` runs on a thread of its own.
pub fn watch(home: &Path, id: &Value, f: impl Fn(TerminalEvent) + Send + 'static) -> Result<Watching> {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let terminal = find(home, id)?;
    let id = LAST.fetch_add(1, Relaxed);
    let (viewer, events) = mpsc::channel();
    {
        let mut s = held(&terminal.screen);
        if let Some((_, before)) = s.viewer.take() {
            let _ = before.send(TerminalEvent::Taken);
        }
        let data = s.kept.iter().flatten().copied().collect();
        let first = !std::mem::replace(&mut s.seen, true);
        let _ = viewer.send(TerminalEvent::All { data, first });
        match s.over.clone() {
            Some(end) => drop(viewer.send(end)),
            None => s.viewer = Some((id, viewer)),
        }
    }
    system::spawn(move || events.into_iter().for_each(f));
    Ok(Watching { id, terminal })
}

/// Types in it, as from a keyboard.
pub fn write(home: &Path, id: &Value, data: &Value) -> Result<()> {
    let t = find(home, id)?;
    let Some(typed) = data.as_str().filter(|d| text::len(d) <= INPUT_MAX) else {
        return invalid(format!("what is typed is a text of up to {INPUT_MAX} characters"));
    };
    if let Some(pty) = t.pty.get() {
        pty.write(typed.as_bytes());
    }
    Ok(())
}
/// The size it has now.
pub fn resize(home: &Path, id: &Value, cols: &Value, rows: &Value) -> Result<Size> {
    let (t, size) = (find(home, id)?, size(cols, rows));
    if let Some(pty) = t.pty.get() {
        pty.resize(size);
    }
    Ok(size)
}
pub fn stop(home: &Path, id: &Value) -> Result<()> {
    find(home, id)?.end();
    Ok(())
}

/// The conversation in the app takes the intent back, or the intent is canceled.
pub fn end_terminal_of(home: &Path, project: &str, name: &str) {
    let gone = open().remove(&At::new(home, project, name));
    if let Some(t) = gone {
        t.end();
    }
}
