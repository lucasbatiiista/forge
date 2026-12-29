//! `forge-core mcp`: Forge for an agent, started by it over stdio for its session. JSON-RPC 2.0, one message per line;
//! stdout carries only the protocol. The tools run in the engine, like everything else. A tool's failure is a result
//! with `isError`, which the agent reads; a broken request is an error of the protocol.

use std::{
    io::{self, Write},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering},
    },
};

use forge_engine::{actions::tools, llm::api::MAX_CALLS, mcp as registry, prompts, sides};
use forge_protocol::{
    VERSION,
    client::Part,
    keeper::{Keeper, Way},
    machines::{self, Side},
    wire::Failure,
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    task::JoinSet,
};

/// Newest first; a client that asks for one of these gets it, any other gets the newest.
const PROTOCOLS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/// How each agent calls itself, when it is not how Forge does.
const NAMES: [(&str, &str); 2] = [("antigravity-client", "antigravity"), ("codex-mcp-client", "codex")];

struct Session {
    /// The side of this computer it was registered for; none: what this computer is set to.
    side: Option<Side>,
    /// The computer the conversation is about: the one where the agent runs, until the user asks for another.
    engine: Mutex<Arc<Keeper>>,
    /// Signs what the agent writes. The program says it once, when it connects; no tool takes it as an argument.
    agent: Mutex<String>,
    kind: Kind,
    /// How many calls the one that writes a summary still has.
    left: AtomicUsize,
}

/// What a conversation is given.
enum Kind {
    Whole,
    /// One that Forge runs itself, in the app: only these tools exist in it.
    Page(Vec<String>),
    /// The one that writes a project's summary: what there is to read of that project, and nothing else.
    Summary(String),
}

pub fn run(args: &[&str]) -> Result<(), String> {
    let agents = |ids: &[&str]| {
        let ids: Vec<String> = ids.iter().map(|i| (*i).to_string()).collect();
        Some(ids).filter(|i| !i.is_empty())
    };
    let done = match args {
        ["install", ids @ ..] => Some(registry::install(agents(ids).as_deref())),
        ["uninstall", ids @ ..] => Some(registry::uninstall(agents(ids).as_deref())),
        ["status"] => Some(Ok(registry::status())),
        ["refresh", how @ ..] => {
            if how.contains(&"--afar") {
                crate::go_on::take_shell_environment()?;
            }
            Some(registry::refresh(None, how.contains(&"--missing")))
        }
        ["side"] => {
            println!("{}", sides::KNOWS);
            return Ok(());
        }
        _ => None,
    };
    if let Some(done) = done {
        let done = done.map_err(|e| e.message)?;
        println!("{}", serde_json::to_string_pretty(&done).map_err(|e| e.to_string())?);
        return if done.iter().all(|a| a.ok) {
            Ok(())
        } else {
            Err("an agent was left out".into())
        };
    }
    let side = match args {
        ["--on", side] => Some(Side::read(side).map_err(|e| e.message)?),
        _ => None,
    };
    let kind = match args {
        [] | ["--on", _] => Kind::Whole,
        ["--page", tools] => Kind::Page(tools.split(',').map(str::to_string).collect()),
        ["--summary", project] => Kind::Summary((*project).to_string()),
        _ => return Err("usage: forge-core mcp [install|uninstall|status] [<agent>…]".into()),
    };
    side.as_ref()
        .map_or_else(machines::usual, Side::route)
        .map_err(|e| e.message)?; // said now, not at the first tool
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(serve(kind, side)).map_err(|e| e.to_string())
}

async fn serve(kind: Kind, side: Option<Side>) -> io::Result<()> {
    let session = Arc::new(Session {
        engine: Mutex::new(keeper(machines::HERE, side.as_ref())),
        side,
        agent: Mutex::new("agent".into()),
        kind,
        left: AtomicUsize::new(MAX_CALLS),
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut running = JoinSet::new();
    while let Some(line) = lines.next_line().await? {
        while running.try_join_next().is_some() {}
        if line.trim().is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            say(&refusal(&Value::Null, -32700, "parse error"));
            continue;
        };
        // a call can take minutes, and the program may ask for another, or for a sign of life, meanwhile
        if is_call(&message) {
            let session = session.clone();
            running.spawn(async move { answer(&session, message).await });
        } else {
            answer(&session, message).await;
        }
    }
    while running.join_next().await.is_some() {}
    Ok(())
}

fn keeper(machine: &str, side: Option<&Side>) -> Arc<Keeper> {
    let way = match machine {
        machines::HERE => side.map_or(Way::Usual, |s| Way::Side(s.clone())),
        other => Way::Machine(other.into()),
    };
    Arc::new(Keeper::new(way, "agent", None))
}

/// What is of the computer the agent is at, and no engine answers. None: it is any other tool.
async fn of_here(session: &Session, name: &str, input: &Value) -> Option<Result<Value, Failure>> {
    Some(match name {
        "list_machines" => machines::act("machines.list", input).await.map(|mut all| {
            if let Some(side) = &session.side {
                all["here"]["wsl"] = json!(side.distro());
            }
            all
        }),
        "check_machine" => machines::act("machines.check", input).await,
        "use_machine" => {
            let choose = async {
                let id = machines::find(input["machine"].as_str().unwrap_or_default())?;
                let new = keeper(&id, session.side.as_ref());
                let engine = new.client().await?.engine.clone(); // one that does not answer is not chosen
                *session.engine.lock().unwrap_or_else(PoisonError::into_inner) = new;
                Ok(json!({ "machine": id, "home": engine.home, "version": engine.version }))
            };
            choose.await
        }
        _ => return None,
    })
}

fn is_call(m: &Value) -> bool {
    m["method"] == "tools/call" || m.as_array().is_some_and(|all| all.iter().any(is_call))
}

fn say(v: &Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{v}").and_then(|()| out.flush());
}

fn reply(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}
fn refusal(id: &Value, code: i32, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

async fn answer(session: &Session, message: Value) {
    let out = match message {
        Value::Array(all) => {
            let mut replies = Vec::new();
            for m in all {
                replies.extend(handle(session, &m).await);
            }
            Some(Value::Array(replies)).filter(|r| r != &json!([]))
        }
        one => handle(session, &one).await,
    };
    if let Some(out) = out {
        say(&out);
    }
}

/// None for a notification.
async fn handle(session: &Session, m: &Value) -> Option<Value> {
    let id = Some(&m["id"]).filter(|id| !id.is_null())?;
    let Some(method) = m["method"].as_str().filter(|_| m["jsonrpc"] == "2.0") else {
        return Some(refusal(id, -32600, "invalid request"));
    };
    let params = &m["params"];
    Some(match method {
        "initialize" => {
            *session.agent.lock().unwrap_or_else(PoisonError::into_inner) = name_of(&params["clientInfo"]);
            let asked = params["protocolVersion"].as_str();
            let version = asked.filter(|v| PROTOCOLS.contains(v)).unwrap_or(PROTOCOLS[0]);
            reply(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "forge", "title": "Forge", "version": VERSION },
                    "instructions": instructions(session.side.as_ref()),
                }),
            )
        }
        "ping" => reply(id, json!({})),
        "tools/list" => reply(id, json!({ "tools": offered(&session.kind) })),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or_default();
            if !offered(&session.kind).iter().any(|t| t["name"] == name) {
                return Some(refusal(id, -32602, &format!("unknown tool: {name}")));
            }
            let args = Some(&params["arguments"]).filter(|a| a.is_object());
            match call(session, name, args.cloned().unwrap_or_else(|| json!({}))).await {
                Ok(v) => {
                    let text = v.as_str().map_or_else(|| v.to_string(), str::to_string);
                    let text = if matches!(session.kind, Kind::Summary(_)) {
                        text
                    } else {
                        v.to_string()
                    };
                    reply(id, json!({ "content": [{ "type": "text", "text": text }] }))
                }
                Err(e) => {
                    let hint = e.hint.map_or_else(String::new, |h| format!(" ({h})"));
                    let text = format!("{}: {}{hint}", e.code, e.message);
                    reply(
                        id,
                        json!({ "content": [{ "type": "text", "text": text }], "isError": true }),
                    )
                }
            }
        }
        _ => refusal(id, -32601, &format!("method not found: {method}")),
    })
}

/// With two Forges on this computer, each server says which one it is.
fn instructions(side: Option<&Side>) -> String {
    let all = prompts::whole("mcp-server");
    let Some(side) = side else { return all.into() };
    let own = (sides::own_name(), if cfg!(windows) { "Windows" } else { "WSL" });
    let (name, system) = match side {
        Side::Own => own,
        Side::Distro(_) => (sides::WSL, "WSL"),
    };
    let (other, other_system) = if name == sides::WSL {
        (sides::MAIN, "Windows")
    } else {
        (sides::WSL, "WSL")
    };
    let values: [(&str, &dyn std::fmt::Display); 4] = [
        ("name", &name),
        ("system", &system),
        ("other", &other),
        ("other_system", &other_system),
    ];
    format!("{}\n{all}", prompts::fill(prompts::whole("mcp-server-side"), &values))
}

fn offered(kind: &Kind) -> Vec<Value> {
    match kind {
        Kind::Whole => tools::list(),
        Kind::Page(only) => tools::every()
            .into_iter()
            .filter(|t| only.iter().any(|name| t["name"] == name.as_str()))
            .collect(),
        Kind::Summary(_) => tools::for_summary(),
    }
}

/// The program's name as a signature. "ui" and "cli" are Forge's own.
fn name_of(info: &Value) -> String {
    let kept: String = info["name"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_alphanumeric() || " ._-".contains(*c))
        .collect();
    let name: String = kept.trim().chars().take(60).collect();
    match name.as_str() {
        "" | "ui" | "cli" => "agent".into(),
        n => NAMES.iter().find(|(x, _)| *x == n).map_or(n, |(_, ours)| ours).into(),
    }
}

async fn call(session: &Session, name: &str, input: Value) -> Result<Value, Failure> {
    if matches!(session.kind, Kind::Whole)
        && let Some(done) = of_here(session, name, &input).await
    {
        return done;
    }
    let agent = session.agent.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let (action, input) = match &session.kind {
        Kind::Summary(project) => {
            let left = |n: usize| n.checked_sub(1);
            if session
                .left
                .try_update(Ordering::SeqCst, Ordering::SeqCst, left)
                .is_err()
            {
                return Ok(json!("no calls left: answer now, with what you have"));
            }
            (
                format!("summary-tool:{name}"),
                json!({ "project": project, "input": input }),
            )
        }
        _ => (format!("tool:{name}"), input),
    };
    let engine = session.engine.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let mut call = engine.client().await?.open(&action, input, Some(agent)).await;
    loop {
        match call.next().await {
            Part::Done(v) => return Ok(v),
            Part::Failed(e) => return Err(e),
            Part::Event(_) | Part::Bytes(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_signs_with_its_own_name() {
        let of = |n: &str| name_of(&json!({ "name": n }));
        assert_eq!(of("claude-code"), "claude-code");
        assert_eq!(of("codex-mcp-client"), "codex");
        assert_eq!(of(" Ágil <b> "), "Ágil b");
        assert_eq!(
            (of("ui"), of(""), of("ui!")),
            ("agent".into(), "agent".into(), "agent".into())
        );
        assert_eq!(name_of(&Value::Null), "agent");
    }
}
