//! The way to the engine for a command that answers once.

use std::{
    fs::File,
    io::{self, IsTerminal, Read, Write},
    path::PathBuf,
};

use forge_protocol::{
    client::{Client, Part},
    home, place,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::{
    catalogue::Catalogue,
    failure::{Fail, Result},
    lang::{t, tv},
    out,
};

const PIECE: usize = 256 * 1024;

pub fn home() -> Result<PathBuf> {
    home::home().map_err(|why| Fail::environment("home", why))
}

pub async fn connect() -> Result<Client> {
    let client = Client::connect(&home()?, "terminal").await;
    client.map_err(|e| {
        let missing = e.code == "not-started" && !forge_protocol::client::engine_program().is_file();
        let fail = Fail::from(e);
        if missing { fail.hint(t("hint.no-engine")) } else { fail }
    })
}

pub async fn catalogue(client: &Client) -> Result<Catalogue> {
    let all = client.call("commands", json!({})).await?;
    Catalogue::read(&all).map_err(|why| Fail::environment("outdated", why).hint(t("hint.versions")))
}

/// The engine that runs now, if one does. It is not started for this.
pub async fn running() -> Option<Client> {
    let home = home::home().ok()?;
    let stream = place::connect(&place::read(&home)?.address).await.ok()?;
    Client::over(stream, "terminal", std::env::vars().collect()).await.ok()
}

/// Where the bytes an action gives go.
pub enum Bytes {
    No,
    /// To a file, or to the standard output.
    To(Option<PathBuf>),
}

/// Runs an action to its end. `heard` gets what it tells meanwhile; `sends`: the standard input goes to it.
pub async fn run(
    client: &Client,
    action: &str,
    input: Value,
    sends: bool,
    bytes: Bytes,
    mut heard: impl FnMut(&Value),
) -> Result<Value> {
    let mut call = client.open(action, input, None).await;
    let mut pieces = sends.then(standard_input);
    let mut file = Taking::new(bytes);
    loop {
        let sending = pieces.is_some();
        let piece = async {
            match &mut pieces {
                Some(p) => p.recv().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            piece = piece, if sending => match piece {
                Some(Ok(piece)) => call.send(piece).await,
                Some(Err(e)) => return Err(Fail::environment("stdin", tv("err.stdin", &[("why", &e)]))),
                None => {
                    pieces = None;
                    call.send(Vec::new()).await; // an empty piece: there is no more
                }
            },
            part = call.next() => match part {
                Part::Event(v) => heard(&v),
                Part::Bytes(data) => file.take(&data)?,
                Part::Done(v) => return file.end().map(|kept| kept.unwrap_or(v)),
                Part::Failed(e) => return Err(e.into()),
            },
        }
    }
}

fn standard_input() -> mpsc::Receiver<io::Result<Vec<u8>>> {
    let (to, from) = mpsc::channel(4);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut piece = vec![0; PIECE];
            let read = input.read(&mut piece);
            let last = !matches!(read, Ok(n) if n > 0);
            let piece = match read {
                Ok(0) => return,
                Ok(n) => {
                    piece.truncate(n);
                    Ok(piece)
                }
                Err(e) => Err(e),
            };
            if to.blocking_send(piece).is_err() || last {
                return;
            }
        }
    });
    from
}

/// A file that arrives in pieces: it takes its name only when it is whole.
struct Taking {
    bytes: Bytes,
    part: Option<(File, PathBuf)>,
    size: usize,
}

impl Taking {
    fn new(bytes: Bytes) -> Self {
        Self {
            bytes,
            part: None,
            size: 0,
        }
    }

    fn take(&mut self, data: &[u8]) -> Result<()> {
        match &self.bytes {
            Bytes::No => {}
            Bytes::To(None) => {
                if self.size == 0 && io::stdout().is_terminal() && std::str::from_utf8(data).is_err() {
                    return Err(Fail::usage(t("err.binary"), Some(t("hint.out").into())));
                }
                out::bytes(data);
            }
            Bytes::To(Some(path)) => {
                let why = |e: io::Error| cannot_write(path, &e);
                if self.part.is_none() {
                    self.part = Some(Self::beside(path).map_err(why)?);
                }
                if let Some((file, _)) = &mut self.part {
                    file.write_all(data).map_err(why)?;
                }
            }
        }
        self.size += data.len();
        Ok(())
    }

    fn beside(path: &std::path::Path) -> io::Result<(File, PathBuf)> {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let part = path.with_file_name(format!(".{name}.{}.part", std::process::id()));
        Ok((File::create(&part)?, part))
    }

    /// What was kept, for a file.
    fn end(mut self) -> Result<Option<Value>> {
        let Bytes::To(Some(path)) = &self.bytes else {
            return Ok(None);
        };
        let why = |e: io::Error| cannot_write(path, &e);
        let (file, part) = match self.part.take() {
            Some(p) => p,
            None => Self::beside(path).map_err(why)?, // an empty one
        };
        drop(file);
        std::fs::rename(&part, path).map_err(|e| {
            let _ = std::fs::remove_file(&part);
            why(e)
        })?;
        Ok(Some(json!({ "path": path, "size": self.size })))
    }
}

impl Drop for Taking {
    fn drop(&mut self) {
        if let Some((_, part)) = self.part.take() {
            let _ = std::fs::remove_file(part);
        }
    }
}

fn cannot_write(path: &std::path::Path, why: &io::Error) -> Fail {
    let mut fail = Fail::environment("file", tv("err.write", &[("file", &path.display()), ("why", why)]));
    fail.exit = crate::failure::Exit::Refused;
    fail
}
