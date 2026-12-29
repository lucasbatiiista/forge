//! A project with an approved plan, a folder, and nobody real to build it. Everything is in a folder of the test.
#![allow(dead_code)]

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};

use forge_engine::{
    flow::{
        build,
        intents::{create_intent, get_intent, list_intents, start_stage},
        plan::propose_plan,
        prd::submit_doc,
        rounds::close_interview,
        split::decide_on,
        types::{Actor, ClosingRecord, DocKind, IntentView, UnitRecord},
        units::{read_closing, read_unit},
    },
    projects::settings,
    system::{self, Env},
};
use serde_json::{Value, json};

use super::build_tools::{install, plays, put};

pub const P: &str = "finannze";
pub const TEST: &str = "for t in *.test.sh; do sh ./$t || exit 1; done";
const PRD: &str = include_str!("prd.md");
const SPEC: &str = include_str!("spec.md");

pub fn ui() -> Actor {
    Actor::new("ui")
}
pub fn agent() -> Actor {
    Actor::new("claude-code")
}
pub fn commands() -> Value {
    json!({ "prepare": "", "test": TEST, "checks": [] })
}
/// `first` with everything that `more` says.
pub fn with(first: Value, more: &Value) -> Value {
    let mut first = first;
    let own = first.as_object_mut().expect("an object");
    own.extend(more.as_object().expect("an object").clone());
    first
}
pub fn unit(more: Value) -> Value {
    let title = format!("The {}", more["key"].as_str().expect("a key"));
    let all = json!({ "title": title, "description": "It is there.", "criteria": [], "repos": [], "depends_on": [] });
    with(all, &more)
}
/// The base, and the sum that needs it, with the criteria.
pub fn two() -> Value {
    json!([
        unit(json!({ "key": "base" })),
        unit(json!({ "key": "sum", "criteria": ["C1", "C2"], "depends_on": ["base"] })),
    ])
}
pub fn red() -> Value {
    json!({ "files": { "sum.test.sh": "grep -q 3 sum.txt" } })
}
pub fn base() -> Value {
    json!({ "files": { "base.txt": "base" } })
}
pub fn sum() -> Value {
    json!({ "files": { "sum.txt": "3" } })
}

/// The engine lets three constructions run at once, and the tests of a file run together.
struct Place;
static FREE: (Mutex<usize>, Condvar) = (Mutex::new(3), Condvar::new());
impl Place {
    fn take() -> Self {
        let free = FREE.0.lock().unwrap_or_else(|e| e.into_inner());
        *FREE.1.wait_while(free, |n| *n == 0).unwrap_or_else(|e| e.into_inner()) -= 1;
        Self
    }
}
impl Drop for Place {
    fn drop(&mut self) {
        *FREE.0.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        FREE.1.notify_one();
    }
}

pub struct Scene {
    pub root: PathBuf,
    pub home: PathBuf,
    /// The project's folder.
    pub repo: PathBuf,
    env: Env,
    keep: bool,
    _place: Place,
}
impl Drop for Scene {
    fn drop(&mut self) {
        if !self.keep && !std::thread::panicking() {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).expect("the folder");
    for f in fs::read_dir(from)
        .expect("the folder")
        .map(|f| f.expect("a file").path())
    {
        let to = to.join(f.file_name().expect("a name"));
        if f.is_dir() {
            copy(&f, &to);
        } else {
            fs::copy(&f, to).expect("the copy");
        }
    }
}

/// Runs `test` with only the stand-ins on the PATH; also what the engine starts from there sees nothing else.
pub fn scene(name: &str, test: impl FnOnce(&Scene)) {
    let root = std::env::temp_dir().join(format!("forge-build-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    copy(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../forge-engine/fixtures/home"),
        &root.join("home"),
    );
    let s = Scene::at(&root, false);
    fs::create_dir_all(&s.repo).expect("the folder");
    system::with_env(s.env.clone(), || {
        let review = json!({ "folder": s.repo, "review": { "spec": false } });
        settings::write(&s.home, P, &review, &[]).expect("the settings");
        test(&s);
    });
}
impl Scene {
    /// The one that is there: of another process, when `keep`.
    pub fn at(root: &Path, keep: bool) -> Self {
        let place = Place::take();
        Self {
            root: root.into(),
            home: root.join("home"),
            repo: root.join("app"),
            env: install(root, &[]),
            keep,
            _place: place,
        }
    }
    pub fn run<T>(&self, f: impl FnOnce() -> T) -> T {
        system::with_env(self.env.clone(), f)
    }
    pub fn plays(&self, plan: Value) {
        plays(&self.root, &plan);
    }
    pub fn git(&self, args: &[&str]) -> String {
        let mut c = Command::new("git");
        c.env_clear().envs(self.env.iter());
        let out = c.arg("-C").arg(&self.repo).args(args).output().expect("git");
        String::from_utf8_lossy(&out.stdout).trim().into()
    }
    pub fn write(&self, file: &str, text: &str) {
        put(&self.repo.join(file), text);
    }
    /// The repo has code, and the user is in the middle of something in a branch of theirs.
    pub fn code(&self) {
        self.git(&["init", "-q", "-b", "main"]);
        self.write("old.test.sh", "true");
        self.write("old.txt", "old");
        self.git(&["add", "-A"]);
        self.git(&["commit", "-qm", "init"]);
        self.git(&["switch", "-qc", "mine"]);
        self.write("draft.txt", "draft");
    }
    /// The user's own checkout: nothing of it can change.
    pub fn mine(&self) -> [String; 3] {
        [
            self.git(&["symbolic-ref", "HEAD"]),
            self.git(&["rev-parse", "HEAD"]),
            self.git(&["status", "--porcelain"]),
        ]
    }
    pub fn planned(&self, units: &Value) -> String {
        let (h, by) = (&*self.home, agent());
        let idea = json!({ "idea": "See the month", "profile": "feature", "type": "feat" });
        let r = create_intent(h, P, &idea, &ui(), None).expect("the intent").intent.name;
        let decide = |what: Value| decide_on(h, P, &r, &what, &ui()).expect("the decision");
        let begin = || start_stage(h, P, &r, &by).expect("the stage");
        begin();
        close_interview(h, P, &r, &by).expect("the interview");
        begin();
        submit_doc(h, P, &r, DocKind::Prd, &json!({ "text": PRD, "base": 0 }), &by).expect("the PRD");
        decide(json!({ "what": "prd", "version": 1 }));
        decide(json!({ "what": "level", "level": "auto" }));
        begin();
        let spec = json!({ "text": SPEC, "base": 0, "requirements": 1 });
        submit_doc(h, P, &r, DocKind::Spec, &spec, &by).expect("the Spec");
        decide(json!({ "what": "spec", "version": 1 }));
        begin();
        propose_plan(h, P, &r, &json!({ "units": units, "base": 0, "spec": 1 }), &by).expect("the plan");
        decide(json!({ "what": "plan", "version": 1 }));
        r
    }
    /// The one that is there.
    pub fn planned_one(&self) -> String {
        let all = list_intents(&self.home, P).expect("the intents");
        let last = all.into_iter().max_by(|a, b| a.name.cmp(&b.name));
        last.expect("an intent").name
    }
    pub fn intent(&self, r: &str) -> IntentView {
        get_intent(&self.home, P, r).expect("the intent")
    }
    pub fn unit(&self, r: &str, key: &str) -> UnitRecord {
        read_unit(&self.home, P, r, key).expect("the unit")
    }
    pub fn closing(&self, r: &str) -> ClosingRecord {
        read_closing(&self.home, P, r).expect("the closing")
    }
    /// Until it stops, for the user or for good.
    pub fn start(&self, r: &str, input: &Value) -> IntentView {
        build::start_build(&self.home, P, r, input, &ui())
            .expect("it starts")
            .wait();
        self.intent(r)
    }
    /// How many times each role was asked, in the order they were.
    pub fn roles(&self) -> Vec<String> {
        let text = fs::read_to_string(self.root.join("asked/roles")).unwrap_or_default();
        text.lines().map(Into::into).collect()
    }
    pub fn asked(&self, turn: &str) -> String {
        fs::read_to_string(self.root.join("asked").join(turn)).expect("the turn")
    }
}
pub fn until(what: impl Fn() -> bool) {
    let from = Instant::now();
    while !what() {
        assert!(from.elapsed() < Duration::from_secs(15), "it did not happen");
        std::thread::sleep(Duration::from_millis(20));
    }
}
