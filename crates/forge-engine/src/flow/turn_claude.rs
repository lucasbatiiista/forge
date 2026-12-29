//! Claude Code inside Forge: `claude -p` in its structured mode, one process per turn.

use std::{path::Path, sync::Arc};

use serde_json::{Value, json};

use super::turn::*;
use crate::{error::Result, prompts, system, text::trim};

const READ_TOOLS: &str = "Read,Glob,Grep";
const WRITE_TOOLS: &str = "Read,Glob,Grep,Edit,Write";

struct Claude(Arc<Program>);
impl Driver for Claude {
    fn pid(&self) -> u32 {
        self.0.group.pid()
    }
    fn stop(&self) {
        self.0
            .send(&json!({ "type": "control_request", "request_id": "stop", "request": { "subtype": "interrupt" } }));
    }
    fn kill(&self) {
        self.0.kill();
    }
}

pub fn start(input: &TurnInput, on: Events) -> Result<Turn> {
    let mut talk = talk("claude", &arguments(input), &input.cwd)?;
    let program = talk.program.clone();
    program.send(&json!({ "type": "user", "message": { "role": "user", "content": input.message } }));
    let (tell, end) = std::sync::mpsc::channel();
    let mut turn = Reading {
        cwd: input.cwd.clone(),
        on,
        program: program.clone(),
        session: None,
        partial: String::new(),
        said: false,
        failure: None,
        finished: false,
    };
    let resumed = input.session.is_some();
    system::spawn(move || {
        while let Some(m) = talk.message() {
            turn.read(&m);
        }
        let why = talk.end();
        let mut failure = turn.failure;
        if !turn.finished || failure.is_some() {
            let said = failure.unwrap_or_default();
            let better = [&said, &why]
                .into_iter()
                .find(|x| !x.is_empty() && *x != "error_during_execution");
            failure = Some(better.unwrap_or(&said).clone());
        }
        let lost = resumed && !turn.said && failure.as_ref().is_some_and(|f| f.contains("No conversation found"));
        let _ = tell.send(TurnEnd { failure, lost });
    });
    Ok(Turn {
        driver: Arc::new(Claude(program)),
        end,
    })
}

fn arguments(input: &TurnInput) -> Vec<String> {
    let forge = |names: &[String]| {
        let names: Vec<String> = names.iter().map(|n| format!("mcp__forge__{n}")).collect();
        names.join(",")
    };
    let (own, reads, build) = match &input.mode {
        Mode::Once { server, reads, .. } => (server.as_slice(), *reads, false),
        Mode::Page => (&[][..], true, false),
        Mode::Build { .. } => (&[][..], true, true),
    };
    let (command, mut args) = mcp_server();
    args.extend_from_slice(own);
    let home = system::normal(&input.home);
    let servers = if build {
        json!({})
    } else {
        json!({ "forge": { "command": command, "args": args, "env": { "FORGE_HOME": home } } })
    };
    let mut out: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // no settings, hooks or commands that a project's implementation folder may bring, and no file outside the folders given
        "--restricted",
        "--tools",
        match (reads, build) {
            (false, _) => "",
            (_, true) => WRITE_TOOLS,
            _ => READ_TOOLS,
        },
        // edits only in its folder: --restricted keeps the file tools inside it, and refuses git's and the tools' own files
        "--permission-mode",
        if build { "acceptEdits" } else { "manual" },
        "--permission-prompts",
        "none",
    ]
    .map(String::from)
    .into();
    let mut add = |flag: &str, value: String| out.extend([flag.to_string(), value]);
    if !input.tools.is_empty() {
        add("--allowedTools", forge(&input.tools));
    }
    if !input.denied.is_empty() {
        add("--disallowedTools", forge(&input.denied));
    }
    out.push("--strict-mcp-config".into());
    let mut add = |flag: &str, value: String| out.extend([flag.to_string(), value]);
    add("--mcp-config", json!({ "mcpServers": servers }).to_string());
    match &input.mode {
        Mode::Page => add("--append-system-prompt", prompts::whole("agents/page").into()),
        Mode::Build { system } => add("--append-system-prompt", system.clone()),
        Mode::Once { system, .. } => add("--system-prompt", system.clone()),
    }
    for folder in &input.folders {
        add("--add-dir", folder.to_string_lossy().into_owned());
    }
    if let Some(session) = &input.session {
        add("--resume", session.clone());
    }
    if matches!(input.mode, Mode::Once { .. }) {
        out.push("--no-session-persistence".into());
        if !reads {
            out.extend(["--effort".into(), "low".into()]); // a short text, not a long job
        }
    }
    out
}

struct Reading {
    cwd: std::path::PathBuf,
    on: Events,
    program: Arc<Program>,
    session: Option<String>,
    partial: String,
    said: bool,
    failure: Option<String>,
    finished: bool,
}
impl Reading {
    fn read(&mut self, m: &Value) {
        let kind = m["type"].as_str().unwrap_or_default();
        if let Some(id) = m["session_id"].as_str().filter(|_| kind != "result")
            && self.session.as_deref() != Some(id)
        {
            self.session = Some(id.into());
            (self.on)(TurnEvent::Session(id.into()));
        }
        match kind {
            "system" if m["subtype"] == "init" => {
                let key = m["apiKeySource"].as_str().is_some_and(|k| k != "none");
                (self.on)(TurnEvent::ApiKey(key));
            }
            "stream_event" if m["parent_tool_use_id"].as_str().is_none_or(str::is_empty) => {
                let e = &m["event"];
                if e["type"] == "message_start" {
                    self.partial.clear();
                } else if e["type"] == "content_block_delta" && e["delta"]["type"] == "text_delta" {
                    self.partial.push_str(e["delta"]["text"].as_str().unwrap_or_default());
                    (self.on)(TurnEvent::Partial(self.partial.clone()));
                }
            }
            "assistant" => {
                self.said |= m["message"]["content"].is_array();
                for c in m["message"]["content"].as_array().into_iter().flatten() {
                    let text = trim(c["text"].as_str().unwrap_or_default());
                    if c["type"] == "text" && !text.is_empty() {
                        self.partial.clear();
                        (self.on)(TurnEvent::Item(NewItem::text(text)));
                    } else if c["type"] == "tool_use" {
                        let name = c["name"].as_str().unwrap_or_default();
                        (self.on)(TurnEvent::Item(tool_item(name, &c["input"], &self.cwd)));
                    }
                }
            }
            "rate_limit_event" => {
                let w = &m["rate_limit_info"]["unifiedWindows"];
                let part = |k: &str| w[k]["utilization"].as_f64().map(|x| (x * 100.0).round() as i64);
                if w.is_object() {
                    (self.on)(TurnEvent::Usage(Usage {
                        session: part("five_hour"),
                        week: part("seven_day"),
                    }));
                }
            }
            "result" => {
                self.finished = true;
                let counts = m["usage"].as_object().into_iter().flatten();
                let used: Vec<u64> = counts
                    .filter(|(k, _)| k.ends_with("_tokens"))
                    .filter_map(|(_, v)| v.as_u64())
                    .collect();
                if !used.is_empty() {
                    (self.on)(TurnEvent::Tokens(used.iter().sum()));
                }
                if m["is_error"] == true {
                    let subtype = m["subtype"].as_str().filter(|s| *s != "success").unwrap_or_default();
                    let said = [&m["result"], &m["errors"][0]].into_iter().find(|v| !v.is_null());
                    let said = said.map(|v| v.as_str().map_or_else(|| v.to_string(), String::from));
                    let said = said.map(|s| trim(&s).to_string()).filter(|s| !s.is_empty());
                    self.failure = Some(said.unwrap_or_else(|| subtype.into()));
                }
                self.program.close();
            }
            _ => {}
        }
    }
}

/// A tool call, in Forge's words: which kind, and on what.
fn tool_item(name: &str, input: &Value, cwd: &Path) -> NewItem {
    if let Some(own) = name.strip_prefix("mcp__forge__") {
        return NewItem::tool(own, "");
    }
    let path = input["file_path"]
        .as_str()
        .or(input["path"].as_str())
        .unwrap_or_default();
    let on = input["pattern"].as_str().map_or_else(|| near(cwd, path), String::from);
    let kind = match name {
        "Read" => "read",
        "Glob" | "Grep" => "search",
        "Edit" | "Write" => "write",
        other => other,
    };
    NewItem::tool(kind, on)
}
