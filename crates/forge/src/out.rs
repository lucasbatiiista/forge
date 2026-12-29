//! What a command prints. `forge … | head` closes the other side before the end: that is no error.

use std::{
    env,
    io::{self, ErrorKind, IsTerminal, Write},
    process,
};

use serde_json::{Value, json};

use crate::failure::Fail;

/// The one shape of every `--json` answer.
const SCHEMA: u32 = 1;

pub fn bytes(data: &[u8]) {
    let mut to = io::stdout().lock();
    if let Err(e) = to.write_all(data).and_then(|()| to.flush()) {
        let quiet = e.kind() == ErrorKind::BrokenPipe;
        if !quiet {
            eprintln!("forge: {e}");
        }
        process::exit(i32::from(!quiet));
    }
}

pub fn line(text: &str) {
    bytes(format!("{text}\n").as_bytes());
}

/// For a person, beside the answer.
pub fn aside(text: &str) {
    let _ = writeln!(io::stderr(), "{text}");
}

pub fn envelope(data: &Value) -> String {
    json!({ "schema": SCHEMA, "ok": true, "data": data }).to_string()
}

pub fn failed(fail: &Fail, as_json: bool) {
    if as_json {
        let mut error = json!({ "code": fail.code, "message": fail.message });
        if let Some(hint) = &fail.hint {
            error["hint"] = json!(hint);
        }
        line(&json!({ "schema": SCHEMA, "ok": false, "error": error }).to_string());
        return;
    }
    aside(&format!("forge: {}", crate::text::clean(&fail.message)));
    if let Some(hint) = &fail.hint {
        aside(&crate::text::clean(hint));
    }
}

/// How the answers of a terminal look: colors only on a real one, and never when the user refuses them.
#[derive(Debug, Clone, Copy)]
pub struct Look {
    pub color: bool,
    /// Its width; none when it goes to a file or a program.
    pub width: Option<usize>,
}

impl Look {
    pub fn of_output() -> Self {
        let terminal = io::stdout().is_terminal();
        let refused =
            env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty()) || env::var_os("TERM").is_some_and(|t| t == "dumb");
        let size = || crossterm::terminal::size().ok().filter(|(w, _)| *w > 0);
        Self {
            color: terminal && !refused,
            width: terminal.then(|| size().map_or(80, |(w, _)| usize::from(w))),
        }
    }
    fn paint(self, code: &str, s: &str) -> String {
        if self.color && !s.is_empty() {
            format!("\x1b[{code}m{s}\x1b[0m")
        } else {
            s.into()
        }
    }
    pub fn bold(self, s: &str) -> String {
        self.paint("1", s)
    }
    pub fn dim(self, s: &str) -> String {
        self.paint("2", s)
    }
    pub fn amber(self, s: &str) -> String {
        self.paint("33", s)
    }
}
