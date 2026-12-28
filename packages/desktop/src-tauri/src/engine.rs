//! The engine: `forge ui --app`, the binary that comes with the app, run by this system itself: the process that serves the page and does the work. The app holds its stdin open; when
//! the app ends, in any way, the pipe closes and the engine ends by itself (packages/core/src/ui-server/app.ts).

use crate::settings::Settings;
use serde::Deserialize;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const START_LIMIT: Duration = Duration::from_secs(60); // the first run may be checked by an antivirus
const END_LIMIT: Duration = Duration::from_secs(12); // longer than the engine waits for a sync
const TAIL: usize = 4_000;

/// On macOS and Linux an app opened from the desktop does not get the PATH of the user's terminal, where the agents, git
/// and gh are: the engine is started through their shell. Its files read nothing from the pipe, which is the engine's.
#[cfg(unix)]
const LAUNCH: &str = include_str!("launch.sh");

#[derive(Deserialize)]
pub struct Identity {
    app: String,
    #[serde(default)]
    pub held: bool,
    #[serde(default)]
    pub busy: bool,
}
#[derive(Deserialize)]
struct Envelope {
    data: Identity,
}

/// Who answers on the port; None when nobody does, or something that is not Forge.
pub fn ask(port: u16) -> Option<Identity> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    // HTTP/1.0: the answer comes whole, never in chunks
    write!(
        stream,
        "GET /api/forge HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n"
    )
    .ok()?;
    let mut answer = String::new();
    stream.take(64 * 1024).read_to_string(&mut answer).ok()?;
    let body = answer.split_once("\r\n\r\n")?.1;
    let identity = serde_json::from_str::<Envelope>(body).ok()?.data;
    (identity.app == "forge-ui").then_some(identity)
}

pub struct Engine {
    child: Child,
    said: Arc<Mutex<Vec<u8>>>,
}

impl Engine {
    pub fn start(settings: &Settings) -> Result<Self, String> {
        let mut command = command(settings)?;
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("{}: {e}", command.get_program().to_string_lossy()))?;
        let said = Arc::new(Mutex::new(Vec::new()));
        if let Some(mut stderr) = child.stderr.take() {
            let said = said.clone();
            std::thread::spawn(move || {
                let mut piece = [0; 1024];
                while let Ok(n @ 1..) = stderr.read(&mut piece) {
                    let mut said = said.lock().unwrap();
                    said.extend_from_slice(&piece[..n]);
                    let extra = said.len().saturating_sub(TAIL);
                    said.drain(..extra);
                }
            });
        }
        Ok(Self { child, said })
    }

    /// Waits until it answers; Err with what it said when it ends first or takes too long.
    pub fn ready(&mut self, port: u16) -> Result<(), String> {
        let since = Instant::now();
        while since.elapsed() < START_LIMIT {
            if self.ended() {
                std::thread::sleep(Duration::from_millis(200)); // its last words
                return Err(self.last_words());
            }
            if ask(port).is_some_and(|i| i.held) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Err(self.last_words())
    }

    pub fn ended(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    pub fn last_words(&self) -> String {
        let said = self.said.lock().unwrap();
        String::from_utf8_lossy(&said).trim().to_string()
    }

    /// Lets go of the engine and waits for it to end what it was doing.
    pub fn stop(mut self) {
        drop(self.child.stdin.take());
        let since = Instant::now();
        while since.elapsed() < END_LIMIT {
            if self.ended() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
    }
}

fn command(settings: &Settings) -> Result<Command, String> {
    let engine = settings.engine()?;
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000; // what the engine starts has no window of its own either
        let mut c = Command::new(engine);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(unix)]
    let mut command = {
        let mut c = Command::new("sh");
        c.args(["-c", LAUNCH.trim(), "sh"]).arg(engine);
        c
    };
    command.args([
        "ui",
        "--port",
        &settings.port.to_string(),
        "--no-open",
        "--app",
    ]);
    if !settings.home.is_empty() {
        command.env("FORGE_HOME", &settings.home);
    }
    Ok(command)
}
