//! The agents' programs, against stand-ins: shell scripts that play the part their message asks for.
#![cfg(unix)]

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use forge_engine::{
    flow::{
        turn::{ACTED_ALONE, Mode, NOT_SIGNED_IN, NewItem, Start, Turn, TurnEnd, TurnEvent, TurnInput, Usage},
        turn_acp, turn_claude, turn_codex,
    },
    system,
};
use serde_json::Value;

/// What every script has: `log` a line, `say` a message, `field` of the line that came.
const COMMON: &str = r#"#!/bin/sh
log() { printf '%s\n' "$1" >> "$ROOT/calls.jsonl"; }
say() { printf '%s\n' "$1"; }
field() { printf '%s' "$line" | sed -nE 's/.*"'"$1"'":("[^"]*"|[0-9]*).*/\1/p'; }
"#;

const CLAUDE: &str = r#"
{ for a in "$@"; do printf '%s\0' "$a"; done; } > "$ROOT/args"
[ -n "$CLAUDECODE" ] && exit 9
read -r line; log "$line"
m() { say "{\"session_id\":\"s-1\",$1}"; }
case "$line" in *LOST*) m '"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with it"]'; exit 0;; esac
m '"type":"system","subtype":"init","apiKeySource":"none"'
case "$line" in
  *CRASH*) echo boom >&2; exit 3;;
  *DIES*) m '"type":"assistant","message":{"content":[{"type":"text","text":"last words"}]}'; sleep 30 & echo $! > "$ROOT/left"; kill -9 $$;;
  *DEAF*) trap '' TERM; sleep 30 & echo $! > "$ROOT/left"; echo $$ > "$ROOT/pid"; while :; do sleep 1; done;;
  *LOGIN*) m '"type":"result","subtype":"success","is_error":true,"result":"Please run /login"'; read -r line; exit 0;;
  *WAIT*) read -r line; log "$line"; m '"type":"result","subtype":"success","is_error":false,"result":""'; exit 0;;
esac
say 'not json'
m '"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"'"$PWD"'/a/b.md"}},{"type":"tool_use","name":"Grep","input":{"pattern":"x.*"}},{"type":"tool_use","name":"mcp__forge__next_step","input":{}},{"type":"tool_use","name":"Write","input":{"file_path":"/etc/x"}}]}'
m '"type":"stream_event","event":{"type":"message_start"}'
m '"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hel"}}'
m '"type":"stream_event","parent_tool_use_id":"t","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"NO"}}'
m '"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}'
m '"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.161},"seven_day":{"utilization":0.68}}}'
m '"type":"assistant","message":{"content":[{"type":"text","text":" hello "}]}'
m '"type":"result","subtype":"success","is_error":false,"result":"hello","usage":{"input_tokens":3,"output_tokens":4,"service_tier":"x"}'
read -r line || log '{"closed":true}'
"#;

const AGY: &str = r#"
[ "$1" = acp ] || exit 0
out() { say "{\"jsonrpc\":\"2.0\",$1}"; }
update() { out "\"method\":\"session/update\",\"params\":{\"sessionId\":\"session-1\",\"update\":{$1}}"; }
text() { update "\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$1\"}"; }
n=0
ask() {
  n=$((n+1))
  update "\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"c$n\",\"name\":\"$1\",\"rawInput\":$2,\"status\":\"in_progress\""
  out "\"id\":\"p$n\",\"method\":\"session/request_permission\",\"params\":{\"toolCall\":{\"toolCallId\":\"c$n\",\"name\":\"$1\",\"rawInput\":$2},\"options\":[{\"optionId\":\"allow\",\"kind\":\"allow_once\"},{\"optionId\":\"deny\",\"kind\":\"reject_once\"}]}"
  read -r line
  case "$line" in *'"allow"'*) s=completed; log "{\"asked\":\"$3\",\"yes\":true}";; *) s=failed; log "{\"asked\":\"$3\",\"yes\":false}";; esac
  update "\"sessionUpdate\":\"tool_call_update\",\"toolCallId\":\"c$n\",\"status\":\"$s\",\"rawInput\":null"
}
mcp() { ask call_mcp_tool "{\"ServerName\":\"$2\",\"ToolName\":\"$1\",\"Arguments\":{\"pattern\":\"*.md\"}}" "$2/$1"; }
while read -r line; do
  log "$line"; id=$(field id); done='"stopReason":"end_turn"'
  case "$line" in
    *'"session/cancel"'*) continue;;
    *'"session/new"'*) [ -n "$FAKE_LOGIN" ] && { out "\"id\":$id,\"error\":{\"code\":-32000,\"message\":\"Authentication required\"}"; continue; }
      out "\"id\":$id,\"result\":{\"sessionId\":\"session-1\"}"; continue;;
    *'"session/resume"'*) [ -n "$FAKE_LOST" ] && { out "\"id\":$id,\"error\":{\"code\":-32603,\"message\":\"Failed to read session\"}"; continue; }
      text 'an old answer'; out "\"id\":$id,\"result\":{}"; continue;;
    *'"session/prompt"'*) ;;
    *) out "\"id\":$id,\"result\":{}"; continue;;
  esac
  case "$line" in
    *DENIED*) ask run_command '{"CommandLine":"ls"}' shell;;
    *STUBBORN*|*'not available in this'*) [ -n "$stubborn" ] || case "$line" in *STUBBORN*) stubborn=1;; esac
      [ -n "$stubborn" ] && ask write_file '{"Path":"x"}' write;;
    *WAIT*) read -r line; log "$line"; done='"stopReason":"cancelled"';;
    *GONE*) echo 'it broke' >&2; exit 4;;
    *RULE*) update '"sessionUpdate":"tool_call","toolCallId":"y","name":"call_mcp_tool","rawInput":{"ServerName":"forge","ToolName":"record_decision"},"status":"completed"';;
    *SNEAKY*) update '"sessionUpdate":"tool_call","toolCallId":"z","name":"edit_file","rawInput":{"Path":"x"},"status":"in_progress"'
      update '"sessionUpdate":"tool_call_update","toolCallId":"z","status":"completed"';;
    *ODD*) out '"method":"session/update","params":"x"'; out '"id":"q","method":"fs/read_text_file","params":{}'; read -r line; log "$line"; done='"stopReason":"max_tokens"';;
    *)
      update '"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"secret thought"}'
      update '"sessionUpdate":"tool_call","toolCallId":"r1","name":"read_file","rawInput":{"Path":"/x/.gemini/mcp/next_step.json"},"status":"in_progress"'
      update '"sessionUpdate":"tool_call","toolCallId":"r2","name":"read_file","rawInput":{"Path":"'"$PWD"'/a.md"},"status":"in_progress"'
      mcp list_files forge_page; mcp next_step forge_page; mcp record_decision forge_page; mcp next_step forge
      text hel; text lo;;
  esac
  out "\"id\":$id,\"result\":{$done}"
done
"#;

const CODEX: &str = r#"
[ "$1" = app-server ] || exit 0
tell() { say "{\"method\":\"$1\",\"params\":{\"threadId\":\"thread-1\",$2}}"; }
item() { tell "item/$1" "\"item\":{$2}"; }
over() { tell turn/completed "\"turn\":{\"id\":\"turn-1\",$1}"; }
while read -r line; do
  log "$line"; id=$(field id)
  ok() { say "{\"id\":$id,\"result\":$1}"; }
  no() { say "{\"id\":$id,\"error\":{\"code\":-32600,\"message\":\"$1\"}}"; }
  thread() { ok "{\"thread\":{\"id\":\"thread-1\"},\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"${FAKE_LOOSE:-readOnly}\"}}"; }
  case "$line" in
    *'"account/read"'*) if [ -n "$FAKE_LOGIN" ]; then ok '{"account":null,"requiresOpenaiAuth":true}'; else ok '{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}'; fi;;
    *'"account/rateLimits/read"'*) ok '{"rateLimits":{"primary":{"usedPercent":12.4,"windowDurationMins":10080},"secondary":{"usedPercent":40,"windowDurationMins":300}}}';;
    *'"config/read"'*) [ -n "$FAKE_CONFIG" ] && { no 'bad config'; continue; }; ok '{"config":{"mcp_servers":{"forge":{"command":"x"},"a.b":{"command":"y"}}}}';;
    *'"thread/resume"'*) if [ -n "$FAKE_LOST" ]; then no 'no rollout found for thread id x'; else thread; fi;;
    *'"thread/start"'*) thread;;
    *'"turn/interrupt"'*) ok '{}'; over '"status":"interrupted"';;
    *'"turn/start"'*)
      ok '{"turn":{"id":"turn-1"}}'; tell turn/started '"turn":{"id":"turn-1"}'
      case "$line" in
        *WAIT*) tell item/agentMessage/delta '"delta":"hel"'; continue;;
        *BROKEN*) over '"status":"failed","error":{"message":"no quota","codexErrorInfo":"usageLimitExceeded"}'; continue;;
        *EXPIRED*) over '"status":"failed","error":{"message":"401","codexErrorInfo":"unauthorized"}'; continue;;
        *GONE*) echo 'it broke' >&2; exit 4;;
        *SHELL*) item completed '"type":"commandExecution","id":"x","status":"completed","command":"ls"';;
        *APP*) item completed '"type":"mcpToolCall","id":"x","server":"mail","tool":"send","status":"completed"';;
        *PATCH*) item completed '"type":"fileChange","id":"x","status":"declined","changes":[]';;
        *ASKS*) for a in item/commandExecution/requestApproval mcpServer/elicitation/request item/tool/call; do
          say "{\"id\":\"q\",\"method\":\"$a\",\"params\":{}}"; read -r line; log "$line"; done;;
      esac
      item started '"type":"mcpToolCall","id":"1","server":"forge_page","tool":"read_file","arguments":{"path":"a.md"},"status":"inProgress"'
      item completed '"type":"mcpToolCall","id":"1","server":"forge_page","tool":"read_file","arguments":{"path":"a.md"},"status":"completed"'
      say '{"method":"item/completed","params":{"threadId":"another","item":{"type":"agentMessage","text":"not mine"}}}'
      item started '"type":"agentMessage","id":"2","text":""'
      tell item/agentMessage/delta '"delta":"hel"'
      item completed '"type":"agentMessage","id":"2","text":"hello"'
      over '"status":"completed"';;
    *'"id"'*) ok '{}';;
  esac
done
"#;

struct Place {
    root: PathBuf,
    env: BTreeMap<String, String>,
}
impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
type Seen = Arc<Mutex<Vec<TurnEvent>>>;

/// A machine of its own: what is installed here is only the stand-ins.
fn place(name: &str) -> Place {
    use std::os::unix::fs::PermissionsExt;
    // the real one: on macOS it is behind a link, and what runs in it says the real one
    let temporary = std::env::temp_dir().canonicalize().unwrap();
    let root = temporary.join(format!("forge-turns-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for d in ["bin", "work", "home"] {
        fs::create_dir_all(root.join(d)).unwrap();
    }
    for (program, script) in [("claude", CLAUDE), ("agy", AGY), ("codex", CODEX)] {
        let file = root.join("bin").join(program);
        // by another program: one of ours that starts meanwhile would have it open for writing, and it could not run
        let cp = std::process::Command::new("sh")
            .args(["-c", "printf '%s' \"$1\" > \"$2\"", "sh"])
            .arg(format!("{COMMON}{script}"))
            .arg(&file)
            .status();
        assert!(cp.unwrap().success());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let path = format!("{}:/usr/bin:/bin", root.join("bin").display());
    let env = [
        ("PATH", path),
        ("HOME", root.display().to_string()),
        ("ROOT", root.display().to_string()),
        ("CLAUDECODE", "1".into()),
        ("FORGE_CORE", "/opt/forge-core".into()),
    ];
    Place {
        env: env.map(|(k, v)| (k.to_string(), v)).into(),
        root,
    }
}
impl Place {
    fn with(mut self, name: &str) -> Self {
        self.env.insert(name.into(), "1".into());
        self
    }
    fn input(&self, message: &str) -> TurnInput {
        TurnInput {
            home: self.root.join("home"),
            project: "p".into(),
            cwd: self.root.join("work"),
            message: message.into(),
            tools: ["next_step", "list_files", "read_file", "record_decision"]
                .map(String::from)
                .into(),
            ..TurnInput::default()
        }
    }
    fn begin(&self, start: Start, input: &TurnInput) -> (Turn, Seen) {
        let seen = Seen::default();
        let to = seen.clone();
        let on = Arc::new(move |e| to.lock().unwrap().push(e));
        let turn = system::with_env(Arc::new(self.env.clone()), || start(input, on)).unwrap();
        (turn, seen)
    }
    fn play(&self, start: Start, input: &TurnInput) -> (TurnEnd, Vec<TurnEvent>) {
        let (turn, seen) = self.begin(start, input);
        let end = finish(&turn);
        let events = seen.lock().unwrap().clone();
        (end, events)
    }
    /// What it was told so far. The last line may be only half written: a shell writes a long one in pieces.
    fn calls(&self) -> Vec<Value> {
        let text = fs::read_to_string(self.root.join("calls.jsonl")).unwrap_or_default();
        let whole = text.split_inclusive('\n').filter(|l| l.ends_with('\n'));
        whole.map(|l| serde_json::from_str(l).expect(l)).collect()
    }
    fn call(&self, method: &str) -> Value {
        let found = self.calls().into_iter().find(|c| c["method"] == method);
        found.map(|c| c["params"].clone()).unwrap_or_default()
    }
    fn until(&self, what: impl Fn(&Self) -> bool) {
        let from = Instant::now();
        while !what(self) {
            assert!(from.elapsed() < Duration::from_secs(10), "never happened");
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
/// Its end comes, and only once.
fn finish(turn: &Turn) -> TurnEnd {
    let end = turn.end.recv_timeout(Duration::from_secs(20)).expect("an end");
    assert!(turn.end.recv().is_err());
    end
}
fn failure(end: &TurnEnd) -> &str {
    end.failure.as_deref().unwrap_or("none")
}
fn items(events: &[TurnEvent]) -> Vec<NewItem> {
    let item = |e: &TurnEvent| match e {
        TurnEvent::Item(x) => Some(x.clone()),
        _ => None,
    };
    events.iter().filter_map(item).collect()
}
fn tool(name: &str, text: &str) -> NewItem {
    NewItem::tool(name, text)
}
fn alive(file: &Path) -> bool {
    let pid = fs::read_to_string(file).unwrap().trim().parse().unwrap();
    // an ended one that nobody collected is still there, as a zombie
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
    system::is_alive(pid) && !stat.contains(") Z ")
}

mod claude {
    use super::*;

    fn args(p: &Place) -> Vec<String> {
        let text = fs::read_to_string(p.root.join("args")).unwrap();
        text.split_terminator('\0').map(String::from).collect()
    }
    fn after(args: &[String], flag: &str) -> String {
        let at = args.iter().position(|a| a == flag);
        at.and_then(|at| args.get(at + 1))
            .cloned()
            .unwrap_or_else(|| "(none)".into())
    }

    #[test]
    fn a_turn_reads_only_and_tells_what_it_does() {
        let p = place("claude-page");
        let mut input = p.input("hi");
        input.denied = vec!["answer_questions".into()];
        input.folders = vec!["/other".into()];
        let (end, events) = p.play(turn_claude::start, &input);
        assert_eq!(end, TurnEnd::default());
        let text = |t: &str| TurnEvent::Item(NewItem::text(t));
        let expected = vec![
            TurnEvent::Session("s-1".into()),
            TurnEvent::ApiKey(false),
            TurnEvent::Item(tool("read", "a/b.md")),
            TurnEvent::Item(tool("search", "x.*")),
            TurnEvent::Item(tool("next_step", "")),
            TurnEvent::Item(tool("write", "/etc/x")),
            TurnEvent::Partial("hel".into()),
            TurnEvent::Partial("hello".into()),
            TurnEvent::Usage(Usage {
                session: Some(16),
                week: Some(68),
            }),
            text("hello"),
            TurnEvent::Tokens(7),
        ];
        assert_eq!(events, expected);
        assert_eq!(p.calls()[0]["message"]["content"], "hi");
        assert_eq!(p.calls()[1]["closed"], true);
        let args = args(&p);
        assert!(args.contains(&"--restricted".into()) && args.contains(&"--strict-mcp-config".into()));
        assert_eq!(after(&args, "--tools"), "Read,Glob,Grep");
        assert_eq!(after(&args, "--permission-mode"), "manual");
        assert_eq!(after(&args, "--permission-prompts"), "none");
        assert_eq!(
            after(&args, "--allowedTools"),
            "mcp__forge__next_step,mcp__forge__list_files,mcp__forge__read_file,mcp__forge__record_decision"
        );
        assert_eq!(after(&args, "--disallowedTools"), "mcp__forge__answer_questions");
        assert_eq!(after(&args, "--add-dir"), "/other");
        assert!(!args.contains(&"--resume".into()));
        let mcp: Value = serde_json::from_str(&after(&args, "--mcp-config")).unwrap();
        let forge = &mcp["mcpServers"]["forge"];
        assert_eq!(forge["command"], "/opt/forge-core");
        assert_eq!(forge["args"], serde_json::json!(["mcp"]));
        assert_eq!(forge["env"]["FORGE_HOME"], p.root.join("home").to_str().unwrap());
    }

    #[test]
    fn who_builds_writes_only_in_its_folder_with_no_command_and_no_tool_of_forge() {
        let p = place("claude-build");
        let mut input = p.input("hi");
        input.tools.clear();
        input.session = Some("s-1".into());
        input.mode = Mode::Build {
            system: "build it".into(),
        };
        p.play(turn_claude::start, &input);
        let args = args(&p);
        assert_eq!(after(&args, "--tools"), "Read,Glob,Grep,Edit,Write");
        assert_eq!(after(&args, "--permission-mode"), "acceptEdits");
        assert_eq!(after(&args, "--mcp-config"), r#"{"mcpServers":{}}"#);
        assert_eq!(after(&args, "--append-system-prompt"), "build it");
        assert_eq!(after(&args, "--resume"), "s-1");
        assert!(!args.contains(&"--allowedTools".into()));
    }

    #[test]
    fn one_answer_keeps_nothing_and_a_short_one_has_no_files() {
        let p = place("claude-once");
        let mut input = p.input("hi");
        for reads in [false, true] {
            let (system, server) = ("answer".into(), vec!["--summary".into(), "p".into()]);
            input.mode = Mode::Once { system, server, reads };
            p.play(turn_claude::start, &input);
            let args = args(&p);
            assert_eq!(after(&args, "--tools"), if reads { "Read,Glob,Grep" } else { "" });
            assert_eq!(after(&args, "--effort"), if reads { "(none)" } else { "low" });
            assert_eq!(after(&args, "--system-prompt"), "answer");
            assert!(args.contains(&"--no-session-persistence".into()));
            assert!(after(&args, "--mcp-config").contains(r#"["mcp","--summary","p"]"#));
        }
    }

    #[test]
    fn a_failure_says_why() {
        let p = place("claude-fails");
        let (end, _) = p.play(turn_claude::start, &p.input("CRASH"));
        assert_eq!((failure(&end), end.lost), ("boom", false));
        let (end, _) = p.play(turn_claude::start, &p.input("LOGIN"));
        assert_eq!(failure(&end), "Please run /login");
        let (end, _) = p.play(turn_claude::start, &p.input("LOST"));
        assert!(!end.lost, "there was no session to lose");
        let mut input = p.input("LOST");
        input.session = Some("gone".into());
        let (end, events) = p.play(turn_claude::start, &input);
        assert!(end.lost && events.is_empty());
        let mut env = p.env.clone();
        env.insert("PATH".into(), "/none".into());
        let none = system::with_env(Arc::new(env), || turn_claude::start(&input, Arc::new(|_| {})));
        assert_eq!(none.err().unwrap().code.as_str(), "tool-missing");
    }

    #[test]
    fn it_stops_when_asked() {
        let p = place("claude-stops");
        // right away too, before it reads anything
        let (turn, _) = p.begin(turn_claude::start, &p.input("WAIT"));
        turn.driver.stop();
        assert_eq!(finish(&turn), TurnEnd::default());
        assert_eq!(p.calls()[1]["request"]["subtype"], "interrupt");
    }

    #[test]
    fn a_deaf_one_ends_with_what_it_started() {
        let p = place("claude-deaf");
        let (turn, _) = p.begin(turn_claude::start, &p.input("DEAF"));
        p.until(|p| fs::read_to_string(p.root.join("pid")).is_ok_and(|pid| pid.ends_with('\n')));
        turn.driver.kill();
        assert_ne!(failure(&finish(&turn)), "none");
        assert!(!alive(&p.root.join("pid")) && !alive(&p.root.join("left")));
        turn.driver.kill(); // nothing left to end
    }

    #[test]
    fn one_that_dies_tells_its_last_words_and_ends_even_if_what_it_left_goes_on() {
        let p = place("claude-dies");
        let from = Instant::now();
        let (end, events) = p.play(turn_claude::start, &p.input("DIES"));
        assert!(from.elapsed() < Duration::from_secs(5));
        assert_eq!(failure(&end), "");
        assert_eq!(items(&events), [NewItem::text("last words")]);
        p.until(|p| !alive(&p.root.join("left")));
    }

    #[test]
    fn a_long_message_does_not_wait_for_one_that_does_not_read() {
        let p = place("claude-long");
        let from = Instant::now();
        let file = p.root.join("bin/claude");
        fs::write(&file, "#!/bin/sh\nsleep 1\necho full >&2\n").unwrap();
        let input = p.input(&"x".repeat(1 << 20));
        // another test may be starting a program right now
        let (turn, _) = loop {
            let on = Arc::new(|_| {});
            match system::with_env(Arc::new(p.env.clone()), || turn_claude::start(&input, on)) {
                Ok(turn) => break (turn, ()),
                Err(e) => assert!(e.message.contains("busy"), "{e}"),
            }
        };
        assert!(from.elapsed() < Duration::from_millis(900));
        assert_eq!(failure(&finish(&turn)), "full");
    }
}

mod antigravity {
    use super::*;

    fn prompts(p: &Place) -> Vec<String> {
        let calls = p.calls().into_iter().filter(|c| c["method"] == "session/prompt");
        calls
            .map(|c| c["params"]["prompt"][0]["text"].as_str().unwrap().into())
            .collect()
    }

    #[test]
    fn uses_the_tools_of_the_turn_and_nothing_else_and_goes_on() {
        let p = place("agy-page");
        let mut input = p.input("hi");
        let (end, events) = p.play(turn_acp::start, &input);
        assert_eq!(end, TurnEnd::default());
        let asked: Vec<(String, bool)> = p
            .calls()
            .iter()
            .filter_map(|c| Some((c["asked"].as_str()?.to_string(), c["yes"] == true)))
            .collect();
        let expected = [
            ("forge_page/list_files", true),
            ("forge_page/next_step", true),
            ("forge_page/record_decision", true),
            ("forge/next_step", false),
        ];
        assert_eq!(asked, expected.map(|(a, y)| (a.to_string(), y)));
        assert_eq!(
            items(&events),
            [
                tool("read", "a.md"),
                tool("search", "*.md"),
                tool("next_step", ""),
                tool("record_decision", ""),
                NewItem::text("hello"),
            ]
        );
        assert_eq!(events[0], TurnEvent::Session("session-1".into()));
        assert!(events.contains(&TurnEvent::Partial("hel".into())));
        let opened = p.call("session/new");
        let server = &opened["mcpServers"][0];
        assert_eq!(opened["mcpServers"].as_array().unwrap().len(), 1);
        assert_eq!(server["name"], "forge_page");
        assert_eq!(server["env"][0]["value"], p.root.join("home").to_str().unwrap());
        assert_eq!(
            server["args"],
            serde_json::json!(["mcp", "--page", "next_step,list_files,read_file,record_decision"])
        );
        assert_eq!(p.call("session/set_mode")["modeId"], "default");
        let hello = p.call("initialize");
        assert_eq!(hello["clientCapabilities"]["terminal"], false);
        // refused, and it went on by itself: nothing to tell it
        assert_eq!(prompts(&p).len(), 1);
        assert!(prompts(&p)[0].contains("forge_page") && prompts(&p)[0].ends_with("\n\nhi"));

        fs::remove_file(p.root.join("calls.jsonl")).unwrap();
        input.session = Some("session-1".into());
        input.message = "and you?".into();
        input.tools = vec!["next_step".into()];
        let (_, events) = p.play(turn_acp::start, &input);
        assert_eq!(p.call("session/resume")["sessionId"], "session-1");
        assert_eq!(prompts(&p), ["and you?"]);
        // the conversation it reads again is not said again, and this turn has other tools
        assert!(!format!("{events:?}").contains("an old answer"));
        assert!(!items(&events).contains(&tool("record_decision", "")));
    }

    #[test]
    fn a_refused_action_is_told_a_few_times_at_most() {
        let p = place("agy-denied");
        let (end, events) = p.play(turn_acp::start, &p.input("DENIED"));
        assert_eq!(end, TurnEnd::default());
        assert!(prompts(&p)[1].contains("not available in this conversation"));
        assert!(items(&events).is_empty(), "what it could not do is not shown as done");
        fs::remove_file(p.root.join("calls.jsonl")).unwrap();
        let (end, _) = p.play(turn_acp::start, &p.input("STUBBORN"));
        assert_eq!((end, prompts(&p).len()), (TurnEnd::default(), 3));
    }

    #[test]
    fn what_it_does_without_asking_ends_the_turn() {
        let p = place("agy-alone");
        for part in ["SNEAKY", "RULE"] {
            let (end, _) = p.play(turn_acp::start, &p.input(part));
            assert_eq!(failure(&end), ACTED_ALONE);
            assert_eq!(p.call("session/cancel")["sessionId"], "session-1");
            fs::remove_file(p.root.join("calls.jsonl")).unwrap();
        }
    }

    #[test]
    fn it_stops_and_fails_as_it_says() {
        let p = place("agy-stops");
        let (turn, _) = p.begin(turn_acp::start, &p.input("WAIT"));
        p.until(|p| !prompts(p).is_empty());
        turn.driver.stop();
        assert_eq!(finish(&turn), TurnEnd::default());
        // before there is a prompt to cancel, it is ended
        let (turn, _) = p.begin(turn_acp::start, &p.input("WAIT"));
        turn.driver.stop();
        finish(&turn);
        let (end, _) = p.play(turn_acp::start, &p.input("GONE"));
        assert_eq!(failure(&end), "it broke");
        let (end, _) = p.play(turn_acp::start, &p.input("ODD"));
        assert_eq!(failure(&end), "max_tokens");
        assert!(p.calls().iter().any(|c| c["error"]["code"] == -32601));
    }

    #[test]
    fn no_sign_in_and_a_lost_session() {
        let p = place("agy-login").with("FAKE_LOGIN").with("FAKE_LOST");
        let (end, _) = p.play(turn_acp::start, &p.input("hi"));
        assert_eq!((failure(&end), end.lost), (NOT_SIGNED_IN, false));
        let mut input = p.input("hi");
        input.session = Some("session-1".into());
        let (end, _) = p.play(turn_acp::start, &input);
        assert_eq!((failure(&end), end.lost), ("Failed to read session", true));
    }
}

mod codex {
    use super::*;

    #[test]
    fn starts_closed_whatever_the_config_says_and_goes_on() {
        let p = place("codex-page");
        let mut input = p.input("hi");
        let (end, events) = p.play(turn_codex::start, &input);
        assert_eq!(end, TurnEnd::default());
        assert_eq!(items(&events), [tool("read", "a.md"), NewItem::text("hello")]);
        let usage = Usage {
            session: Some(40),
            week: Some(12),
        };
        for e in [
            TurnEvent::ApiKey(false),
            TurnEvent::Session("thread-1".into()),
            TurnEvent::Usage(usage),
            TurnEvent::Partial("hel".into()),
        ] {
            assert!(events.contains(&e), "{e:?}");
        }
        let opened = p.call("thread/start");
        assert_eq!(opened["cwd"], p.root.join("work").to_str().unwrap());
        assert_eq!(
            (&opened["sandbox"], &opened["approvalPolicy"]),
            (&"read-only".into(), &"never".into())
        );
        assert!(opened.get("ephemeral").is_none());
        let config = &opened["config"];
        assert_eq!(config["web_search"], "disabled");
        for k in ["shell_tool", "multi_agent", "apps", "plugins", "hooks"] {
            assert_eq!(config[format!("features.{k}")], false, "{k}");
        }
        assert_eq!(config["agents.enabled"], false);
        let servers = &config["mcp_servers"];
        assert_eq!(servers["forge"], serde_json::json!({ "enabled": false }));
        assert_eq!(servers["a.b"], serde_json::json!({ "enabled": false }));
        assert_eq!(servers["forge_page"]["required"], true);
        assert_eq!(servers["forge_page"]["args"][1], "--page");

        input.session = Some("thread-1".into());
        input.message = "and you?".into();
        p.play(turn_codex::start, &input);
        let resumed = p.call("thread/resume");
        assert_eq!(
            (&resumed["threadId"], &resumed["excludeTurns"]),
            (&"thread-1".into(), &true.into())
        );
        assert_eq!(resumed["sandbox"], "read-only");
    }

    #[test]
    fn one_answer_is_not_in_the_users_list() {
        let p = place("codex-once");
        let mut input = p.input("hi");
        input.mode = Mode::Once {
            system: "answer".into(),
            server: vec!["--summary".into(), "p".into()],
            reads: false,
        };
        p.play(turn_codex::start, &input);
        let opened = p.call("thread/start");
        assert_eq!(opened["ephemeral"], true);
        assert!(
            opened["developerInstructions"]
                .as_str()
                .unwrap()
                .starts_with("answer\n")
        );
        assert_eq!(p.call("turn/start")["effort"], "low");
    }

    #[test]
    fn it_does_not_run_when_it_is_not_sure_to_be_closed() {
        let mut p = place("codex-loose");
        p.env.insert("FAKE_LOOSE".into(), "dangerFullAccess".into());
        let (end, _) = p.play(turn_codex::start, &p.input("hi"));
        assert_eq!(failure(&end), "Codex did not accept to run read-only");
        assert!(p.call("turn/start").is_null());
        let p = place("codex-config").with("FAKE_CONFIG");
        let (end, _) = p.play(turn_codex::start, &p.input("hi"));
        assert_eq!(failure(&end), "bad config");
        assert!(p.call("thread/start").is_null());
    }

    #[test]
    fn what_got_through_ends_the_turn_and_what_was_refused_does_not() {
        let p = place("codex-alone");
        for part in ["SHELL", "APP"] {
            let (end, _) = p.play(turn_codex::start, &p.input(part));
            assert_eq!(failure(&end), ACTED_ALONE);
        }
        let (end, _) = p.play(turn_codex::start, &p.input("PATCH"));
        assert_eq!(end, TurnEnd::default());
        p.play(turn_codex::start, &p.input("ASKS"));
        let calls = p.calls();
        assert!(calls.iter().any(|c| c["result"]["decision"] == "decline"));
        assert!(calls.iter().any(|c| c["result"]["action"] == "decline"));
        assert!(calls.iter().any(|c| c["error"]["code"] == -32601));
    }

    #[test]
    fn it_stops_and_fails_as_it_says() {
        let p = place("codex-stops");
        let (turn, seen) = p.begin(turn_codex::start, &p.input("WAIT"));
        // its first words come after the number of the turn, which stopping it needs
        p.until(|_| seen.lock().unwrap().contains(&TurnEvent::Partial("hel".into())));
        turn.driver.stop();
        assert_eq!(finish(&turn), TurnEnd::default());
        let expected = serde_json::json!({ "threadId": "thread-1", "turnId": "turn-1" });
        assert_eq!(p.call("turn/interrupt"), expected);
        for (part, why) in [("BROKEN", "no quota"), ("EXPIRED", NOT_SIGNED_IN), ("GONE", "it broke")] {
            let (end, _) = p.play(turn_codex::start, &p.input(part));
            assert_eq!(failure(&end), why);
        }
    }

    #[test]
    fn no_sign_in_and_a_lost_conversation() {
        let p = place("codex-login").with("FAKE_LOGIN");
        let (end, _) = p.play(turn_codex::start, &p.input("hi"));
        assert_eq!(failure(&end), NOT_SIGNED_IN);
        let p = place("codex-lost").with("FAKE_LOST");
        let mut input = p.input("hi");
        input.session = Some("x".into());
        let (end, _) = p.play(turn_codex::start, &input);
        assert!(end.lost && failure(&end).contains("no rollout found"));
    }
}
