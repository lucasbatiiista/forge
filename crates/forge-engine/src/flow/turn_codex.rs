//! Codex inside Forge: `codex app-server`, one process per turn, going on in the same conversation.
//!
//! What it may do is settled before it starts, whatever its config says: no shell, web, subagents, apps, plugins or
//! hooks, a read-only sandbox that never asks, and no MCP server but Forge's. Without a shell it has no way to read files:
//! Forge's server does that too, and only inside the project.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, mpsc},
};

use serde_json::{Map, Value, json};

use super::turn::*;
use crate::{error::Result, prompts, system, text::trim};

/// Items of what it cannot do here; one that got through ends the turn.
const ACTS: [&str; 5] = [
    "commandExecution",
    "fileChange",
    "webSearch",
    "collabAgentToolCall",
    "dynamicToolCall",
];

struct Codex {
    program: Arc<Program>,
    asked: Mutex<Asked>,
}
#[derive(Default)]
struct Asked {
    /// The number of the last call.
    last: u64,
    stopping: bool,
    thread: Option<String>,
    turn: Option<String>,
}
impl Codex {
    fn call(&self, asked: &mut Asked, method: &str, params: &Value) -> u64 {
        asked.last += 1;
        self.program
            .send(&json!({ "id": asked.last, "method": method, "params": params }));
        asked.last
    }
    fn interrupt(&self, asked: &mut Asked) {
        if asked.turn.is_some() {
            let params = json!({ "threadId": asked.thread, "turnId": asked.turn });
            self.call(asked, "turn/interrupt", &params);
        } else {
            self.program.kill();
        }
    }
}
impl Driver for Codex {
    fn pid(&self) -> u32 {
        self.program.group.pid()
    }
    fn stop(&self) {
        let mut asked = held(&self.asked);
        asked.stopping = true;
        self.interrupt(&mut asked);
    }
    fn kill(&self) {
        self.program.kill();
    }
}

pub fn start(input: &TurnInput, on: Events) -> Result<Turn> {
    let talk = talk("codex", &["app-server".into()], &input.cwd)?;
    let codex = Arc::new(Codex {
        program: talk.program.clone(),
        asked: Mutex::new(Asked {
            thread: input.session.clone(),
            ..Asked::default()
        }),
    });
    let mut turn = Conversation {
        input: input.clone(),
        on,
        codex: codex.clone(),
        talk,
        replies: HashMap::new(),
        thread: input.session.clone(),
        limits: None,
        text: String::new(),
        alone: false,
        over: None,
    };
    let (tell, end) = mpsc::channel();
    system::spawn(move || {
        let mut end = turn.run().unwrap_or_else(|end| end);
        turn.talk.finish();
        while let Some(m) = turn.talk.message() {
            turn.read(m);
        }
        let why = turn.talk.end();
        // gone without an answer: what it printed says why
        if end.failure.as_deref() == Some("") {
            end.failure = Some(why);
        }
        let _ = tell.send(end);
    });
    Ok(Turn { driver: codex, end })
}

struct Conversation {
    input: TurnInput,
    on: Events,
    codex: Arc<Codex>,
    talk: Talk,
    replies: HashMap<u64, Value>,
    thread: Option<String>,
    /// The call that asked how much of the plan is used: its answer comes whenever it comes.
    limits: Option<u64>,
    text: String,
    alone: bool,
    over: Option<TurnEnd>,
}

fn ended(failure: &str) -> TurnEnd {
    TurnEnd {
        failure: Some(failure.into()),
        lost: false,
    }
}
fn failed(e: &Value) -> TurnEnd {
    if e["codexErrorInfo"] == "unauthorized" {
        return ended(NOT_SIGNED_IN);
    }
    ended(e["message"].as_str().unwrap_or_default())
}

impl Conversation {
    fn ask(&self, method: &str, params: &Value) -> u64 {
        self.codex.call(&mut held(&self.codex.asked), method, params)
    }
    /// Goes on with what the program says until it answers. Err: its error.
    fn answer(&mut self, id: u64) -> std::result::Result<Value, Value> {
        let mut reply = loop {
            if let Some(reply) = self.replies.remove(&id) {
                break reply;
            }
            match self.talk.message() {
                Some(m) => self.read(m),
                None => break no_answer(),
            }
        };
        if reply["error"].is_object() {
            return Err(reply["error"].take());
        }
        Ok(reply["result"].take())
    }

    /// Err: it ended before its answer.
    fn run(&mut self) -> std::result::Result<TurnEnd, TurnEnd> {
        let cwd = json!(self.input.cwd);
        let hello = json!({ "clientInfo": { "name": "forge", "title": "Forge", "version": "1" } });
        let id = self.ask("initialize", &hello);
        self.answer(id).map_err(|e| failed(&e))?;
        self.codex
            .program
            .send(&json!({ "method": "initialized", "params": {} }));
        let who = self.ask("account/read", &json!({ "refreshToken": false }));
        let config = self.ask("config/read", &json!({ "includeLayers": false, "cwd": cwd }));
        let who = self.answer(who).map_err(|e| failed(&e))?;
        let account = &who["account"];
        if account.is_null() && who["requiresOpenaiAuth"] == true {
            return Err(ended(NOT_SIGNED_IN));
        }
        (self.on)(TurnEvent::ApiKey(account["type"] == "apiKey"));
        // without the list, one of the user's servers could stay on
        let config = self.answer(config).map_err(|e| failed(&e))?;
        if account["type"] == "chatgpt" {
            self.limits = Some(self.ask("account/rateLimits/read", &json!({})));
        }

        let once = match &self.input.mode {
            Mode::Once { system, server, reads } => Some((system.as_str(), server, *reads)),
            _ => None,
        };
        let short = matches!(once, Some((_, _, false)));
        let (command, mut args) = mcp_server();
        args.extend(match once {
            Some((_, server, _)) => server.clone(),
            None => vec!["--page".into(), self.input.tools.join(",")],
        });
        let theirs = config["config"]["mcp_servers"].as_object().into_iter().flatten();
        let mut servers: Map<String, Value> = theirs
            .map(|(name, _)| (name.clone(), json!({ "enabled": false })))
            .collect();
        servers.insert(
            PAGE_SERVER.into(),
            json!({
                "command": command,
                "args": args,
                "env": { "FORGE_HOME": system::normal(&self.input.home) },
                "enabled": true,
                "required": true,
                "default_tools_approval_mode": "approve",
            }),
        );
        let how = prompts::whole(if short {
            "agents/one-answer"
        } else {
            "agents/page-codex"
        });
        let how = prompts::fill(how, &[("server", &PAGE_SERVER)]);
        let system = once.map_or(prompts::whole("agents/page"), |(system, ..)| system);
        let mut params = json!({
            "cwd": cwd,
            "sandbox": "read-only",
            "approvalPolicy": "never",
            "developerInstructions": format!("{system}\n{how}"),
            "config": {
                "web_search": "disabled",
                "features.shell_tool": false,
                "features.multi_agent": false,
                "agents.enabled": false,
                "features.apps": false,
                "features.plugins": false,
                "features.hooks": false,
                "mcp_servers": servers,
            },
        });
        if once.is_some() {
            params["ephemeral"] = true.into(); // not in the user's list of conversations
        }
        let method = match &self.input.session {
            Some(session) => {
                params["threadId"] = session.clone().into();
                params["excludeTurns"] = true.into();
                "thread/resume"
            }
            None => "thread/start",
        };
        let id = self.ask(method, &params);
        let opened = self.answer(id).map_err(|e| TurnEnd {
            lost: e["message"].as_str().is_some_and(|m| m.contains("no rollout found")),
            ..failed(&e)
        })?;
        let thread = opened["thread"]["id"].as_str();
        let closed = opened["sandbox"]["type"] == "readOnly" && opened["approvalPolicy"] == "never";
        let Some(thread) = thread.filter(|_| closed).map(String::from) else {
            return Err(ended("Codex did not accept to run read-only"));
        };
        self.thread = Some(thread.clone());
        (self.on)(TurnEvent::Session(thread.clone()));

        let text = json!([{ "type": "text", "text": self.input.message, "text_elements": [] }]);
        let mut params = json!({ "threadId": thread, "input": text });
        if short {
            params["effort"] = "low".into(); // a short text, not a long job
        }
        let codex = self.codex.clone();
        let id = {
            let mut asked = held(&codex.asked);
            asked.thread = Some(thread);
            if asked.stopping {
                return Ok(TurnEnd::default());
            }
            codex.call(&mut asked, "turn/start", &params)
        };
        let started = self.answer(id).map_err(|e| failed(&e))?;
        if let Some(turn) = started["turn"]["id"].as_str() {
            held(&codex.asked).turn = Some(turn.into());
        }
        while self.over.is_none() {
            match self.talk.message() {
                Some(m) => self.read(m),
                None => self.over = Some(ended("")),
            }
        }
        if self.alone {
            return Ok(ended(ACTED_ALONE));
        }
        let stopping = held(&codex.asked).stopping;
        Ok(self.over.take().filter(|_| !stopping).unwrap_or_default())
    }

    fn read(&mut self, m: Value) {
        let Some(method) = m["method"].as_str() else {
            let Some(id) = m["id"].as_u64() else { return };
            if self.limits == Some(id) {
                self.usage(&m["result"]["rateLimits"]);
            } else {
                self.replies.insert(id, m);
            }
            return;
        };
        if let Some(id) = m.get("id") {
            // nothing it could ask for is allowed here
            let answer = match method {
                "mcpServer/elicitation/request" => {
                    json!({ "id": id, "result": { "action": "decline", "content": null, "_meta": null } })
                }
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                    json!({ "id": id, "result": { "decision": "decline" } })
                }
                _ => json!({ "id": id, "error": { "code": -32601, "message": "not available" } }),
            };
            return self.codex.program.send(&answer);
        }
        let v = &m["params"];
        if method == "account/rateLimits/updated" {
            return self.usage(&v["rateLimits"]);
        }
        if v["threadId"].as_str() != self.thread.as_deref() {
            return;
        }
        match method {
            "turn/started" => {
                if let Some(turn) = v["turn"]["id"].as_str() {
                    held(&self.codex.asked).turn = Some(turn.into());
                }
            }
            "item/agentMessage/delta" => {
                self.text.push_str(v["delta"].as_str().unwrap_or_default());
                (self.on)(TurnEvent::Partial(self.text.clone()));
            }
            "item/started" => self.item(&v["item"], false),
            "item/completed" => self.item(&v["item"], true),
            "turn/completed" => {
                let turn = &v["turn"];
                let failure = (turn["status"] == "failed").then(|| failed(&turn["error"]));
                self.over = Some(failure.unwrap_or_default());
            }
            _ => {}
        }
    }

    fn usage(&self, limits: &Value) {
        let part = |minutes: u64| {
            let windows = [&limits["primary"], &limits["secondary"]].into_iter();
            let mut of = windows.filter(|w| w["windowDurationMins"].as_u64() == Some(minutes));
            of.find_map(|w| w["usedPercent"].as_f64()).map(|x| x.round() as i64)
        };
        let (session, week) = (part(300), part(10_080));
        if session.is_some() || week.is_some() {
            (self.on)(TurnEvent::Usage(Usage { session, week }));
        }
    }

    fn item(&mut self, x: &Value, done: bool) {
        let kind = x["type"].as_str().unwrap_or_default();
        let tool = x["tool"].as_str();
        let item = match kind {
            "agentMessage" => {
                self.text.clear();
                let text = trim(x["text"].as_str().unwrap_or_default());
                (done && !text.is_empty()).then(|| NewItem::text(text))
            }
            "mcpToolCall" if x["server"] == PAGE_SERVER => {
                (!done).then(|| page_tool(tool.unwrap_or_default(), &x["arguments"]))
            }
            "imageView" => {
                let path = x["path"].as_str().unwrap_or_default();
                done.then(|| NewItem::tool("read", near(&self.input.cwd, path)))
            }
            _ => {
                let acts = kind == "mcpToolCall" || ACTS.contains(&kind);
                if !done || !acts || x["status"] == "inProgress" || x["status"] == "declined" {
                    return;
                }
                self.alone = true;
                self.codex.interrupt(&mut held(&self.codex.asked));
                Some(NewItem::tool(tool.unwrap_or(kind), ""))
            }
        };
        if let Some(item) = item {
            (self.on)(TurnEvent::Item(item));
        }
    }
}
