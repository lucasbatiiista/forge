//! One answer from the user's own agent, with their subscription, in place of an API key or a local model. The same
//! programs as the conversations inside the app, but nothing is kept: its own instructions, only the tools of the MCP
//! server it is given, and no session to go back to. No project folder either, except for a job on one, which only reads
//! it.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};

use serde::Serialize;

use crate::{
    error::*,
    flow::{
        turn::{self, Driver, Mode, NOT_SIGNED_IN, NewItem, TurnEvent, TurnInput, held},
        turn_acp, turn_claude, turn_codex,
    },
    mcp, re,
    text::cut,
    work,
};

#[derive(Debug, Clone, Serialize)]
pub struct Answering {
    pub id: &'static str,
    pub name: &'static str,
    pub installed: bool,
}
/// The ones that can answer without a terminal.
pub fn answering() -> Vec<Answering> {
    let inside = mcp::AGENTS.iter().filter(|a| a.inside);
    inside
        .map(|a| Answering {
            id: a.id,
            name: a.name,
            installed: a.is_here(),
        })
        .collect()
}
/// Those installed here.
pub fn usable() -> Vec<&'static str> {
    answering().iter().filter(|a| a.installed).map(|a| a.id).collect()
}

/// How each agent's program is started.
pub fn start_of(agent: &str) -> turn::Start {
    match agent {
        "antigravity" => turn_acp::start,
        "codex" => turn_codex::start,
        _ => turn_claude::start,
    }
}

/// `forge-core mcp <args>`, and what it offers.
pub struct Server {
    pub args: Vec<String>,
    pub tools: Vec<String>,
}
/// A job on a project's files: where it runs, and who follows it.
pub struct Job {
    pub project: String,
    pub cwd: PathBuf,
    pub folders: Vec<PathBuf>,
    pub started: Box<dyn Fn(Arc<dyn Driver>)>,
    pub act: Box<dyn Fn(NewItem) + Send + Sync>,
    pub tokens: Box<dyn Fn(u64) + Send + Sync>,
}
pub struct Ask<'a> {
    pub system: &'a str,
    pub user: &'a str,
    pub server: Server,
    pub timeout: Duration,
}

pub struct Answered {
    pub text: String,
    /// The tools it called, in order.
    pub used: Vec<String>,
}

pub fn answer(home: &Path, agent: &str, ask: Ask, job: Option<Job>) -> Result<Answered> {
    let known = mcp::find(agent).filter(|a| a.inside);
    let name = known.map_or(agent, |a| a.name);
    let fail = |code, message: String| Err(Error::new(code, message));
    if !known.is_some_and(mcp::Agent::is_here) {
        return fail(Code::NotInstalled, format!("{name} is not installed on this machine"));
    }
    // a folder of its own: what a project's folder tells an agent is not for this
    let own = home.join("local").join("agent");
    let (mut project, mut cwd, mut folders) = (String::new(), own.clone(), Vec::new());
    let (reads, mut act, mut tokens, mut started) = (job.is_some(), None, None, None);
    match job {
        Some(j) => {
            (project, cwd, folders) = (j.project, j.cwd, j.folders);
            (act, tokens, started) = (Some(j.act), Some(j.tokens), Some(j.started));
        }
        None => fs::create_dir_all(own)?,
    }
    let offered = ask.server.tools.clone();
    let input = TurnInput {
        home: home.into(),
        project,
        cwd,
        folders,
        message: ask.user.into(),
        tools: ask.server.tools,
        mode: Mode::Once {
            system: ask.system.into(),
            server: ask.server.args,
            reads,
        },
        ..TurnInput::default()
    };
    let said: Arc<Mutex<Answered>> = Arc::new(Mutex::new(Answered {
        text: String::new(),
        used: Vec::new(),
    }));
    let hears = said.clone();
    let events = move |event| match event {
        TurnEvent::Tokens(n) => {
            if let Some(tokens) = &tokens {
                tokens(n);
            }
        }
        TurnEvent::Item(item) if item.kind == "text" => held(&hears).text = item.text,
        TurnEvent::Item(item) if item.kind == "tool" => {
            let mine = item.tool.clone().filter(|t| offered.contains(t));
            held(&hears).used.extend(mine);
            if let Some(act) = &act {
                act(item);
            }
        }
        _ => {}
    };
    let turn = start_of(agent)(&input, Arc::new(events))?;
    let driver = turn.driver.clone();
    let _work = work::begin(move || driver.kill());
    if let Some(started) = started {
        started(turn.driver.clone());
    }
    let mut late = false;
    let end = turn.end.recv_timeout(ask.timeout).or_else(|e| {
        late = e == mpsc::RecvTimeoutError::Timeout;
        turn.driver.kill();
        turn.end.recv()
    });
    let failure = end.unwrap_or_default().failure;
    if late {
        return fail(Code::Unreachable, format!("{name} took too long"));
    }
    if let Some(why) = failure {
        if why == NOT_SIGNED_IN || re!(r"(?i)/login|not logged in").is_match(&why) {
            return fail(Code::NotSignedIn, format!("{name} is not signed in on this machine"));
        }
        let why = cut(&why, 300);
        let why = if why.is_empty() {
            format!("{name} stopped")
        } else {
            why.into()
        };
        return fail(Code::Unreachable, why);
    }
    let mut said = held(&said);
    if said.text.is_empty() {
        return fail(Code::BadAnswer, format!("{name} gave no answer"));
    }
    Ok(Answered {
        text: std::mem::take(&mut said.text),
        used: std::mem::take(&mut said.used),
    })
}
