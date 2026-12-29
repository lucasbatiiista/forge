//! One turn of an agent, whatever its program: a driver starts the program, says what it does and stops it.

use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{Arc, Mutex, MutexGuard, PoisonError, mpsc},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{error::*, system};

/// What an agent wrote or did, as the conversation shows it. `kind`: user, text, tool or note.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewItem {
    pub kind: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl NewItem {
    pub fn text(text: impl Into<String>) -> Self {
        Self {
            kind: "text".into(),
            text: text.into(),
            ..Self::default()
        }
    }
    pub fn tool(tool: &str, text: impl Into<String>) -> Self {
        Self {
            kind: "tool".into(),
            text: text.into(),
            tool: Some(tool.into()),
            detail: None,
        }
    }
}

/// How much of the plan's windows is used, in percent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Usage {
    pub session: Option<i64>,
    pub week: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct TurnInput {
    pub home: PathBuf,
    pub project: String,
    pub cwd: PathBuf,
    /// The project's other folders.
    pub folders: Vec<PathBuf>,
    /// To go on with.
    pub session: Option<String>,
    pub message: String,
    /// Forge's tools for this turn, and no other.
    pub tools: Vec<String>,
    /// Those it must not call even when the user's own settings allow them; only Claude Code needs to be told.
    pub denied: Vec<String>,
    pub mode: Mode,
}

#[derive(Debug, Clone, Default)]
pub enum Mode {
    /// The conversation of an intent.
    #[default]
    Page,
    /// It writes in `cwd` and nowhere else, with no command and no tool of Forge; its instructions.
    Build { system: String },
    /// One answer and nothing kept: its own instructions, and the arguments of its own MCP server. `reads`: a job that takes
    /// the project's files, and not a short text.
    Once {
        system: String,
        server: Vec<String>,
        reads: bool,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum TurnEvent {
    Session(String),
    /// It answers with an API key, billed by use.
    ApiKey(bool),
    Usage(Usage),
    Item(NewItem),
    /// What it is saying, so far.
    Partial(String),
    /// That the turn used, when the program says it.
    Tokens(u64),
}
pub type Events = Arc<dyn Fn(TurnEvent) + Send + Sync>;

/// `lost`: it no longer has that session, and did nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TurnEnd {
    pub failure: Option<String>,
    pub lost: bool,
}

pub trait Driver: Send + Sync {
    fn pid(&self) -> u32;
    /// Asks it to stop, as Esc does in its terminal.
    fn stop(&self);
    fn kill(&self);
}

/// A turn at work. Its end comes once, after its last event.
pub struct Turn {
    pub driver: Arc<dyn Driver>,
    pub end: mpsc::Receiver<TurnEnd>,
}
/// Each program has one: `turn_claude::start`, `turn_acp::start`, `turn_codex::start`. One that is not there, or does not
/// start, is an error: there is no turn, and nothing to end.
pub type Start = fn(&TurnInput, Events) -> Result<Turn>;

/// The interface says these in the user's language.
pub const NOT_SIGNED_IN: &str = "not-signed-in";
pub const ACTED_ALONE: &str = "acted-alone";

/// Forge's server in a conversation of the app, by a name of its own: the user may have `forge` registered, with every tool
/// and other permissions.
pub const PAGE_SERVER: &str = "forge_page";

/// The program of Forge's MCP server, and the arguments before a turn's own: `forge-core mcp`.
pub fn mcp_server() -> (PathBuf, Vec<String>) {
    let own = std::env::current_exe().unwrap_or_else(|_| "forge-core".into());
    (system::var("FORGE_CORE").map_or(own, PathBuf::from), vec!["mcp".into()])
}

/// A call to it, in Forge's words.
pub fn page_tool(tool: &str, args: &Value) -> NewItem {
    let of = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| args[*k].as_str())
            .unwrap_or_default()
            .to_string()
    };
    match tool {
        "read_file" => NewItem::tool("read", of(&["path"])),
        "list_files" | "search_files" => {
            let text = of(&["text", "pattern", "path"]);
            NewItem::tool("search", if text.is_empty() { ".".into() } else { text })
        }
        _ => NewItem::tool(tool, ""),
    }
}

/// A file or folder as the user knows it: from the project's implementation folder.
pub fn near(cwd: &Path, path: &str) -> String {
    if path.is_empty() {
        return String::new();
    }
    let at = cwd.join(path);
    if !system::holds(cwd, &at) {
        return path.to_string();
    }
    let r = system::within(cwd, &at);
    if r.is_empty() { ".".into() } else { r }
}

/// A Forge started from inside an agent's own terminal must not look like a part of that session.
pub const NOT_FOR_AGENTS: &str = "CLAUDECODE";

/// A line of a program's output that is a JSON object. JavaScript may cut a text in the middle of a character, which is
/// half a pair here: it shows as unknown, and the message is not lost.
fn message(line: &str) -> Option<Value> {
    static HALF: std::sync::LazyLock<fancy_regex::Regex> = std::sync::LazyLock::new(|| {
        let (first, second) = (r"\\u[dD][89abAB][0-9a-fA-F]{2}", r"\\u[dD][c-fC-F][0-9a-fA-F]{2}");
        fancy_regex::Regex::new(&format!("{first}(?!{second})|(?<!{first}){second}")).expect("a valid pattern")
    });
    let read = serde_json::from_str(line).or_else(|_| serde_json::from_str(&HALF.replace_all(line, r"\ufffd")));
    read.ok().filter(Value::is_object)
}

// ---------- a program and what it started ----------

/// They end together. Signals go out only while the program was not collected: after that its number may be of another.
pub struct Group {
    pid: u32,
    here: Mutex<bool>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    /// Its terminal went away.
    HangUp,
    /// It may close by itself.
    Close,
    Kill,
}
impl Group {
    /// Of a program that leads a process group (`system::command`), just started.
    pub fn new(pid: u32) -> Self {
        Self {
            pid,
            here: Mutex::new(true),
        }
    }
    pub fn pid(&self) -> u32 {
        self.pid
    }
    /// Windows has only one way to end them.
    pub fn signal(&self, signal: Signal) {
        let here = held(&self.here);
        if !*here {
            return;
        }
        #[cfg(unix)]
        // SAFETY: only sends a signal, to the group of a program that was not collected yet
        unsafe {
            let signal = match signal {
                Signal::HangUp => libc::SIGHUP,
                Signal::Close => libc::SIGTERM,
                Signal::Kill => libc::SIGKILL,
            };
            libc::kill(-(self.pid as i32), signal);
        }
        #[cfg(windows)]
        {
            let _ = signal;
            system::end_tree(self.pid, false);
        }
    }
    /// Waits until the program ends, and leaves it to be collected; on Windows its handle, which the caller has, is what
    /// keeps the number.
    #[cfg(unix)]
    pub fn wait(&self) {
        loop {
            // SAFETY: fills a struct of ours; the program is a child of this process
            let r = unsafe {
                let mut info: libc::siginfo_t = std::mem::zeroed();
                libc::waitid(libc::P_PID, self.pid as _, &mut info, libc::WEXITED | libc::WNOWAIT)
            };
            if r == 0 || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
                return;
            }
        }
    }
    /// To be called right before collecting it.
    pub fn over(&self) {
        *held(&self.here) = false;
    }
}
/// Asks to close, and ends what did not after a moment.
pub fn end_soon(group: &Arc<Group>, first: Option<Signal>, after: Duration) {
    if let Some(first) = first {
        group.signal(first);
    }
    let group = group.clone();
    system::spawn(move || {
        std::thread::sleep(after);
        group.signal(Signal::Kill);
    });
}

pub fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How long an ended program's output is waited for, when something it left behind keeps it open.
const LAST_WORDS: Duration = Duration::from_secs(1);
const CLOSE: Duration = Duration::from_secs(2);

/// A program that takes and gives lines of JSON.
pub struct Program {
    pub group: Arc<Group>,
    input: Mutex<Option<mpsc::Sender<String>>>,
}
impl Program {
    /// Never waits, not even for a program that does not read; one that left tells why by its end.
    pub fn send(&self, m: &Value) {
        if let Some(input) = &*held(&self.input) {
            let _ = input.send(format!("{m}\n"));
        }
    }
    /// Nothing more to say: the program sees the end of its input.
    pub fn close(&self) {
        held(&self.input).take();
    }
    pub fn kill(&self) {
        end_soon(&self.group, Some(Signal::Close), CLOSE);
    }
}

/// What the one who follows the program has: its messages, in order, on one thread.
pub struct Talk {
    pub program: Arc<Program>,
    messages: mpsc::Receiver<Option<Value>>,
    closed: bool,
    ended: mpsc::Receiver<()>,
    errors: Arc<Mutex<Vec<u8>>>,
}
impl Talk {
    /// Waits for the next message; none when there will be no more.
    pub fn message(&mut self) -> Option<Value> {
        if self.closed {
            return None;
        }
        let m = self.messages.recv().ok().flatten();
        self.closed = m.is_none();
        m
    }
    /// The turn is over: no more input, and a program that stays is ended after a moment.
    pub fn finish(&self) {
        self.program.close();
        let group = self.program.group.clone();
        system::spawn(move || {
            std::thread::sleep(CLOSE);
            end_soon(&group, Some(Signal::Close), CLOSE / 4);
        });
    }
    /// Waits until the program is gone. What it printed as errors, which says why.
    pub fn end(self) -> String {
        let _ = self.ended.recv();
        String::from_utf8_lossy(&held(&self.errors)).trim().to_string()
    }
}

/// The answer to a call that nobody will answer: the program left.
pub fn no_answer() -> Value {
    serde_json::json!({ "error": { "code": 0, "message": "" } })
}

/// Starts an agent's program in `cwd`.
pub fn talk(name: &str, args: &[String], cwd: &Path) -> Result<Talk> {
    if !system::has_program(name) {
        let why = format!("{name} is not installed on this machine");
        return Err(Error::new(Code::ToolMissing, why));
    }
    let mut child = system::command(name)
        .args(args)
        .current_dir(cwd)
        .env_remove(NOT_FOR_AGENTS)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::new(Code::Unavailable, format!("{name} did not start: {e}")))?;
    let group = Arc::new(Group::new(child.id()));
    let (input, lines) = mpsc::channel::<String>();
    if let Some(mut to) = child.stdin.take() {
        // it ends when the program leaves or the input is closed
        system::spawn(move || lines.iter().all(|l| to.write_all(l.as_bytes()).is_ok()));
    }
    let (say, messages) = mpsc::channel();
    // held by the two that read: when both are done the channel closes
    let (reading, read) = mpsc::channel::<()>();
    if let Some(out) = child.stdout.take() {
        let (say, reading) = (say.clone(), reading.clone());
        system::spawn(move || {
            let mut out = BufReader::new(out);
            let mut line = Vec::new();
            while out.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
                if let Some(m) = message(&String::from_utf8_lossy(&line)) {
                    let _ = say.send(Some(m));
                }
                line.clear();
            }
            let _ = say.send(None);
            drop(reading);
        });
    }
    let errors = Arc::new(Mutex::new(Vec::new()));
    if let Some(mut from) = child.stderr.take() {
        let errors = errors.clone();
        system::spawn(move || {
            let mut piece = [0; 4096];
            while let Ok(n @ 1..) = from.read(&mut piece) {
                held(&errors).extend_from_slice(&piece[..n]);
            }
            drop(reading);
        });
    }
    let (tell, ended) = mpsc::channel();
    let its = group.clone();
    system::spawn(move || {
        collect(&its, &mut child, &read);
        let _ = say.send(None);
        let _ = tell.send(());
    });
    Ok(Talk {
        program: Arc::new(Program {
            group,
            input: Mutex::new(Some(input)),
        }),
        messages,
        closed: false,
        ended,
        errors,
    })
}

/// Waits for a program to end and for its output (`read` closes when who reads it is done). What it left running may
/// keep the output open: it does not hold the result, and ends.
pub fn collect(group: &Group, child: &mut Child, read: &mpsc::Receiver<()>) -> Option<i32> {
    #[cfg(unix)]
    group.wait();
    #[cfg(windows)]
    let _ = child.wait();
    if read.recv_timeout(LAST_WORDS) == Err(mpsc::RecvTimeoutError::Timeout) {
        group.signal(Signal::Kill);
        let _ = read.recv_timeout(LAST_WORDS / 2);
    }
    group.over();
    child.wait().ok().and_then(|s| s.code())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_a_character_does_not_lose_the_message() {
        let text = |line: &str| message(line).map(|m| m["a"].as_str().unwrap_or_default().to_string());
        assert_eq!(text(r#"{"a":"x\ud83d\ude00"}"#).as_deref(), Some("x😀"));
        assert_eq!(text(r#"{"a":"x\ud83d"}"#).as_deref(), Some("x\u{fffd}"));
        assert_eq!(text(r#"{"a":"\ude00x"}"#).as_deref(), Some("\u{fffd}x"));
        assert!(message("not json").is_none() && message("[1]").is_none());
    }
}
