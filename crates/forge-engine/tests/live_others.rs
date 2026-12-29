//! The other agents inside Forge: what each is started with, and that its conversation goes on here and in a terminal.
//! What their programs may do is in `turns.rs`.
#![cfg(unix)]

mod live_place;

use std::fs;

use forge_engine::flow::{
    agents, intents, live,
    types::{Actor, LiveState},
};
use live_place::*;
use serde_json::{Value, json};

const COMMON: &str = r#"#!/bin/sh
say() { printf '%s\n' "$1"; }
field() { printf '%s' "$line" | sed -n 's/.*"'"$1"'":\("[^"]*"\|[0-9]*\).*/\1/p'; }
"#;
const AGY: &str = r#"
while read -r line; do
  printf '%s\n' "$line" >> "$ROOT/calls"; id=$(field id)
  case "$line" in
    *'"session/new"'*) r='{"sessionId":"session-1"}';;
    *'"session/resume"'*) [ -e "$ROOT/lost" ] && { rm "$ROOT/lost"; say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"error\":{\"code\":-32603,\"message\":\"Failed to read session\"}}"; continue; }; r='{}';;
    *'"session/prompt"'*) while [ -e "$ROOT/hold" ]; do sleep 0.02; done
      say '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"session-1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"}}}}'
      r='{"stopReason":"end_turn"}';;
    *) r='{}';;
  esac
  [ -n "$id" ] && say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":$r}"
done
"#;
const CODEX: &str = r#"
while read -r line; do
  printf '%s\n' "$line" >> "$ROOT/calls"; id=$(field id)
  case "$line" in
    *'"account/read"'*) r='{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}';;
    *'"config/read"'*) r='{"config":{"mcp_servers":{}}}';;
    *'"thread/'*) r='{"thread":{"id":"session-1"},"approvalPolicy":"never","sandbox":{"type":"readOnly"}}';;
    *'"turn/start"'*) while [ -e "$ROOT/hold" ]; do sleep 0.02; done; r='{"turn":{"id":"t"}}';;
    *) r='{}';;
  esac
  [ -n "$id" ] && say "{\"id\":$id,\"result\":$r}"
  case "$line" in *'"turn/start"'*)
    say '{"method":"item/completed","params":{"threadId":"session-1","item":{"type":"agentMessage","id":"2","text":"hello"}}}'
    say '{"method":"turn/completed","params":{"threadId":"session-1","turn":{"id":"t","status":"completed"}}}';;
  esac
done
"#;

fn goes_on(id: &str, bin: &str, script: &str, opens: [&str; 2], terminal: &[&str]) {
    with_place(id, |p| {
        p.program(bin, &format!("{COMMON}{script}"));
        for dir in [".codex", ".gemini/config"] {
            fs::create_dir_all(p.root.join(dir)).unwrap();
        }
        p.file(".codex/config.toml", "[mcp_servers.forge]\n");
        p.file(".gemini/config/mcp_config.json", r#"{"mcpServers":{"forge":{}}}"#);
        // what it was asked since the last time: how it opened, and the whole
        let calls = |method: &str| -> (Value, String) {
            let text = fs::read_to_string(p.root.join("calls")).unwrap();
            p.no_file("calls");
            let mut all = text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
            let open = all
                .find(|c| c["method"] == method)
                .unwrap_or_else(|| panic!("{method}: {text}"));
            (open["params"].clone(), text)
        };
        let (r, by) = (&p.create(), Actor::new(id));
        p.file("hold", "");
        assert_eq!(p.start(r, json!({ "agent": id })).unwrap().agent.as_deref(), Some(id));
        intents::start_stage(&p.home, P, r, &by).unwrap();
        let what = json!({ "profile": "feature", "type": "feat", "reason": "x", "large": true });
        intents::propose_profile(&p.home, P, r, &what, &by).unwrap();
        p.no_file("hold");
        assert_eq!(p.rest(r).state, LiveState::Idle);
        assert_eq!(p.texts(r, "text"), ["hello"]);
        let (open, all) = calls(opens[0]);
        let open = open.to_string();
        assert!(all.contains(&format!("next_step tool of the forge_page MCP server with intent {r}")));
        for tool in ["next_step", "list_files", "search_files", "record_decision"] {
            assert!(open.contains(tool), "{tool}: {open}");
        }
        assert_eq!(open.contains("read_file"), id == "codex"); // the other reads by itself
        // a turn after a decision of the user has no tools that decide
        p.decide(r, json!({ "what": "triage", "verdict": "split" })).unwrap();
        p.rest(r);
        let open = calls(opens[1]).0.to_string();
        assert!(open.contains("session-1") && open.contains("next_step"));
        for tool in ["record_decision", "answer_questions"] {
            assert!(!open.contains(tool), "{open}");
        }
        // its terminal goes on in the same conversation, and it is the same agent
        let run = agents::agent_run(&p.home, Some(P), r, &json!(id)).unwrap();
        assert_eq!(run.cmd[1..=terminal.len()], *terminal);
        assert!(run.cmd.last().unwrap().contains("forge MCP server"));
        assert_eq!(p.view(r).chosen, Some(format!("{id}:terminal")));
        let i = p.intent(r);
        assert!(live::talk_before(&p.home, &i, id).is_empty());
        assert_eq!(live::talk_before(&p.home, &i, "claude-code").len(), 2);
    });
}

#[test]
fn antigravity() {
    let terminal = ["--conversation", "session-1", "-i"];
    goes_on("antigravity", "agy", AGY, ["session/new", "session/resume"], &terminal);
}
#[test]
fn codex() {
    goes_on(
        "codex",
        "codex",
        CODEX,
        ["thread/start", "thread/resume"],
        &["resume", "session-1"],
    );
}
#[test]
fn a_lost_conversation_starts_again() {
    with_place("lost", |p| {
        p.program("agy", &format!("{COMMON}{AGY}"));
        let r = &p.create();
        p.start(r, json!({ "agent": "antigravity" })).unwrap();
        p.rest(r);
        p.file("lost", "");
        p.start(r, json!({ "message": "again" })).unwrap();
        assert_eq!(p.rest(r).state, LiveState::Idle);
        assert_eq!(
            live::saved_run(&p.home, P, r).unwrap().session.as_deref(),
            Some("session-1")
        );
        assert_eq!(p.texts(r, "user"), ["again"]);
        assert!(
            fs::read_to_string(p.root.join("calls"))
                .unwrap()
                .contains(r"The user also wrote:\nagain")
        );
    });
}
