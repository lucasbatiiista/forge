//! A summary past its validity, the user's own agent as the AI model, and Forge's server in the agents, against a small
//! server of models and stand-ins for the agents' programs.
#![cfg(unix)]

use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use forge_engine::{
    clock,
    error::{Code, Result},
    llm::api,
    mcp,
    projects::{activity, project, settings, summary, summary_run as run, validity},
    system,
};
use serde_json::{Value, json};

const P: &str = "finannze";
const CLAUDE: &str = r#"#!/bin/sh
case "$1" in mcp)
  printf '%s\n' "$*" >> "$HOME/registered"
  [ -n "$FAKE_BROKEN" ] && { echo 'it does not work' >&2; exit 1; }
  case "$2" in add) echo '{"mcpServers":{"forge":{}}}' > "$HOME/.claude.json";; *) echo '{}' > "$HOME/.claude.json";; esac
  exit 0;;
esac
printf '%s\n' "$PWD" "$@" > "$HOME/args"
read -r line; printf '%s\n' "$line" > "$HOME/line"
say() { printf '%s\n' "$1"; }
if [ -n "$FAKE_LOGIN" ]; then say '{"type":"result","subtype":"success","is_error":true,"result":"Please run /login"}'; exit 0; fi
say '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__forge__read_activity","input":{}},{"type":"text","text":"Let me see."}]}}'
say '{"type":"assistant","message":{"content":[{"type":"text","text":"Here:\n{\"title\":\"Written again.\",\"summary\":\"All **new**.\"}"}]}}'
say '{"type":"result","subtype":"success","is_error":false}'
"#;

/// A model that answers when told to.
#[derive(Default)]
struct Model {
    asked: AtomicUsize,
    broken: AtomicBool,
    held: Mutex<bool>,
    told: Condvar,
}
impl Model {
    fn hold(&self, on: bool) {
        *self.held.lock().unwrap() = on;
        self.told.notify_all();
    }
    fn serve(self: &Arc<Self>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let me = self.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut from = BufReader::new(stream.try_clone().unwrap());
                let mut size = 0;
                loop {
                    let mut h = String::new();
                    if from.read_line(&mut h).unwrap() == 0 || h.trim().is_empty() {
                        break;
                    }
                    if let Some(n) = h.to_lowercase().strip_prefix("content-length:") {
                        size = n.trim().parse().unwrap();
                    }
                }
                from.read_exact(&mut vec![0; size]).unwrap();
                me.asked.fetch_add(1, Ordering::SeqCst);
                drop(me.told.wait_while(me.held.lock().unwrap(), |held| *held).unwrap());
                let says = json!({ "title": "Written again", "summary": "All **new**." }).to_string();
                let (status, body) = if me.broken.load(Ordering::SeqCst) {
                    (500, "down".to_string())
                } else {
                    (
                        200,
                        json!({ "choices": [{ "message": { "content": says } }] }).to_string(),
                    )
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} x\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        url
    }
}

struct Place {
    dir: tempfile::TempDir,
    env: BTreeMap<String, String>,
    model: Arc<Model>,
}
fn ago(hours: f64) -> String {
    let ms = clock::now().timestamp().as_millisecond() - (hours * 3_600_000.0) as i64;
    clock::iso_utc(jiff::Timestamp::from_millisecond(ms).unwrap())
}
fn place() -> Place {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("bin")).unwrap();
    let claude = root.join("bin/claude");
    // by another program: one that starts meanwhile would have it open for writing, and it could not run
    let made = std::process::Command::new("sh")
        .args(["-c", "printf '%s' \"$1\" > \"$2\"", "sh", CLAUDE])
        .arg(&claude)
        .status();
    assert!(made.unwrap().success());
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
    let env = [
        ("PATH", format!("{}:/usr/bin:/bin", root.join("bin").display())),
        ("HOME", root.display().to_string()),
        ("FORGE_CORE", "/opt/forge-core".into()),
        ("FORGE_KEYCHAIN_SERVICE", "forge-test".into()),
    ];
    let p = Place {
        env: env.map(|(k, v)| (k.to_string(), v)).into(),
        model: Arc::default(),
        dir,
    };
    fs::create_dir_all(p.home().join("projects").join(P)).unwrap();
    p.pulse(&format!("updated: \"{}\"", ago(30.0)));
    let url = p.model.serve();
    p.choose(&json!({ "provider": "local", "baseUrl": url, "model": "m" }));
    p
}
impl Place {
    fn home(&self) -> PathBuf {
        self.dir.path().join("home")
    }
    fn inside<T>(&self, f: impl FnOnce(&Path) -> T) -> T {
        system::with_env(Arc::new(self.env.clone()), || f(&self.home()))
    }
    fn pulse(&self, extra: &str) {
        let text = format!(
            "---\nschema: 1\nname: \"Finannze\"\nstatus: \"active\"\nheadline: \"Old one\"\n{extra}\nmachine: \"PC\"\n---\n\n## Summary\nOld text.\n"
        );
        fs::write(project::pulse_file(&self.home(), P).unwrap(), text).unwrap();
    }
    fn change(&self, v: &Value) {
        self.inside(|h| project::update(h, P, v, None)).unwrap();
    }
    fn choose(&self, v: &Value) {
        self.inside(|h| api::write(h, v, &["claude-code", "codex"])).unwrap();
    }
    fn state(&self) -> run::State {
        self.inside(|h| run::state(h, P, &run::seen(h, P)?)).unwrap()
    }
    fn refresh(&self) -> run::State {
        self.inside(|h| run::refresh(h, P, "en")).unwrap()
    }
    fn write(&self) -> Result<run::Written> {
        self.inside(|h| run::write(h, P, "en"))
    }
    fn settled(&self) {
        let from = Instant::now();
        while self.state().generating {
            assert!(from.elapsed() < Duration::from_secs(10), "still going on");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    fn asked(&self) -> usize {
        self.model.asked.load(Ordering::SeqCst)
    }
    fn events(&self) -> Vec<Value> {
        activity::read(&self.home(), P, 100, None)
    }
    fn failure(&self) -> Value {
        self.state().failure.map(|f| f["code"].clone()).unwrap_or_default()
    }
}

#[test]
fn two_hours_unless_set_and_a_projects_own_wins() {
    let p = place();
    let own = |v: Value| p.inside(|h| settings::write(h, P, &json!({ "summaryTtl": v }), &[]));
    let set = |v: Value| validity::write(&p.home(), &v);
    assert_eq!(validity::read(&p.home()), 120);
    p.pulse(&format!("summary_updated: \"{0}\"\nupdated: \"{0}\"", ago(3.0)));
    assert!(p.state().due);
    set(json!(240)).unwrap();
    assert!(!p.state().expired);
    own(json!(60)).unwrap();
    assert!(p.state().expired);
    own(json!(0)).unwrap(); // only when asked
    assert!(!p.state().expired && p.state().expires_at.is_none());
    own(Value::Null).unwrap();
    assert!(!p.state().expired);
    for bad in [json!(-1), json!(3), json!(1.5), json!(99_999), json!("60")] {
        assert!(set(bad).is_err());
    }
}

#[test]
fn when_it_is_due() {
    let p = place();
    p.change(&json!({ "deadline": "2030-01-01" }));
    assert!(p.state().due, "another change does not renew it");
    p.change(&json!({ "headline": "By an agent", "summary": "x" }));
    assert!(!p.state().expired);
    // a clock that is only a little ahead, then one that is wrong
    p.pulse(&format!("summary_updated: \"{}\"", ago(-1.0 / 60.0)));
    assert!(!p.state().expired);
    p.pulse(&format!("summary_updated: \"{}\"", ago(-1.0)));
    assert!(p.state().expired);
    p.change(&json!({ "status": "archived" }));
    assert!(!p.state().due);
    p.change(&json!({ "status": "active", "headline": "", "summary": "" }));
    assert!(!p.state().due, "nothing written yet");
    p.pulse(&format!("updated: \"{}\"", ago(30.0)));
    p.choose(&json!({ "baseUrl": "" }));
    assert!(p.state().expired && !p.state().due, "no model");
    assert_eq!(p.write().unwrap_err().code, Code::NotConfigured);
    assert_eq!(p.failure(), Value::Null, "nothing was tried");
}

#[test]
fn by_itself_once_however_many_ask_and_it_does_not_count_as_work() {
    let p = place();
    let events = p.events().len();
    p.model.hold(true);
    assert!(p.refresh().generating);
    p.refresh();
    let done = std::thread::scope(|s| {
        let by_hand = s.spawn(|| p.write());
        p.change(&json!({ "deadline": "2030-01-01" })); // meanwhile
        std::thread::sleep(Duration::from_millis(1100)); // the dates have no less than a second
        p.model.hold(false);
        by_hand.join().unwrap().unwrap()
    });
    assert_eq!((p.asked(), done.before.headline.as_str()), (1, "Old one"));
    let now = p.inside(|h| run::seen(h, P)).unwrap();
    assert_eq!(
        (now.headline.as_str(), now.summary.as_str()),
        ("Written again", "All **new**.")
    );
    assert_eq!(now.deadline.as_deref(), Some("2030-01-01"));
    assert_ne!(now.updated, now.summary_at);
    p.settled();
    assert!(!p.state().expired && p.state().failure.is_none());
    assert_eq!(p.events().len(), events + 1, "only the deadline");

    p.pulse(&format!("updated: \"{}\"", ago(30.0)));
    // by how many, and not by which is the newest: under WSL the clock may step back between two events
    let written = || p.events().iter().filter(|e| e["kind"] == "project.summary").count();
    let before = written();
    assert_eq!(p.write().unwrap().model, "m");
    assert_eq!(written(), before + 1);
    let now = p.inside(|h| run::seen(h, P)).unwrap();
    assert_eq!(now.updated, now.summary_at);
}

#[test]
fn a_project_is_never_read_half_written() {
    let p = place();
    let over = AtomicBool::new(false);
    std::thread::scope(|s| {
        s.spawn(|| {
            for n in 0..300 {
                p.change(&json!({ "headline": format!("Number {n}") }));
            }
            over.store(true, Ordering::SeqCst);
        });
        // who writes a summary reads it without waiting for a turn
        while !over.load(Ordering::SeqCst) {
            p.inside(|h| run::seen(h, P)).unwrap();
        }
    });
    let left = fs::read_dir(p.home().join("projects").join(P)).unwrap().flatten();
    assert!(
        left.into_iter()
            .all(|f| !f.file_name().to_string_lossy().ends_with(".tmp"))
    );
}

#[test]
fn a_failure_keeps_the_old_one_and_is_not_tried_again_and_again() {
    let p = place();
    p.model.broken.store(true, Ordering::SeqCst);
    p.refresh();
    p.settled();
    assert_eq!(p.inside(|h| run::seen(h, P)).unwrap().headline, "Old one");
    assert!(p.state().expired && !p.state().due);
    assert_eq!(p.failure(), "unreachable");
    let asked = p.asked();
    p.refresh();
    p.settled();
    assert_eq!(p.asked(), asked);
    run::forget_failures(&p.home());
    assert!(p.state().due, "another model may do it");
    p.model.broken.store(false, Ordering::SeqCst);
    p.write().unwrap();
    assert_eq!(p.failure(), Value::Null);
}

#[test]
fn the_users_agent_reads_only_the_project_and_keeps_nothing() {
    let mut p = place();
    p.choose(&json!({ "provider": "agent", "agent": "claude-code" }));
    let done = p.write().unwrap();
    assert_eq!(
        (done.text.headline.as_str(), done.model.as_str()),
        ("Written again", "Claude Code")
    );
    assert_eq!(done.used, ["read_activity"]);
    let said = fs::read_to_string(p.dir.path().join("args")).unwrap();
    let args: Vec<&str> = said.lines().collect();
    assert_eq!(Path::new(args[0]), p.home().join("local/agent").canonicalize().unwrap());
    assert!(args.contains(&"--no-session-persistence") && !args.contains(&"--add-dir"));
    assert!(said.contains("mcp__forge__repo_log") && said.contains(&format!("\"--summary\",\"{P}\"")));
    let line = fs::read_to_string(p.dir.path().join("line")).unwrap();
    assert!(line.contains("Project data:"));

    p.env.insert("FAKE_LOGIN".into(), "1".into());
    assert_eq!(p.write().unwrap_err().code, Code::NotSignedIn);
    assert_eq!(p.failure(), "not-signed-in");
    fs::remove_file(p.dir.path().join("bin/claude")).unwrap();
    assert_eq!(p.write().unwrap_err().code, Code::NotInstalled);
    assert!(p.state().agent_missing && !p.state().due);
}

#[test]
fn what_it_can_read_is_of_this_project() {
    let p = place();
    let read = |tool: &str, input: Value| p.inside(|h| summary::read(h, P, tool, &input));
    p.change(&json!({ "deadline": "2030-01-01" }));
    assert!(
        read("read_activity", json!({ "limit": "3" }))
            .unwrap()
            .contains("project.")
    );
    assert_eq!(
        read("read_activity", json!({ "since": "2999-01-01" })).unwrap(),
        "no events"
    );
    assert_eq!(read("read_task", json!({ "task": "x" })).unwrap(), "no such task");
    assert_eq!(read("repo_log", json!({ "repo": "x" })).unwrap(), "no such repo");
    assert_eq!(read("search_notes", json!({ "query": "x" })).unwrap(), "no matches");
    assert!(read("read_note", json!({ "path": "../../config.toml" })).is_err());
    assert_eq!(read("create_task", json!({})).unwrap_err().code, Code::NotFound);
}

#[test]
fn forge_in_the_agents() {
    let mut p = place();
    p.env.insert("FORGE_HOME".into(), "/a home".into());
    let one = |all: Vec<mcp::Outcome>| all.into_iter().find(|o| o.agent == "claude-code").unwrap();
    assert_eq!(one(p.inside(|_| mcp::status())).registered, Some(false));
    let all = p.inside(|_| mcp::install(None)).unwrap();
    assert!(
        all.iter()
            .filter(|o| o.agent != "claude-code")
            .all(|o| !o.found && o.ok)
    );
    assert_eq!(one(all).registered, Some(true));
    p.inside(|_| mcp::install(None)).unwrap(); // the old one goes first
    let ran = fs::read_to_string(p.dir.path().join("registered")).unwrap();
    let add = "mcp add -s user forge -e FORGE_HOME=/a home -- /opt/forge-core mcp";
    assert_eq!(ran, format!("{add}\nmcp remove -s user forge\n{add}\n"));
    assert_eq!(one(p.inside(|_| mcp::uninstall(None)).unwrap()).registered, Some(false));
    assert!(mcp::install(Some(&["nope".into()])).is_err());

    p.env.insert("FAKE_BROKEN".into(), "1".into());
    let failed = one(p.inside(|_| mcp::install(None)).unwrap());
    assert_eq!(
        (failed.ok, failed.message.as_deref()),
        (false, Some("it does not work"))
    );
    assert!(
        failed
            .manual
            .unwrap()
            .contains("/opt/forge-core mcp with the environment FORGE_HOME=/a home")
    );
    // settings that cannot be read are said as such
    fs::write(p.dir.path().join(".claude.json"), "{ // mine\n}").unwrap();
    assert_eq!(one(p.inside(|_| mcp::status())).registered, None);
}
