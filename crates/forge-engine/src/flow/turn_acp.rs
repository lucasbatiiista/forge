//! Antigravity inside Forge: `agy acp`, the Agent Client Protocol its terms name for other screens. One process per turn,
//! going on in the same session.
//!
//! It has no way to be given only some tools, so what keeps it to reading is the answer to its permission requests: the
//! mode that always asks, set on every turn, and a yes only for Forge's tools of the turn. It reads files by itself and
//! cannot list or search them without a shell: Forge's server does that for it.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, mpsc},
};

use serde_json::{Map, Value, json};

use super::turn::*;
use crate::{error::Result, prompts, system, text::trim};

const NUDGES: usize = 2;
const AUTH_REQUIRED: i64 = -32000;
const ACTS: [&str; 3] = ["write_file", "edit_file", "run_command"];

struct Agy {
    program: Arc<Program>,
    asked: Mutex<Asked>,
}
#[derive(Default)]
struct Asked {
    stopping: bool,
    /// The session, once a prompt can go to it: what arrives before is the conversation being read again.
    live: Option<String>,
}
impl Agy {
    fn send(&self, mut m: Value) {
        m["jsonrpc"] = "2.0".into();
        self.program.send(&m);
    }
    fn stopping(&self) -> bool {
        held(&self.asked).stopping
    }
    fn cancel(&self, session: &str) {
        self.send(json!({ "method": "session/cancel", "params": { "sessionId": session } }));
    }
}
impl Driver for Agy {
    fn pid(&self) -> u32 {
        self.program.group.pid()
    }
    fn stop(&self) {
        let mut asked = held(&self.asked);
        asked.stopping = true;
        match &asked.live {
            Some(session) => self.cancel(session),
            None => self.program.kill(),
        }
    }
    fn kill(&self) {
        self.program.kill();
    }
}

pub fn start(input: &TurnInput, on: Events) -> Result<Turn> {
    let talk = talk("agy", &["acp".into()], &input.cwd)?;
    let agy = Arc::new(Agy {
        program: talk.program.clone(),
        asked: Mutex::default(),
    });
    let mut turn = Conversation {
        input: input.clone(),
        on,
        agy: agy.clone(),
        talk,
        last: 0,
        replies: HashMap::new(),
        session: input.session.clone(),
        live: false,
        text: String::new(),
        refused: false,
        alone: false,
        calls: HashMap::new(),
        seen: HashSet::new(),
        granted: HashSet::new(),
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
    Ok(Turn { driver: agy, end })
}

struct Conversation {
    input: TurnInput,
    on: Events,
    agy: Arc<Agy>,
    talk: Talk,
    last: u64,
    replies: HashMap<u64, Value>,
    session: Option<String>,
    live: bool,
    text: String,
    refused: bool,
    /// It did, without asking, what it would have been refused: a rule of the user's own allows it.
    alone: bool,
    calls: HashMap<String, Map<String, Value>>,
    seen: HashSet<String>,
    granted: HashSet<String>,
}

fn failed(reply: &Value) -> TurnEnd {
    let e = &reply["error"];
    let message = e["message"].as_str().unwrap_or_default();
    let signed_out = e["code"].as_i64() == Some(AUTH_REQUIRED);
    TurnEnd {
        failure: Some(if signed_out { NOT_SIGNED_IN } else { message }.into()),
        lost: false,
    }
}

impl Conversation {
    fn ask(&mut self, method: &str, params: Value) -> u64 {
        self.last += 1;
        self.agy
            .send(json!({ "id": self.last, "method": method, "params": params }));
        self.last
    }
    /// Goes on with what the program says until it answers.
    fn answer(&mut self, id: u64) -> std::result::Result<Value, TurnEnd> {
        let reply = loop {
            if let Some(reply) = self.replies.remove(&id) {
                break reply;
            }
            match self.talk.message() {
                Some(m) => self.read(m),
                None => break no_answer(),
            }
        };
        if reply["error"].is_object() {
            return Err(TurnEnd {
                lost: reply["error"]["code"].as_i64().is_some_and(|c| c != 0),
                ..failed(&reply)
            });
        }
        Ok(reply["result"].clone())
    }
    fn call(&mut self, method: &str, params: Value) -> std::result::Result<Value, TurnEnd> {
        let id = self.ask(method, params);
        // only a session that does not open is a lost one
        self.answer(id).map_err(|e| TurnEnd { lost: false, ..e })
    }

    /// Err: it ended before the prompt.
    fn run(&mut self) -> std::result::Result<TurnEnd, TurnEnd> {
        self.call(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
                "clientInfo": { "name": "forge", "title": "Forge", "version": "1" },
            }),
        )?;
        let once = match &self.input.mode {
            Mode::Once { system, server, reads } => Some((system.clone(), server.clone(), *reads)),
            _ => None,
        };
        let (command, mut args) = mcp_server();
        args.extend(match &once {
            Some((_, server, _)) => server.clone(),
            None => vec!["--page".into(), self.input.tools.join(",")],
        });
        let mut params = json!({
            "cwd": self.input.cwd,
            "additionalDirectories": self.input.folders,
            "mcpServers": [{
                "name": PAGE_SERVER,
                "command": command,
                "args": args,
                "env": [{ "name": "FORGE_HOME", "value": system::normal(&self.input.home) }],
            }],
        });
        let before = self.session.clone();
        let opening = match &before {
            Some(session) => {
                params["sessionId"] = session.clone().into();
                self.ask("session/resume", params)
            }
            None => self.ask("session/new", params),
        };
        let opened = self.answer(opening).map_err(|e| TurnEnd {
            lost: e.lost && before.is_some() && e.failure.as_deref() != Some(NOT_SIGNED_IN),
            ..e
        })?;
        let Some(session) = opened["sessionId"].as_str().map(String::from).or(before.clone()) else {
            return Err(TurnEnd {
                failure: Some("no session".into()),
                lost: false,
            });
        };
        self.session = Some(session.clone());
        (self.on)(TurnEvent::Session(session.clone()));
        // whatever the user chose for their own terminal
        self.call("session/set_mode", json!({ "sessionId": session, "modeId": "default" }))?;
        self.live = true;

        let short = matches!(once, Some((_, _, false)));
        let how = prompts::whole(if short {
            "agents/one-answer"
        } else {
            "agents/page-antigravity"
        });
        let how = prompts::fill(how, &[("server", &PAGE_SERVER)]);
        let message = &self.input.message;
        let mut prompt = match (&before, &once) {
            (Some(_), _) => message.clone(),
            (None, Some((system, ..))) => format!("{system}\n{how}\n\n{message}"),
            (None, None) => format!("{}\n{how}\n\n{message}", prompts::whole("agents/page")),
        };
        for n in 0.. {
            self.refused = false;
            let agy = self.agy.clone();
            let id = {
                // a stop comes before the prompt, and then there is none, or after it, and cancels it
                let mut asked = held(&agy.asked);
                if asked.stopping {
                    break;
                }
                asked.live = Some(session.clone());
                let prompt = [json!({ "type": "text", "text": prompt })];
                self.ask("session/prompt", json!({ "sessionId": session, "prompt": prompt }))
            };
            let answer = self.answer(id);
            self.say();
            if self.alone {
                return Ok(TurnEnd {
                    failure: Some(ACTED_ALONE.into()),
                    lost: false,
                });
            }
            let stopping = agy.stopping();
            let why = match answer {
                Err(_) if stopping => break,
                Err(end) => return Ok(TurnEnd { lost: false, ..end }),
                Ok(r) => r["stopReason"].as_str().unwrap_or("undefined").to_string(),
            };
            // a refused action ends its turn without a word
            if self.refused && !stopping && n < NUDGES {
                prompt = prompts::fill(prompts::whole("agents/not-available"), &[("how", &how)]);
            } else if why == "end_turn" || why == "cancelled" {
                break;
            } else {
                return Ok(TurnEnd {
                    failure: Some(why),
                    lost: false,
                });
            }
        }
        Ok(TurnEnd::default())
    }

    fn say(&mut self) {
        let text = std::mem::take(&mut self.text);
        if !trim(&text).is_empty() {
            (self.on)(TurnEvent::Item(NewItem::text(trim(&text))));
        }
    }

    fn allowed(&self, call: &Value) -> bool {
        let v = &call["rawInput"];
        call["name"] == "call_mcp_tool"
            && v["ServerName"] == PAGE_SERVER
            && v["ToolName"]
                .as_str()
                .is_some_and(|t| self.input.tools.iter().any(|x| x == t))
    }

    fn read(&mut self, mut m: Value) {
        let Some(method) = m["method"].as_str().map(String::from) else {
            if let Some(id) = m["id"].as_u64() {
                self.replies.insert(id, m);
            }
            return;
        };
        if method == "session/request_permission" {
            let call = &m["params"]["toolCall"];
            let stopping = self.agy.stopping();
            let yes = !stopping && self.allowed(call);
            if yes {
                self.granted.insert(id_of(call));
            } else {
                self.refused = true;
            }
            let kind = if yes { "allow_once" } else { "reject_once" };
            let mut options = m["params"]["options"].as_array().into_iter().flatten();
            let outcome = match options.find(|o| o["kind"] == kind) {
                Some(o) if !stopping => json!({ "outcome": "selected", "optionId": o["optionId"] }),
                _ => json!({ "outcome": "cancelled" }),
            };
            return self
                .agy
                .send(json!({ "id": m["id"], "result": { "outcome": outcome } }));
        }
        if m.get("id").is_some() {
            let error = json!({ "code": -32601, "message": "not available" });
            return self.agy.send(json!({ "id": m["id"], "error": error }));
        }
        if !self.live || method != "session/update" {
            return;
        }
        let update = m.pointer_mut("/params/update").map(Value::take).unwrap_or_default();
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_chunk" => {
                if let Some(text) = update["content"]["text"].as_str() {
                    self.text.push_str(text);
                    self.refused = false; // it went on by itself
                    (self.on)(TurnEvent::Partial(self.text.clone()));
                }
            }
            "tool_call" | "tool_call_update" => self.tool(update),
            _ => {}
        }
    }

    fn tool(&mut self, update: Value) {
        let id = id_of(&update);
        // an update may bring only what changed
        let known = self.calls.entry(id.clone()).or_default();
        if let Value::Object(update) = update {
            known.extend(update.into_iter().filter(|(_, v)| !v.is_null()));
        }
        let call = Value::Object(known.clone());
        let name = call["name"].as_str().unwrap_or_default();
        let forge = self.allowed(&call);
        let done = call["status"] == "completed";
        let acts = ACTS.contains(&name) || (name == "call_mcp_tool" && !forge);
        if done && acts && !self.granted.contains(&id) {
            self.alone = true;
            self.agy.cancel(self.session.as_deref().unwrap_or_default());
        }
        // what it is not allowed to do is not something it did
        if self.seen.contains(&id) || (name != "read_file" && !forge && !done) {
            return;
        }
        self.seen.insert(id);
        self.say();
        let v = &call["rawInput"];
        let item = match name {
            "read_file" => {
                let path = v["Path"].as_str().unwrap_or_default();
                // its own notes on the tools it has
                if path.replace('\\', "/").contains("/.gemini/") {
                    return;
                }
                NewItem::tool("read", near(&self.input.cwd, path))
            }
            "call_mcp_tool" => page_tool(v["ToolName"].as_str().unwrap_or_default(), &v["Arguments"]),
            _ => {
                let named = ["name", "title", "kind"].iter().find_map(|k| call[*k].as_str());
                NewItem::tool(named.unwrap_or("undefined"), "")
            }
        };
        (self.on)(TurnEvent::Item(item));
    }
}

fn id_of(call: &Value) -> String {
    call["toolCallId"].as_str().unwrap_or_default().into()
}
