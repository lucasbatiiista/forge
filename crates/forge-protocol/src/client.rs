//! An entry's side: finds the engine of a home, starts it when there is none, and makes calls.

#[cfg(unix)]
use std::process::{Command, Stdio};
use std::{
    collections::{BTreeMap, HashMap},
    env, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::Duration,
};

use serde_json::Value;
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    sync::mpsc,
    time::{Instant, sleep, timeout},
};

use crate::{
    PROTOCOL, VERSION, place,
    wire::{self, Failure, Frame, Message},
};

const START_LIMIT: Duration = Duration::from_secs(30); // the first run may be checked by an antivirus
/// How often a side that is far hears something; it gives up after some that did not come (`relay`).
pub const BEAT: Duration = Duration::from_secs(20);
const LEAVE_LIMIT: Duration = Duration::from_secs(15);

pub fn failure(code: &str, message: impl Into<String>) -> Failure {
    Failure {
        code: code.into(),
        message: message.into(),
        hint: None,
    }
}

/// What a call gives while it runs; `Done` or `Failed` is the last.
#[derive(Debug)]
pub enum Part {
    Event(Value),
    Bytes(Vec<u8>),
    Done(Value),
    Failed(Failure),
}

type Calls = Arc<Mutex<HashMap<u32, mpsc::UnboundedSender<Part>>>>;

#[derive(Clone)]
pub struct Client {
    out: mpsc::Sender<Frame>,
    calls: Calls,
    next: Arc<AtomicU32>,
    gone: Arc<AtomicBool>,
    cwd: Cwd,
    pub engine: Arc<Engine>,
}

#[derive(Debug, Clone)]
pub struct Engine {
    pub version: String,
    pub build: String,
    pub pid: u32,
    pub home: String,
    pub catalogue: String,
}

/// The folder each call says it comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cwd {
    Own,
    /// As the distro of WSL with this name sees it.
    Wsl(String),
    /// On another computer it would name some other folder.
    None,
}

impl Cwd {
    fn now(&self) -> Option<String> {
        let here = env::current_dir().ok()?.to_string_lossy().into_owned();
        match self {
            Self::Own => Some(here),
            Self::Wsl(distro) => in_wsl(&here, distro),
            Self::None => None,
        }
    }
}

/// `C:\\x` is `/mnt/c/x` there, and `\\\\wsl.localhost\\<distro>\\x` is `/x`.
pub fn in_wsl(path: &str, distro: &str) -> Option<String> {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path).replace('\\', "/");
    if let Some(shared) = path.strip_prefix("//").or_else(|| path.strip_prefix("UNC/")) {
        let mut parts = shared.splitn(3, '/');
        let (server, name) = (parts.next()?.to_lowercase(), parts.next()?);
        let own = ["wsl.localhost", "wsl$"].contains(&server.as_str()) && name.eq_ignore_ascii_case(distro);
        return own.then(|| format!("/{}", parts.next().unwrap_or_default()));
    }
    let (disk, rest) = path.split_once(':')?;
    let letter = disk
        .chars()
        .next()
        .filter(|c| disk.len() == 1 && c.is_ascii_alphabetic())?;
    Some(format!("/mnt/{}{rest}", letter.to_ascii_lowercase()))
}

/// How the other side of a pair of streams is spoken to.
#[derive(Debug, Clone)]
pub struct Manner {
    pub cwd: Cwd,
    pub away: bool,
    /// It hears something now and then, so that a side whose connection was lost ends.
    pub beats: bool,
}
impl Default for Manner {
    fn default() -> Self {
        Self {
            cwd: Cwd::Own,
            away: false,
            beats: false,
        }
    }
}

/// A call that is running. Dropped, the engine is told that nobody waits for it.
pub struct Call {
    pub id: u32,
    parts: mpsc::UnboundedReceiver<Part>,
    client: Client,
    over: bool,
}

impl Call {
    pub async fn next(&mut self) -> Part {
        let part = self
            .parts
            .recv()
            .await
            .unwrap_or_else(|| Part::Failed(failure("gone", "the engine of Forge stopped")));
        self.over |= matches!(part, Part::Done(_) | Part::Failed(_));
        part
    }
    pub async fn send(&self, data: Vec<u8>) {
        let _ = self.client.out.send(Frame::Bytes { id: self.id, data }).await;
    }
}

impl Drop for Call {
    fn drop(&mut self) {
        self.client.calls.lock().expect("calls").remove(&self.id);
        if !self.over {
            let _ = self
                .client
                .out
                .try_send(Frame::Message(Message::Cancel { id: self.id }));
        }
    }
}

impl Client {
    /// Over any pair of streams: the engine's channel, or a program that passes it on. `env`: what the programs the engine
    /// runs for this entry need from where it was started.
    pub async fn over<S>(stream: S, entry: &str, env: BTreeMap<String, String>) -> Result<Self, Failure>
    where
        S: AsyncRead + AsyncWrite + Send + 'static,
    {
        Self::over_as(stream, entry, env, Manner::default()).await
    }

    pub async fn over_as<S>(
        stream: S,
        entry: &str,
        env: BTreeMap<String, String>,
        manner: Manner,
    ) -> Result<Self, Failure>
    where
        S: AsyncRead + AsyncWrite + Send + 'static,
    {
        let (mut from, mut to) = tokio::io::split(stream);
        let hello = Message::Hello {
            protocol: PROTOCOL,
            version: VERSION.into(),
            entry: entry.into(),
            env,
            away: manner.away,
        };
        let io = |e: io::Error| failure("gone", format!("the engine of Forge did not answer: {e}"));
        wire::write(&mut to, &Frame::Message(hello)).await.map_err(io)?;
        let engine = match wire::read(&mut from).await.map_err(io)? {
            Frame::Message(Message::Welcome {
                version,
                build,
                pid,
                home,
                catalogue,
                ..
            }) => Engine {
                version,
                build,
                pid,
                home,
                catalogue,
            },
            Frame::Message(Message::Failed { error, .. }) => return Err(error),
            _ => return Err(failure("gone", "the engine of Forge did not answer")),
        };
        let (out, mut waiting) = mpsc::channel::<Frame>(64);
        let calls: Calls = Arc::default();
        tokio::spawn(async move {
            loop {
                let frame = if manner.beats {
                    match timeout(BEAT, waiting.recv()).await {
                        Ok(frame) => frame,
                        // no call has this number: only a sign of life, which every engine understands
                        Err(_) => Some(Frame::Message(Message::Cancel { id: 0 })),
                    }
                } else {
                    waiting.recv().await
                };
                let Some(frame) = frame else { break };
                if wire::write(&mut to, &frame).await.is_err() {
                    break;
                }
            }
            let _ = to.shutdown().await; // nobody uses it any more: the engine need not wait for this entry
        });
        let answers = calls.clone();
        let gone = Arc::new(AtomicBool::new(false));
        let over = gone.clone();
        tokio::spawn(async move {
            while let Ok(frame) = wire::read(&mut from).await {
                let (id, part) = match frame {
                    Frame::Bytes { id, data } => (id, Part::Bytes(data)),
                    Frame::Message(Message::Event { id, value }) => (id, Part::Event(value)),
                    Frame::Message(Message::Done { id, value }) => (id, Part::Done(value)),
                    Frame::Message(Message::Failed { id, error }) => (id, Part::Failed(error)),
                    _ => continue,
                };
                let last = matches!(part, Part::Done(_) | Part::Failed(_));
                let mut calls = answers.lock().expect("calls");
                let to = if last {
                    calls.remove(&id)
                } else {
                    calls.get(&id).cloned()
                };
                if let Some(to) = to {
                    let _ = to.send(part);
                }
            }
            over.store(true, Ordering::Relaxed);
            answers.lock().expect("calls").clear(); // whoever waits learns that the engine stopped
        });
        Ok(Self {
            out,
            calls,
            next: Arc::new(AtomicU32::new(1)),
            gone,
            cwd: manner.cwd,
            engine: Arc::new(engine),
        })
    }

    /// The engine of a home, started when there is none.
    pub async fn connect(home: &Path, entry: &str) -> Result<Self, Failure> {
        Self::connect_with(home, entry, env::vars().collect()).await
    }

    pub async fn connect_with(home: &Path, entry: &str, env: BTreeMap<String, String>) -> Result<Self, Failure> {
        let deadline = Instant::now() + START_LIMIT;
        let mut started: Option<Instant> = None;
        loop {
            if let Some(place) = place::read(home)
                && let Ok(stream) = place::connect(&place.address).await
            {
                if place.version != VERSION && newer(VERSION, &place.version) {
                    match replace(stream).await {
                        true => {
                            sleep(Duration::from_millis(50)).await;
                            continue;
                        }
                        false => return Err(failure("busy", BUSY)),
                    }
                }
                let client = match Self::over(stream, entry, env.clone()).await {
                    // it was ending: nothing was asked of it yet, so another one can be started
                    Err(e) if e.code == "gone" && Instant::now() < deadline => {
                        sleep(Duration::from_millis(15)).await;
                        continue;
                    }
                    done => done?,
                };
                if newer(&client.engine.version, VERSION) {
                    return Err(failure("outdated", OUTDATED));
                }
                return Ok(client);
            }
            if Instant::now() > deadline {
                let log = home.join("local").join("core.log");
                let message = format!("the engine of Forge did not start; {} may say why", log.display());
                return Err(failure("not-started", message));
            }
            // one that was leaving when this one looked keeps the lock for a moment: ask again
            if started.is_none_or(|at| at.elapsed() > Duration::from_secs(2)) {
                start(home, &env).map_err(|e| failure("not-started", e))?;
                started = Some(Instant::now());
            }
            sleep(Duration::from_millis(15)).await;
        }
    }

    pub async fn open(&self, action: &str, input: Value, agent: Option<String>) -> Call {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (to, parts) = mpsc::unbounded_channel();
        self.calls.lock().expect("calls").insert(id, to);
        let cwd = self.cwd.now();
        let call = Message::Call {
            id,
            action: action.into(),
            input,
            cwd,
            agent,
        };
        if self.out.send(Frame::Message(call)).await.is_err() {
            self.calls.lock().expect("calls").remove(&id);
        }
        Call {
            id,
            parts,
            client: self.clone(),
            over: false,
        }
    }

    /// The engine stopped, or was replaced.
    pub fn is_gone(&self) -> bool {
        self.gone.load(Ordering::Relaxed)
    }

    /// For what only has an answer.
    pub async fn call(&self, action: &str, input: Value) -> Result<Value, Failure> {
        let mut call = self.open(action, input, None).await;
        loop {
            match call.next().await {
                Part::Done(value) => return Ok(value),
                Part::Failed(e) => return Err(e),
                Part::Event(_) | Part::Bytes(_) => {}
            }
        }
    }
}

const BUSY: &str =
    "Forge was updated, and the previous version is still working on a construction: try again when this step ends";
const OUTDATED: &str = "Forge was updated while this was open: close it and open it again";

/// `0.10.0` comes after `0.9.1`.
pub fn newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| {
        v.split(['.', '-', '+'])
            .take(3)
            .map(|n| n.parse().unwrap_or(0))
            .collect::<Vec<u32>>()
    };
    parts(a) > parts(b)
}

/// Asks the engine of an older version to leave. False: it is in the middle of something.
async fn replace<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S) -> bool {
    let ask = async {
        wire::write(&mut stream, &Frame::Message(Message::Leave)).await.ok()?;
        match wire::read(&mut stream).await.ok()? {
            Frame::Message(Message::Leaving { left }) => Some(left),
            _ => None,
        }
    };
    timeout(LEAVE_LIMIT, ask).await.ok().flatten().unwrap_or(true) // it left before it answered
}

/// Asks the engine of a home to leave, whatever its version. False: it is in the middle of something. True when there is
/// none.
pub async fn leave(home: &Path) -> bool {
    let Some(place) = place::read(home) else { return true };
    match place::connect(&place.address).await {
        Ok(stream) => replace(stream).await,
        Err(_) => true,
    }
}

/// `forge-core`, beside the entry's own program; `FORGE_CORE` says another place.
pub fn engine_program() -> PathBuf {
    env::var_os("FORGE_CORE").filter(|p| !p.is_empty()).map_or_else(
        || {
            let name = format!("forge-core{}", env::consts::EXE_SUFFIX);
            env::current_exe()
                .and_then(|p| p.canonicalize())
                .map_or_else(|_| PathBuf::from(&name), |p| p.with_file_name(&name))
        },
        PathBuf::from,
    )
}

/// On its own: it goes on when the entry that started it ends. With the environment of who asks, which over ssh is not the
/// one of this program.
#[cfg(unix)]
fn start(home: &Path, env: &BTreeMap<String, String>) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    let program = engine_program();
    let said = place::log_file(home).map_err(|e| format!("{}: {e}", home.display()))?;
    let mut command = Command::new(&program);
    command.arg("serve").arg("--home").arg(home).envs(env);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(said);
    command.current_dir(home); // never the folder of the entry, which could then not be removed
    // SAFETY: setsid is safe to call between fork and exec
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|e| format!("{}: {e}", program.display()))?;
    // whoever loses a race to start ends at once: it must not stay as a zombie of this entry
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(windows)]
fn start(home: &Path, _: &BTreeMap<String, String>) -> Result<(), String> {
    std::fs::create_dir_all(place::local(home)).map_err(|e| format!("{}: {e}", home.display()))?;
    let args = ["serve".as_ref(), "--home".as_ref(), home.as_os_str(), "--log".as_ref()];
    // never the folder of the entry, which could then not be removed
    detached(&engine_program(), &args, home)
}

/// Whoever reads what this program writes, or what called it writes, waits until every copy of that output is closed: a
/// program that goes on after this one gets none, or that would only be when it ends. The standard library always passes
/// them on, so it is started by hand, and the engine, with `--log`, opens its own log.
#[cfg(windows)]
pub(crate) fn detached(program: &Path, args: &[&std::ffi::OsStr], folder: &Path) -> Result<(), String> {
    use std::{
        ffi::{OsStr, OsString},
        iter::once,
        mem::zeroed,
        os::windows::ffi::OsStrExt,
        ptr::null,
    };
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CreateProcessW, PROCESS_INFORMATION,
            STARTUPINFOW,
        },
    };
    let wide = |s: &OsStr| -> Vec<u16> { s.encode_wide().chain(once(0)).collect() };
    let mut line = OsString::new();
    for (n, part) in once(program.as_os_str()).chain(args.iter().copied()).enumerate() {
        line.push(if n == 0 { "\"" } else { " \"" });
        line.push(part);
        // a path has no quotes, but a slash at its end would take the one that closes it
        line.push(if part.as_encoded_bytes().ends_with(b"\\") {
            "\\\""
        } else {
            "\""
        });
    }
    // one with only a name is looked for in the PATH
    let name = program.parent().is_some_and(|p| !p.as_os_str().is_empty());
    let name = name.then(|| wide(program.as_os_str()));
    let folder = wide(folder.as_os_str());
    let run = |flags: u32| {
        let mut line = wide(&line);
        // SAFETY: every text ends in zero and outlives the call; the handles that come back are closed once
        unsafe {
            let start = STARTUPINFOW {
                cb: size_of::<STARTUPINFOW>() as u32,
                ..zeroed()
            };
            let mut made: PROCESS_INFORMATION = zeroed();
            let ok = CreateProcessW(
                name.as_ref().map_or(null(), |n| n.as_ptr()),
                line.as_mut_ptr(),
                null(),
                null(),
                0,
                flags,
                null(),
                folder.as_ptr(),
                &start,
                &mut made,
            );
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            CloseHandle(made.hThread);
            CloseHandle(made.hProcess);
        }
        Ok(())
    };
    let flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    run(flags | CREATE_BREAKAWAY_FROM_JOB)
        .or_else(|_| run(flags)) // the entry's group of processes does not let go of any
        .map_err(|e| format!("{}: {e}", program.display()))
}

#[cfg(test)]
mod tests {
    use super::in_wsl;

    #[test]
    fn a_folder_of_windows_is_found_in_wsl() {
        let of = |p: &str| in_wsl(p, "Ubuntu");
        assert_eq!(of(r"C:\Users\ana\código"), Some("/mnt/c/Users/ana/código".into()));
        assert_eq!(of(r"\\wsl.localhost\Ubuntu\home\ana"), Some("/home/ana".into()));
        assert_eq!(of(r"\\wsl$\ubuntu"), Some("/".into()));
        assert_eq!(of(r"\\wsl.localhost\Debian\home"), None);
        assert_eq!(of(r"\\server\share\x"), None);
        assert_eq!(of("/home/ana"), None);
    }
}
