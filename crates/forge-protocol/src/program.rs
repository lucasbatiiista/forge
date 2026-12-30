//! An engine that is reached through a program that passes the channel on: `ssh` to another computer, `wsl.exe` to WSL.
//! That program does the login and the encryption; what it says when it fails is told apart here, so that the user reads
//! what to do.

use std::{
    collections::BTreeMap,
    io,
    pin::Pin,
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    task::{Context, Poll},
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf},
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command},
    task::JoinHandle,
    time::timeout,
};

use crate::{
    client::{Client, Cwd, Manner, failure},
    wire::Failure,
};

/// What `forge-core relay --afar` says before the channel: the files a shell reads when it starts may print anything.
pub const MARK: &[u8] = b"\nforge-relay-1\n";
/// How much may come before it.
const NOISE: usize = 64 * 1024;
/// The login, the user's shell and an engine that starts.
const LIMIT: Duration = Duration::from_secs(45);
const TAIL: usize = 4000;

/// How the engine is reached.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Program {
    pub command: Vec<String>,
    /// Whether it is `relay --afar`, with the mark and the signs of life; Forge Dev's own is not.
    pub afar: bool,
    pub cwd: Cwd,
    pub away: bool,
    /// Started apart once the engine answers: WSL stops a distro that no program of Windows uses, and this one stays while
    /// the engine does (`forge-core hold`).
    pub hold: Vec<String>,
}

impl Program {
    /// One that only passes the channel on, as Forge Dev's.
    pub fn plain(command: Vec<String>) -> Self {
        Self {
            command,
            afar: false,
            cwd: Cwd::Own,
            away: false,
            hold: Vec::new(),
        }
    }

    pub async fn connect(&self, entry: &str, env: BTreeMap<String, String>) -> Result<Client, Failure> {
        let (mut child, mut stream) = start(&self.command)?;
        let (said, heard) = tail(child.stderr.take());
        let manner = Manner {
            cwd: self.cwd.clone(),
            away: self.away,
            beats: self.afar,
        };
        let opened = async {
            if self.afar {
                after_mark(&mut stream.from).await?;
            }
            Client::over_as(stream, entry, env, manner).await
        };
        let failed = match timeout(LIMIT, opened).await {
            Ok(Ok(client)) => {
                tokio::spawn(async move { child.wait().await }); // it ends when its input does
                self.keep_open();
                return Ok(client);
            }
            Ok(Err(e)) if e.code == "gone" => e,
            Ok(Err(e)) => return Err(e), // the engine said it
            Err(_) => failure("unreachable", "it did not answer in time"),
        };
        let ended = timeout(Duration::from_secs(2), child.wait()).await;
        let status = ended.ok().and_then(Result::ok).and_then(|s| s.code());
        // it can end before what it said is read; something it left running may hold its output open
        let _ = timeout(Duration::from_secs(1), heard).await;
        let said = said.lock().unwrap_or_else(PoisonError::into_inner).clone();
        Err(why(status, &said).unwrap_or(failed))
    }

    /// The channel of another entry, as it comes: this side does not read it.
    pub async fn pass_on(&self, mut from: impl AsyncRead + Unpin, mut to: impl AsyncWrite + Unpin) -> io::Result<()> {
        let mut c = command(&self.command).map_err(|e| io::Error::other(e.message))?;
        let mut child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let (Some(mut asks), Some(mut answers)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(io::Error::other("no way to it"));
        };
        let mut piece = vec![0; 64 * 1024];
        let first = answers.read(&mut piece).await?;
        to.write_all(&piece[..first]).await?;
        to.flush().await?;
        let mut held = false;
        let back = async {
            loop {
                let n = answers.read(&mut piece).await?;
                if n == 0 {
                    return Ok(());
                }
                to.write_all(&piece[..n]).await?;
                to.flush().await?;
                if !held {
                    held = true; // the engine answered: it is there
                    self.keep_open();
                }
            }
        };
        tokio::select! {
            r = tokio::io::copy(&mut from, &mut asks) => r.map(drop),
            r = back => r,
        }
    }

    #[cfg(windows)]
    fn keep_open(&self) {
        if let Some((program, args)) = self.hold.split_first() {
            let args: Vec<&std::ffi::OsStr> = args.iter().map(AsRef::as_ref).collect();
            // without it the work still goes on for as long as the window is open
            let _ = crate::client::detached(program.as_ref(), &args, &std::env::temp_dir());
        }
    }
    #[cfg(not(windows))]
    fn keep_open(&self) {}
}

/// The last of what it says, and what ends when all of it was read. Read to the end, or a program that says much would
/// stop.
fn tail(from: Option<ChildStderr>) -> (Arc<Mutex<String>>, JoinHandle<()>) {
    let said: Arc<Mutex<String>> = Arc::default();
    let heard = {
        let said = said.clone();
        tokio::spawn(async move {
            let Some(mut from) = from else { return };
            let mut piece = vec![0; 1024];
            while let Ok(n @ 1..) = from.read(&mut piece).await {
                // `wsl.exe` writes its own errors in UTF-16
                let text = String::from_utf8_lossy(&piece[..n]).replace('\0', "");
                let mut said = said.lock().unwrap_or_else(PoisonError::into_inner);
                said.push_str(&text);
                if said.len() > TAIL {
                    let cut = said.ceil_char_boundary(said.len() - TAIL);
                    said.drain(..cut);
                }
            }
        })
    };
    (said, heard)
}

async fn after_mark(from: &mut ChildStdout) -> Result<(), Failure> {
    let mut last = std::collections::VecDeque::with_capacity(MARK.len());
    for _ in 0..NOISE {
        // one at a time: what comes after it is of the channel
        let b = from.read_u8().await.map_err(|e| failure("gone", e.to_string()))?;
        if last.len() == MARK.len() {
            last.pop_front();
        }
        last.push_back(b);
        if last.iter().eq(MARK) {
            return Ok(());
        }
    }
    Err(failure("gone", "it answered with something that is not Forge"))
}

/// What went wrong, from how the program ended and what it said. The codes are what the app and the terminal explain.
pub(crate) fn why(status: Option<i32>, said: &str) -> Option<Failure> {
    let low = said.to_lowercase();
    let has = |all: &[&str]| all.iter().any(|t| low.contains(t));
    let line = said.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or_default();
    let line = line.strip_prefix("forge-core: ").unwrap_or(line);
    let code = if has(&["remote host identification has changed"]) {
        "host-changed"
    } else if has(&["host key verification failed"]) {
        "host-key"
    } else if status == Some(255) && has(&["permission denied", "too many authentication failures"]) {
        "needs-login"
    } else if has(&[
        "unknown host",
        "could not resolve",
        "connection refused",
        "timed out",
        "no route to host",
        "network is unreachable",
        "connection closed",
        "connection reset",
        "kex_exchange_identification",
    ]) || status == Some(255)
    {
        "unreachable"
    } else if has(&["wsl_e_distro_not_found", "there is no distribution"]) {
        "no-distro"
    } else if status == Some(127)
        || has(&[
            "forge-core: not found",
            "no such file",
            "not recognized",
            "commandnotfound",
            "cannot find the path",
            "execvpe",
        ])
    {
        "not-installed"
    } else if line.is_empty() {
        return None;
    } else {
        "not-started"
    };
    Some(failure(code, if line.is_empty() { "it did not answer" } else { line }))
}

/// A program's output and input as one stream.
struct Stream {
    from: ChildStdout,
    /// None: closed, which is how the program learns that there is no more.
    to: Option<ChildStdin>,
}

impl Stream {
    fn input(&mut self) -> io::Result<Pin<&mut ChildStdin>> {
        let closed = || io::Error::from(io::ErrorKind::BrokenPipe);
        self.to.as_mut().map(Pin::new).ok_or_else(closed)
    }
}

pub(crate) fn command(line: &[String]) -> Result<Command, Failure> {
    let Some((program, args)) = line.split_first() else {
        return Err(failure("not-started", "no program to reach the engine with"));
    };
    let mut c = Command::new(program);
    c.args(args).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    Ok(c)
}

fn start(line: &[String]) -> Result<(Child, Stream), Failure> {
    let mut c = command(line)?;
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c
        .spawn()
        .map_err(|e| failure("not-started", format!("{}: {e}", line[0])))?;
    let (Some(to), Some(from)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(failure("not-started", line[0].as_str()));
    };
    Ok((child, Stream { from, to: Some(to) }))
}

impl AsyncRead for Stream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, to: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.from).poll_read(cx, to)
    }
}
impl AsyncWrite for Stream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        match self.input() {
            Ok(to) => to.poll_write(cx, data),
            Err(e) => Poll::Ready(Err(e)),
        }
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.input() {
            Ok(to) => to.poll_flush(cx),
            Err(_) => Poll::Ready(Ok(())),
        }
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.to = None;
        Poll::Ready(Ok(()))
    }
}

#[cfg(test)]
mod tests {
    use super::why;

    #[test]
    fn a_failure_says_what_to_do() {
        let of = |status, said: &str| why(Some(status), said).map(|f| f.code).unwrap_or_default();
        assert_eq!(
            of(255, "ana@box: Permission denied (publickey,password)."),
            "needs-login"
        );
        assert_eq!(
            of(
                255,
                "No ED25519 host key is known.\r\nHost key verification failed.\r\n"
            ),
            "host-key"
        );
        assert_eq!(
            of(255, "ssh: Could not resolve hostname box: Name or service not known"),
            "unreachable"
        );
        assert_eq!(
            of(255, "ssh: connect to host box port 22: Connection refused"),
            "unreachable"
        );
        assert_eq!(
            of(127, "zsh:1: no such file or directory: /home/ana/.local/bin/forge-core"),
            "not-installed"
        );
        assert_eq!(
            of(1, "'AppData' is not recognized as an internal or external command,"),
            "not-installed"
        );
        assert_eq!(
            of(
                1,
                "There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND"
            ),
            "no-distro"
        );
        assert_eq!(
            of(1, "forge-core: the folder with your data is not there"),
            "not-started"
        );
        let changed = "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.";
        assert_eq!(of(255, changed), "host-changed");
        assert!(why(None, "").is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn what_it_says_is_heard_after_it_ended() {
        let of = |script: &str| super::Program {
            afar: true,
            ..super::Program::plain(["sh", "-c", script].map(String::from).to_vec())
        };
        // 126: the code alone does not say what is missing
        let late = of("(sleep 0.3; echo 'forge-core: No such file or directory' >&2) >/dev/null & exit 126");
        let failed = late.connect("test", Default::default()).await.err().map(|f| f.code);
        assert_eq!(failed.as_deref(), Some("not-installed"));
        // what it left running keeps its output open: that is not waited for
        let from = std::time::Instant::now();
        let held = of("sleep 20 >/dev/null & echo 'no such file' >&2; exit 126");
        let failed = held.connect("test", Default::default()).await.err().map(|f| f.code);
        assert_eq!(failed.as_deref(), Some("not-installed"));
        assert!(from.elapsed() < std::time::Duration::from_secs(10));
    }
}
