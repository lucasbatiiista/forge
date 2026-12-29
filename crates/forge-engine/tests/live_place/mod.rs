//! A machine of its own for the tests of the agents at work: a home, and stand-ins that play the part their message asks
//! for. They wait for a file the test makes, and never for a moment to pass.
#![allow(dead_code)]

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use forge_engine::{
    error::Result,
    flow::{
        intents, live, prd, rounds, split,
        types::{Actor, DocKind, IntentView, LiveItem, LiveState, LiveView},
    },
    projects::settings,
    system::{self, Env},
};
use serde_json::{Value, json};

pub const P: &str = "finannze";

/// `claude -p`: each call is a folder `call-N`, with its arguments, what it was told and its process.
pub const CLAUDE: &str = r#"#!/bin/sh
n=1; while ! mkdir "$ROOT/call-$n" 2>/dev/null; do n=$((n+1)); done
c="$ROOT/call-$n"
session="s-$n"; once=; before=
for a in "$@"; do
  printf '%s\0' "$a" >> "$c/args"
  [ "$before" = --resume ] && session=$a
  [ "$a" = --system-prompt ] && once=1
  before=$a
done
read -r line; printf '%s' "$line" > "$c/told"; echo $$ > "$c/pid"
m() { printf '%s\n' "{\"session_id\":\"$session\",$1}"; }
over() { m '"type":"result","subtype":"success","is_error":false,"result":"'"$1"'"'; read -r line; exit 0; }
# until the test says so, or it is asked to stop
wait_for() {
  # by another number: a command in the background has nothing at its input
  exec 3<&0; (read -r l; : > "$c/stopped") <&3 &
  while [ ! -e "$ROOT/$1" ] && [ ! -e "$c/stopped" ]; do sleep 0.02; done
}
case "$session" in gone) m '"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found"]'; exit 0;; esac
case "$line" in *KEY*) key=ANTHROPIC_API_KEY;; *) key=none;; esac
m '"type":"system","subtype":"init","apiKeySource":"'$key'"'
m '"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"'"$PWD"'/a/b.md"}}]}'
if [ -n "$once" ]; then
  found=$(cat "$ROOT/found" 2>/dev/null || echo 'no answer')
  [ "$found" = SLOW ] && { wait_for reviewed; found=; }
  m '"type":"assistant","message":{"content":[{"type":"text","text":"'"$found"'"}]}'
  over "$found"
fi
case "$line" in *CRASH*) echo boom >&2; exit 3;; esac
m '"type":"stream_event","event":{"type":"message_start"}'
m '"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hel"}}'
m '"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.161},"seven_day":{"utilization":0.68}}}'
case "$line" in
  *DEAF*) while :; do sleep 1; done;;
  *LOGIN*) m '"type":"result","subtype":"success","is_error":true,"result":"Please run /login"'; read -r line; exit 0;;
  *WAIT*) wait_for go;;
  *reviewed*|*'User decided'*) [ -e "$ROOT/hold" ] && { read -r on < "$ROOT/hold"; wait_for "${on:-go}"; };;
esac
m '"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}'
[ -e "$c/stopped" ] && { m '"type":"result","subtype":"success","is_error":false,"result":""'; exit 0; }
over hello
"#;

/// One test at a time: the agents at work are counted for the whole process.
static ONE: Mutex<()> = Mutex::new(());

pub struct Place {
    pub root: PathBuf,
    pub home: PathBuf,
    pub env: Env,
    _one: MutexGuard<'static, ()>,
}
impl Drop for Place {
    fn drop(&mut self) {
        let from = Instant::now();
        while forge_engine::work::is_going() && from.elapsed() < Duration::from_secs(10) {
            for i in intents::list_intents(&self.home, P).unwrap_or_default() {
                let _ = live::stop_live(&self.home, P, &i.name);
                forge_engine::flow::terminal::end_terminal_of(&self.home, P, &i.name);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

pub fn until(what: &str, is: impl Fn() -> bool) {
    let from = Instant::now();
    while !is() {
        assert!(from.elapsed() < Duration::from_secs(20), "never: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}
pub fn is_alive(pid: u32) -> bool {
    system::is_alive(pid)
}
fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap().flatten() {
        let there = to.join(e.file_name());
        if e.path().is_dir() {
            copy(&e.path(), &there);
        } else {
            fs::copy(e.path(), there).unwrap();
        }
    }
}

/// With Claude Code installed, and no other agent. `f` runs with that machine's variables.
pub fn with_place(name: &str, f: impl FnOnce(&Place)) {
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("forge-live-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("bin")).unwrap();
    let root = root.canonicalize().unwrap();
    let home = root.join("home");
    copy(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../forge-engine/fixtures/home"),
        &home,
    );
    let text = |p: &Path| p.display().to_string();
    let env = [
        ("PATH", format!("{}:/usr/bin:/bin", text(&root.join("bin")))),
        ("HOME", text(&root)),
        ("ROOT", text(&root)),
        ("CLAUDECODE", "1".into()),
        ("FORGE_CORE", text(&root.join("bin/engine"))),
        ("FORGE_HOME", text(&home)),
    ];
    let env: Env = std::sync::Arc::new(env.map(|(k, v)| (k.to_string(), v)).into());
    let place = Place {
        root,
        home,
        env: env.clone(),
        _one,
    };
    place.program("claude", CLAUDE);
    place.file(".claude.json", r#"{"mcpServers":{"forge":{}}}"#);
    system::with_env(env, || {
        settings::write(&place.home, P, &json!({ "folder": place.root }), &[]).unwrap();
        f(&place);
    });
}

pub fn ui() -> Actor {
    Actor::new("ui")
}
pub fn agent() -> Actor {
    Actor::new("claude-code")
}

pub const PRD: &str = "# Requirements\n\n## 1. Problem\n\nA problem.\n\n## 2. Who\n\nPeople.\n\n## 3. Goals\n\nGoals.\n\n## 4. Requirements\n\n- **R1 · Need 1**\n  - **C1** · It does 1\n- **R2 · Need 2**\n  - **C2** · It does 2\n\n## 5. Out\n\nNothing else.\n\n## 6. Risks\n\nNone known.\n\n## 7. Assumptions\n\n- **A1** · It holds\n";
pub const SPEC: &str = "# Spec\n\n## 1. Section 1\n\nText 1.\n\n## 2. Section 2\n\nText 2.\n\n## 3. Section 3\n\nText 3.\n\n## 4. Section 4\n\nText 4.\n\n## 5. Section 5\n\nText 5.\n\n## 6. Section 6\n\n- **C1** · tested in 1\n- **C2** · tested in 2\n\n## 7. Section 7\n\nText 7.\n\n## 8. Section 8\n\nText 8.\n";

/// One call of the stand-in.
pub struct Call {
    pub args: Vec<String>,
    pub text: String,
    pub pid: u32,
}
impl Call {
    pub fn after(&self, flag: &str) -> &str {
        let at = self.args.iter().position(|a| a == flag);
        at.and_then(|n| self.args.get(n + 1)).map_or("", |a| a)
    }
}

impl Place {
    pub fn file(&self, name: &str, text: &str) {
        fs::write(self.root.join(name), text).unwrap();
    }
    pub fn no_file(&self, name: &str) {
        let _ = fs::remove_file(self.root.join(name));
    }
    pub fn program(&self, name: &str, script: &str) {
        let file = self.root.join("bin").join(name);
        // by another program: one of ours that starts meanwhile would have it open for writing, and it could not run
        let wrote = std::process::Command::new("sh")
            .args(["-c", "printf '%s' \"$1\" > \"$2\"", "sh", script])
            .arg(&file)
            .status();
        assert!(wrote.unwrap().success());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    pub fn calls(&self) -> Vec<Call> {
        let read = |n: usize| {
            let at = self.root.join(format!("call-{n}"));
            let pid = fs::read_to_string(at.join("pid")).ok()?.trim().parse().ok()?;
            let told: Value = serde_json::from_str(&fs::read_to_string(at.join("told")).ok()?).ok()?;
            let args = fs::read_to_string(at.join("args")).ok()?;
            Some(Call {
                args: args.split_terminator('\0').map(String::from).collect(),
                text: told["message"]["content"].as_str().unwrap_or_default().into(),
                pid,
            })
        };
        (1..).map_while(read).collect()
    }
    pub fn create(&self) -> String {
        let made = intents::create_intent(&self.home, P, &json!({ "idea": "An idea" }), &ui(), None);
        made.unwrap().intent.name
    }
    pub fn intent(&self, r: &str) -> IntentView {
        intents::get_intent(&self.home, P, r).unwrap()
    }
    pub fn start(&self, r: &str, input: Value) -> Result<LiveView> {
        live::start_live(&self.home, P, r, &input)
    }
    pub fn view(&self, r: &str) -> LiveView {
        live::live_view(&self.home, P, r).unwrap()
    }
    /// Until the last of the turns that follow one another.
    pub fn rest(&self, r: &str) -> LiveView {
        until("it rests", || {
            !matches!(self.view(r).state, LiveState::Running | LiveState::Stopping)
        });
        self.view(r)
    }
    pub fn items(&self, r: &str) -> Vec<LiveItem> {
        live::live_items(&self.home, P, r)
    }
    pub fn texts(&self, r: &str, kind: &str) -> Vec<String> {
        let all = self.items(r).into_iter().filter(|x| x.item.kind == kind);
        all.map(|x| x.item.text).collect()
    }
    /// What the user does in the app.
    pub fn decide(&self, r: &str, what: Value) -> Result<IntentView> {
        live::and_go_on(&self.home, P, r, || split::decide_on(&self.home, P, r, &what, &ui()))
    }
    pub fn answer(&self, r: &str, what: Value) -> Result<IntentView> {
        live::and_go_on(&self.home, P, r, || {
            rounds::answer_questions(&self.home, P, r, &what, &ui())
        })
    }
    // what the agent does in its turn
    pub fn begin(&self, r: &str) {
        intents::start_stage(&self.home, P, r, &agent()).unwrap();
    }
    pub fn propose(&self, r: &str) {
        self.begin(r);
        let what = json!({ "profile": "feature", "type": "feat", "reason": "x", "large": true });
        intents::propose_profile(&self.home, P, r, &what, &agent()).unwrap();
    }
    pub fn ask(&self, r: &str, questions: &[&str]) {
        let all: Vec<_> = questions
            .iter()
            .map(|q| json!({ "text": q, "recommended": "a" }))
            .collect();
        rounds::ask_questions(&self.home, P, r, &json!(all), &agent()).unwrap();
    }
    pub fn submit(&self, r: &str, kind: DocKind, text: &str, base: i64) {
        let what = json!({ "text": text, "base": base, "requirements": 1 });
        prd::submit_doc(&self.home, P, r, kind, &what, &agent()).unwrap();
    }
}
