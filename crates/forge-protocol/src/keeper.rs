//! For an entry that stays open: it finds the engine again when it was updated or stopped, and starts it when there is
//! none.

use std::{
    collections::BTreeMap,
    io,
    path::PathBuf,
    pin::Pin,
    process::Stdio,
    task::{Context, Poll},
};

use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
};

use crate::{
    client::{Client, failure},
    home,
    wire::Failure,
};

/// How the engine is reached.
#[derive(Debug, Clone)]
pub enum Way {
    /// The one of the user's data, wherever it is each time: it may have been moved.
    Usual,
    /// The one of this folder, on this system.
    Home(PathBuf),
    /// Through a program that passes the channel on (`forge-core relay`, inside WSL while Forge is developed).
    Program(Vec<String>),
}

pub struct Keeper {
    way: Way,
    entry: String,
    /// What the engine's programs get as environment; None: this entry's own.
    env: Option<BTreeMap<String, String>>,
    client: Mutex<Option<Client>>,
}

impl Keeper {
    pub fn new(way: Way, entry: &str, env: Option<BTreeMap<String, String>>) -> Self {
        Self {
            way,
            entry: entry.into(),
            env,
            client: Mutex::new(None),
        }
    }

    /// The engine, running. Whoever comes while it starts waits for the same one.
    pub async fn client(&self) -> Result<Client, Failure> {
        let mut client = self.client.lock().await;
        if let Some(c) = client.as_ref().filter(|c| !c.is_gone()) {
            return Ok(c.clone());
        }
        let env = self.env.clone().unwrap_or_else(|| std::env::vars().collect());
        let new = match &self.way {
            Way::Usual => {
                let home = home::home().map_err(|why| failure("home", why))?;
                Client::connect_with(&home, &self.entry, env).await?
            }
            Way::Home(home) => Client::connect_with(home, &self.entry, env).await?,
            Way::Program(command) => Client::over(relayed(command)?, &self.entry, env).await?,
        };
        *client = Some(new.clone());
        Ok(new)
    }
}

/// A program's output and input as one stream. It ends with this.
struct Relayed {
    from: ChildStdout,
    to: ChildStdin,
    _child: Child,
}

fn relayed(command: &[String]) -> Result<Relayed, Failure> {
    let Some((program, args)) = command.split_first() else {
        return Err(failure("not-started", "no program to reach the engine with"));
    };
    let mut c = Command::new(program);
    c.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    let why = |e: io::Error| failure("not-started", format!("{program}: {e}"));
    let mut child = c.spawn().map_err(why)?;
    let (Some(to), Some(from)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(failure("not-started", program.as_str()));
    };
    Ok(Relayed {
        from,
        to,
        _child: child,
    })
}

impl AsyncRead for Relayed {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, to: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.from).poll_read(cx, to)
    }
}
impl AsyncWrite for Relayed {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.to).poll_write(cx, data)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.to).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.to).poll_shutdown(cx)
    }
}

/// An app opened from the desktop does not get the PATH of the user's terminal, where the agents, git and gh are: their
/// shell is asked. None on Windows, or when it does not answer.
#[cfg(unix)]
pub async fn shell_environment() -> Option<BTreeMap<String, String>> {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| s.ends_with("/zsh") || s.ends_with("/bash"))?;
    let mark = format!("forge-{}", std::process::id()); // what the user's own files print comes before it
    let ask = Command::new(shell)
        .args(["-lic", &format!("printf '%s\\0' {mark}; env -0")])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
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
