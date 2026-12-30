//! The screens over the real engine, on a home of their own, drawn in memory. With FORGE_DUMP=<folder> what they show is
//! written there as text, to be looked at.

use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use forge_protocol::{client::Client, keeper::Way, place};
use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};
use serde_json::{Value, json};
use tokio::{sync::mpsc::UnboundedReceiver, task::LocalSet, time::timeout};

use super::{
    App, Wish,
    run::{Driver, News},
};
use crate::{
    catalogue::Catalogue,
    lang::{self, Lang},
};

// its agent is a script of a shell
#[cfg(unix)]
mod intents;
mod notes;
// it takes the permission to read away
#[cfg(unix)]
mod unread;

struct Engine(Child);
impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Demo {
    home: tempfile::TempDir,
    /// Where the user's own code would be: never inside the home.
    #[cfg_attr(windows, expect(dead_code, reason = "only the intents work in it"))]
    code: tempfile::TempDir,
    app: App,
    driver: Driver,
    news: UnboundedReceiver<News>,
    client: Client,
    terminal: Terminal<TestBackend>,
    /// What was drawn last. The backend's own copy keeps what was under the second half of a wide letter, which no
    /// terminal does.
    drawn: Buffer,
    quits: bool,
    /// What the user's editor adds to a text.
    editor: &'static str,
    _engine: Engine,
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap().flatten() {
        let (from, to) = (e.path(), to.join(e.file_name()));
        if from.is_dir() {
            copy(&from, &to)
        } else {
            fs::copy(&from, &to).map(|_| ()).unwrap()
        }
    }
}

fn core() -> PathBuf {
    let me = env::current_exe().unwrap();
    let name = format!("forge-core{}", env::consts::EXE_SUFFIX);
    let found = me.ancestors().skip(1).map(|dir| dir.join(&name)).find(|p| p.is_file());
    found.expect("first: cargo build -p forge-core")
}

/// Programs that only write that they were called. The agents, and what reads GitHub and GitLab, are never the user's.
const STAND_INS: [&str; 7] = ["claude", "codex", "agy", "opencode", "gemini", "gh", "glab"];

/// What the programs of the engine get: the engine takes it from who asks, so both that ask here have it.
fn environment(home: &Path) -> BTreeMap<String, String> {
    let bin = home.join("bin");
    let no_user = home.join("no-user");
    fs::create_dir_all(&bin).unwrap();
    for name in STAND_INS {
        stand_in(home, name, "exit 1");
    }
    let of = |p: &Path| p.to_string_lossy().into_owned();
    let mut env = BTreeMap::new();
    env.insert("PATH".into(), format!("{}:/usr/bin:/bin", of(&bin)));
    env.insert("HOME".into(), of(&no_user));
    env.insert("FORGE_HOME".into(), of(home));
    env.insert("FORGE_LANG".into(), "en".into());
    env
}
fn stand_in(home: &Path, name: &str, script: &str) {
    let file = home.join("bin").join(name);
    let log = home.join("called.log");
    fs::write(
        &file,
        format!("#!/bin/sh\necho \"{name} $*\" >> '{}'\n{script}\n", log.display()),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

impl Demo {
    async fn new(width: u16, height: u16) -> Self {
        let home = tempfile::tempdir().unwrap();
        let env = environment(home.path());
        copy(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("../forge-engine/fixtures/home"),
            home.path(),
        );
        let mut engine = Command::new(core());
        engine.args(["serve", "--home"]).arg(home.path());
        engine.env_clear().envs(&env);
        engine.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let engine = Engine(engine.spawn().unwrap());
        let mut found = None;
        for _ in 0..200 {
            if place::read(home.path()).is_some() {
                found = Client::connect_with(home.path(), "test", env.clone()).await.ok();
                if found.is_some() {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let client = found.expect("the engine");
        let catalogue = Catalogue::read(&client.call("commands", json!({})).await.unwrap()).unwrap();
        let (driver, news) = Driver::new(Way::Home(home.path().into()), Some(env));
        let mut demo = Self {
            home,
            code: tempfile::tempdir().unwrap(),
            app: App::new(catalogue),
            driver,
            news,
            client,
            terminal: Terminal::new(TestBackend::new(width, height)).unwrap(),
            drawn: Buffer::default(),
            quits: false,
            editor: "",
            _engine: engine,
        };
        demo.rest().await;
        demo
    }

    /// Until nothing is waited for.
    async fn rest(&mut self) {
        loop {
            self.drawn = self.terminal.draw(|f| self.app.draw(f)).unwrap().buffer.clone();
            for wish in self.app.wishes() {
                match wish {
                    Wish::Ask {
                        action,
                        input,
                        out,
                        then,
                    } => self.driver.ask(action, input, out, then),
                    Wish::Edit { text, then } => self.app.edited(then, format!("{text}{}", self.editor)),
                    Wish::Follow(what) => self.driver.follow(what),
                    Wish::Quit => self.quits = true,
                    Wish::Suspend | Wish::Redraw | Wish::Machine(_) => {}
                }
            }
            if !self.driver.is_waiting() {
                break;
            }
            // each answer is drawn, as in the program
            let news = timeout(Duration::from_secs(20), self.news.recv())
                .await
                .expect("an answer");
            self.driver.tell(&mut self.app, news.unwrap());
        }
        self.drawn = self.terminal.draw(|f| self.app.draw(f)).unwrap().buffer.clone();
    }

    /// Until it shows, though nobody presses a key: what comes by itself, and what the program looks at when it is time.
    #[cfg(unix)]
    async fn until(&mut self, text: &str) {
        let end = std::time::Instant::now() + Duration::from_secs(30);
        self.rest().await;
        while !self.shows().contains(text) {
            assert!(std::time::Instant::now() < end, "never “{text}” in:\n{}", self.shows());
            self.pump().await;
        }
    }
    /// One thing that comes, or one look.
    #[cfg(unix)]
    async fn pump(&mut self) {
        let wait = self
            .app
            .next_look()
            .map(|at| at.saturating_duration_since(std::time::Instant::now()));
        let wait = wait
            .unwrap_or(Duration::from_millis(200))
            .min(Duration::from_millis(200));
        match timeout(wait, self.news.recv()).await {
            Ok(news) => self.driver.tell(&mut self.app, news.unwrap()),
            Err(_) if self.app.next_look().is_some_and(|at| at <= std::time::Instant::now()) => self.app.look(),
            Err(_) => return,
        }
        self.rest().await;
    }

    async fn call(&self, action: &str, input: Value) -> Value {
        self.client
            .call(action, input)
            .await
            .unwrap_or_else(|e| panic!("{action}: {}", e.message))
    }

    /// `n`, `Enter`, `Ctrl+s`: one after the other.
    async fn press(&mut self, keys: &str) {
        for key in keys.split(' ') {
            self.app.key(&key_of(key));
            self.rest().await;
        }
    }
    async fn write(&mut self, text: &str) {
        for c in text.chars() {
            self.app.key(&KeyEvent::from(KeyCode::Char(c)));
        }
        self.rest().await;
    }

    fn shows(&self) -> String {
        let buffer = &self.drawn;
        let width = buffer.area.width as usize;
        let mut out = String::new();
        for line in buffer.content().chunks(width) {
            let mut skip = 0;
            let mut text = String::new();
            for cell in line {
                if skip > 0 {
                    skip -= 1;
                    continue;
                }
                skip = crate::text::width(cell.symbol()).saturating_sub(1);
                text += cell.symbol();
            }
            out += text.trim_end();
            out.push('\n');
        }
        out
    }
    fn has(&self, text: &str) {
        assert!(self.shows().contains(text), "no “{text}” in:\n{}", self.shows());
    }
    fn has_not(&self, text: &str) {
        assert!(!self.shows().contains(text), "“{text}” in:\n{}", self.shows());
    }
    fn dump(&self, name: &str) {
        if let Ok(dir) = env::var("FORGE_DUMP") {
            let size = self.drawn.area;
            fs::write(format!("{dir}/{name}-{}x{}.txt", size.width, size.height), self.shows()).unwrap();
        }
    }
    async fn size(&mut self, width: u16, height: u16) {
        self.terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
        self.rest().await;
    }

    /// Tasks and notes of all kinds.
    async fn fill(&mut self) {
        let today = crate::text::now().date();
        let in_days = |n: i64| today.checked_add(jiff::Span::new().days(n)).unwrap().to_string();
        let tasks = [
            json!({ "project": "acme-portal", "title": "Answer the comments on MR !212", "column": "doing", "priority": "high",
                "due": in_days(1), "labels": ["review", "login"],
                "body": "The reviewer asked for **three** changes:\n\n- [x] rename `token`\n- [ ] cover the expired session\n- [ ] say in the docs what the flag does\n\n> Keep the old flow until March.\n\n```rust\nfn main() {}\n```" }),
            json!({ "project": "acme-portal", "title": "Remove the legacy SSO flag", "column": "todo", "due": in_days(-3) }),
            json!({ "project": "acme-portal", "title": "Write the release notes", "column": "todo", "priority": "low", "due": in_days(9) }),
            json!({ "project": "finannze", "title": "Importação de extratos: validar acentuação e números 日本語", "column": "doing" }),
            json!({ "project": "finannze", "title": "", "column": "", "body": "an idea without a title" }),
            json!({ "project": "_general", "title": "Buy a new keyboard", "column": "", "priority": "medium" }),
            json!({ "project": "finannze", "title": "Slice 1", "column": "done" }),
        ];
        let mut first = String::new();
        for t in tasks {
            let made = self.call("task.create", t).await;
            if first.is_empty() {
                first = made["id"].as_str().unwrap().into();
            }
        }
        for body in [
            "The session one is harder than it looks.",
            "Done with `token`.\n\nThe docs are next.",
        ] {
            self.call(
                "comment.add",
                json!({ "project": "acme-portal", "task": first, "body": body }),
            )
            .await;
        }
        for (project, path, body) in [
            (
                "acme-portal",
                "Meetings/Kickoff.md",
                "## Who\n\n- Ana\n- Rui\n\n| what | when |\n| --- | --- |\n| login | March |\n",
            ),
            ("acme-portal", "Meetings/Weekly.md", "Nothing new."),
            (
                "acme-portal",
                "Decisions.md",
                "We keep the **old** flow until March.\n\n1. first\n2. second\n",
            ),
            ("_general", "Ideias.md", "Uma lista de coisas para ler."),
        ] {
            self.call("note.create", json!({ "project": project, "path": path, "body": body }))
                .await;
        }
        self.app.cx.reload();
        self.rest().await;
    }
}

fn key_of(name: &str) -> KeyEvent {
    let plain = |c| KeyEvent::from(c);
    if let Some(c) = name.strip_prefix("Ctrl+") {
        return KeyEvent::new(key_of(c).code, KeyModifiers::CONTROL);
    }
    if let Some(c) = name.strip_prefix("Alt+") {
        return KeyEvent::new(KeyCode::Char(c.chars().next().unwrap()), KeyModifiers::ALT);
    }
    match name {
        "Enter" => plain(KeyCode::Enter),
        "Esc" => plain(KeyCode::Esc),
        "Tab" => plain(KeyCode::Tab),
        "Up" => plain(KeyCode::Up),
        "Down" => plain(KeyCode::Down),
        "Right" => plain(KeyCode::Right),
        "Left" => plain(KeyCode::Left),
        "End" => plain(KeyCode::End),
        "F5" => plain(KeyCode::F(5)),
        "Backspace" => plain(KeyCode::Backspace),
        "ShiftDown" => KeyEvent::new(KeyCode::Down, KeyModifiers::SHIFT),
        c => plain(KeyCode::Char(c.chars().next().unwrap())),
    }
}

/// Runs a test on the loop the program has.
fn with<F: Future<Output = ()>>(test: impl FnOnce() -> F) {
    let loops = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    LocalSet::new().block_on(&loops, test());
}

const SIZES: [(u16, u16); 8] = [
    (80, 24),
    (120, 40),
    (60, 18),
    (200, 60),
    (96, 20),
    (40, 10),
    (41, 11),
    (20, 5),
];

#[test]
fn every_screen_reads_well_at_every_size() {
    with(|| async {
        let mut d = Demo::new(120, 40).await;
        d.fill().await;
        for language in [Lang::En, Lang::Pt] {
            lang::choose(language);
            let l = if language == Lang::En { "en" } else { "pt" };
            for (name, keys) in [
                ("overview", "1"),
                ("projects", "2"),
                ("project", "2 Enter"),
                ("project-status", "2 s"),
                ("project-new", "2 n"),
                ("project-edit", "2 e"),
                ("tasks", "3"),
                ("task", "3 Enter"),
                ("task-new", "3 n"),
                ("task-edit", "3 e"),
                ("task-filter", "3 f"),
                ("task-scope", "3 b"),
                ("task-comment", "3 c"),
                ("notes", "5 Down Enter"),
                ("note", "5 Enter"),
                ("note-write", "5 e"),
                ("note-new", "5 n"),
                ("settings", "6"),
                ("area", "a"),
                ("palette", ":"),
                ("help", "?"),
            ] {
                d.size(120, 40).await;
                d.press("Esc Esc Esc 1").await;
                d.press(keys).await;
                if name.starts_with("note") && name != "note-new" {
                    d.press("Esc 4 / D e c i s i o n s Enter Esc").await;
                    if name != "notes" {
                        d.press(if name == "note" { "Enter" } else { "e" }).await;
                    }
                }
                for (w, h) in SIZES {
                    d.size(w, h).await;
                    d.dump(&format!("{l}-{name}"));
                    assert!(!d.shows().chars().any(|c| c.is_control() && c != '\n'));
                }
            }
            d.press("Esc Esc Esc").await;
        }
    });
}

#[test]
fn a_task_from_its_creation_to_the_trash_and_back() {
    with(|| async {
        let mut d = Demo::new(120, 30).await;
        d.press("3 n").await;
        d.write("Ação nova").await;
        d.press("Ctrl+s").await;
        d.has("Ação nova");
        let tasks = d.home.path().join("projects");
        let mut found = String::new();
        read_all(&tasks, &mut found);
        assert!(found.contains("Ação nova"), "it is not in the files");

        d.press("Esc x").await;
        d.has("“Ação nova”: Done");
        d.press("u").await;
        d.has("Undone.");
        d.has("Ação nova");
        d.press("c").await;
        d.write("first").await;
        d.press("Enter").await;
        d.write("second").await;
        d.press("Ctrl+s").await;
        d.has("Comments 1");
        d.has("second");
        d.press("D").await;
        d.has("Deleted “Ação nova”");
        d.press("u").await;
        d.has("Ação nova");
        d.has("Comments 1");
        d.press("D r").await;
        d.has("Bring back from the trash");
        d.press("Enter").await;
        d.has("It is back.");
        d.has("Ação nova");
        d.press("p Up Up Up Enter").await;
        d.has("High");
    });
}

fn read_all(dir: &Path, out: &mut String) {
    for e in fs::read_dir(dir).unwrap().flatten() {
        if e.path().is_dir() {
            read_all(&e.path(), out);
        } else {
            *out += &fs::read_to_string(e.path()).unwrap_or_default();
        }
    }
}

#[test]
fn nothing_typed_is_lost() {
    with(|| async {
        let mut d = Demo::new(100, 30).await;
        d.fill().await;
        // leaving a form with something in it asks first
        d.press("3 n").await;
        d.write("half").await;
        d.press("Esc").await;
        d.has("What you typed is not saved");
        d.press("Enter").await;
        d.has("half");
        d.press("Ctrl+c").await;
        assert!(!d.quits);
        d.press("Esc").await;
        d.has("half");
        d.press("Ctrl+c Ctrl+c").await;
        assert!(d.quits, "the second one means it");
        d.quits = false;
        d.press("Esc Esc Down Enter").await;
        d.has_not("half");

        // what is refused stays in the form
        d.press("n").await;
        d.write("bad date").await;
        d.press("Tab Tab Tab Tab").await;
        d.write("someday").await;
        d.press("Ctrl+s").await;
        d.has("bad date");
        d.has("someday");
        d.press("Esc Down Enter").await;

        // a change made elsewhere moves neither the cursor nor what is typed
        d.press("n").await;
        d.write("typing").await;
        d.call(
            "task.create",
            json!({ "project": "acme-portal", "title": "From elsewhere", "column": "doing" }),
        )
        .await;
        d.app.cx.reload();
        d.rest().await;
        d.write(" more").await;
        d.has("typing more");
        d.press("Esc Down Enter").await;
        d.has("From elsewhere");
    });
}

#[test]
fn a_task_changed_elsewhere_is_not_written_over() {
    with(|| async {
        let mut d = Demo::new(100, 30).await;
        let made = d
            .call(
                "task.create",
                json!({ "project": "acme-portal", "title": "One", "column": "doing", "body": "old" }),
            )
            .await;
        d.app.cx.reload();
        d.rest().await;
        let theirs = json!({ "project": "acme-portal", "task": made["id"], "body": "theirs" });
        let body = async |d: &Demo| {
            let v = d.call("task.list", json!({ "project": "acme-portal" })).await;
            v["tasks"][0]["body"].as_str().unwrap().to_string()
        };
        d.press("3 e Tab Tab Tab Tab Tab").await;
        d.write("mine ").await;
        d.call("task.update", theirs.clone()).await;
        d.press("Ctrl+s").await;
        d.has("It changed elsewhere meanwhile");
        d.press("Down Down Enter").await; // load the other
        d.has("theirs");
        assert_eq!(body(&d).await, "theirs");
        d.press("Alt+u").await;
        d.has("mine old");
        // written on what is there now: it goes
        d.press("Ctrl+s").await;
        assert_eq!(body(&d).await, "mine old");
        d.press("3 e Tab Tab Tab Tab Tab").await;
        d.write("again ").await;
        d.call("task.update", theirs).await;
        d.press("Ctrl+s Down Enter").await; // keep mine
        assert_eq!(body(&d).await, "again mine old");
    });
}

#[test]
fn a_note_is_written_and_read() {
    with(|| async {
        let mut d = Demo::new(100, 30).await;
        d.press("5 n").await;
        d.write("Notes on it").await;
        d.press("Tab Tab").await;
        d.write("ideas/2027").await;
        d.press("Ctrl+s").await;
        d.has("saved");
        d.write("# Head").await;
        d.has("not saved");
        d.press("Ctrl+s").await;
        d.has("saved");
        d.has_not("not saved");
        d.press("Esc").await;
        d.has("ideas/2027/notes-on-it.md");
        let (scope, path) = ("acme-portal", "ideas/2027/notes-on-it.md");
        let get = json!({ "project": scope, "path": path });
        assert_eq!(d.call("note.get", get.clone()).await["body"], "# Head");

        // opened and saved without a change, it is the same
        let odd = "a\ttab  \n\n  - x\n\n\n* y\u{a0}\n";
        d.call("note.save", json!({ "project": scope, "path": path, "body": odd }))
            .await;
        let file = d.home.path().join("projects/acme-portal/notes").join(path);
        let before = fs::read(&file).unwrap();
        d.app.cx.reload();
        d.rest().await;
        d.press("e Ctrl+s Esc").await;
        assert_eq!(fs::read(&file).unwrap(), before);
        // and through the editor of the user
        d.press("e Ctrl+e").await;
        d.has_not("not saved");
        d.editor = "from the editor";
        d.press("Ctrl+e").await;
        d.has("from the editor");
        d.press("Ctrl+s Esc").await;
        assert_eq!(
            d.call("note.get", get.clone()).await["body"],
            format!("{odd}from the editor")
        );

        // changed elsewhere meanwhile
        d.press("e").await;
        d.write("mine ").await;
        d.call("note.save", json!({ "project": scope, "path": path, "body": "theirs" }))
            .await;
        d.press("Ctrl+s").await;
        d.has("It changed elsewhere meanwhile");
        d.press("Enter").await;
        d.has("mine a");
        assert_eq!(d.call("note.get", get.clone()).await["body"], "theirs");
        d.press("Ctrl+s Down Enter Esc").await;
        assert!(
            d.call("note.get", get).await["body"]
                .as_str()
                .unwrap()
                .starts_with("mine a")
        );

        d.press("R").await;
        d.write("!").await;
        d.press("Enter").await;
        d.has("Now it is “Notes on it!”");
        d.press("m Down").await;
        d.press("Down Backspace").await;
        d.press("Esc").await;
    });
}

#[test]
fn a_note_moves_goes_and_comes_back() {
    with(|| async {
        let mut d = Demo::new(110, 30).await;
        d.fill().await;
        d.press("5 / W e e k l y Enter").await;
        d.has("Nothing new.");
        d.press("Esc").await;
        d.has("Meetings/weekly.md");
        d.press("D").await;
        d.has("Deleted “Weekly”");
        d.press("u").await;
        d.has("Undone.");
        d.press("/").await;
        d.write("nothing new").await;
        d.press("Enter").await;
        d.has("Weekly");
        // to another project
        d.press("Esc m Right Ctrl+s").await;
        d.has("Moved.");
        d.has("Weekly");
        let here = d.call("note.list", json!({ "project": "acme-portal" })).await;
        assert!(!here.to_string().contains("weekly"));
    });
}

#[test]
fn the_text_of_a_file_commands_nothing() {
    with(|| async {
        let mut d = Demo::new(100, 40).await;
        let bad = "\x1b]0;owned\x07\x1b[2J\x1b[31mred\u{202e}\r\u{9b}5m";
        let task = d.home.path().join("projects/acme-portal/tasks");
        let made = d
            .call(
                "task.create",
                json!({ "project": "acme-portal", "title": "Bad", "column": "doing", "body": "x" }),
            )
            .await;
        let file = fs::read_dir(&task)
            .unwrap()
            .flatten()
            .find(|e| e.path().extension().is_some_and(|x| x == "md"));
        let file = file.expect("the task's file").path();
        let text = fs::read_to_string(&file).unwrap();
        fs::write(&file, format!("{text}\n{bad} body\n- {bad}\n```\n{bad}\n```\n")).unwrap();
        let notes = d.home.path().join("projects/acme-portal/notes");
        fs::create_dir_all(&notes).unwrap();
        fs::write(notes.join("Bad.md"), format!("# {bad}\n\n{bad} | {bad}\n")).unwrap();
        assert!(made["id"].is_string());
        d.app.cx.reload();
        d.rest().await;
        for keys in ["3 Enter", "3 Esc e", "Esc", "1", "5 Down Enter", "5 e"] {
            d.press(keys).await;
            let shown = d.shows();
            assert!(!shown.chars().any(|c| c.is_control() && c != '\n'), "{shown}");
            assert!(!shown.contains('\u{202e}') && !shown.contains('\u{9b}'));
        }
    });
}

#[test]
fn every_action_has_a_form() {
    with(|| async {
        let mut d = Demo::new(100, 30).await;
        d.fill().await;
        d.press("3 :").await;
        d.write("machine save").await;
        d.press("Enter").await;
        d.has("Change this machine");
        d.write("the tests'").await;
        d.press("Ctrl+s").await;
        assert_eq!(d.call("machine.get", json!({})).await["name"], "the tests'");
        // the answer of one that reads is shown
        d.press(":").await;
        d.write("project settings").await;
        d.press("Enter").await;
        d.press("Ctrl+s").await;
        d.has("repos");
        d.press("Esc").await;
        // each one opens, and nothing breaks
        let n = d.app.cx.catalogue.0.iter().filter(|a| a.not.is_none()).count();
        for i in 0..n {
            let quick = ["list", "get", "status"];
            d.press(":").await;
            for _ in 0..i {
                d.app.key(&key_of("Down"));
            }
            let a = d
                .app
                .cx
                .catalogue
                .0
                .iter()
                .filter(|a| a.not.is_none())
                .nth(i)
                .unwrap()
                .clone();
            // one without fields starts at once: only what reads
            if a.input.is_empty() && !a.file && !quick.iter().any(|q| a.id.ends_with(q)) {
                d.press("Esc").await;
                continue;
            }
            if a.input.is_empty() && !a.file && a.id.starts_with("agent") {
                d.press("Esc").await;
                continue;
            }
            d.press("Enter").await;
            assert!(!d.app.layers.is_empty(), "{}", a.id);
            d.press("Esc").await;
            assert!(d.app.layers.is_empty(), "{}", a.id);
        }
    });
}

#[test]
fn the_mouse_does_what_the_keys_do() {
    with(|| async {
        let mut d = Demo::new(120, 30).await;
        d.fill().await;
        let click = async |d: &mut Demo, text: &str| {
            let shown = d.shows();
            let (y, l) = shown
                .lines()
                .enumerate()
                .find(|(_, l)| l.contains(text))
                .unwrap_or_else(|| panic!("{text}:\n{shown}"));
            let x = crate::text::width(&l[..l.find(text).unwrap()]) + 5;
            let (column, row) = (x as u16, y as u16);
            let kind = MouseEventKind::Down(MouseButton::Left);
            d.app.mouse(&MouseEvent {
                kind,
                column,
                row,
                modifiers: KeyModifiers::NONE,
            });
            d.rest().await;
        };
        click(&mut d, "3 Tasks").await;
        d.has("All projects");
        click(&mut d, "Remove the legacy").await;
        d.has("3d late");
        click(&mut d, "x done").await;
        d.has("“Remove the legacy SSO flag”: Done");
        click(&mut d, "All projects").await;
        click(&mut d, "│    Finannze").await;
        d.has("Importação de extratos");
        d.has_not("Write the release notes");
        click(&mut d, "Personal").await;
        d.press("Esc").await;
    });
}

#[test]
fn every_row_can_be_reached() {
    with(|| async {
        let mut d = Demo::new(80, 24).await;
        d.fill().await;
        for _ in 0..25 {
            d.press("Down").await;
        }
        d.has("Paused 1");
        d.press("Enter").await;
        d.has("Status        ● Paused");
    });
}

#[test]
fn the_order_is_kept() {
    with(|| async {
        let mut d = Demo::new(120, 40).await;
        d.fill().await;
        let before = |d: &Demo, a: &str, b: &str| {
            let shown = d.shows();
            shown.find(a).unwrap() < shown.find(b).unwrap()
        };
        d.press("2").await;
        assert!(before(&d, "● Acme Portal", "● Broken one"));
        d.press("ShiftDown").await;
        d.app.cx.reload();
        d.rest().await;
        assert!(before(&d, "● Broken one", "● Acme Portal"));
        d.press("t").await;
        d.press("Down").await;
        assert!(before(&d, "○ Remove the", "○ Write the"));
        d.press("ShiftDown").await;
        d.app.cx.reload();
        d.rest().await;
        assert!(before(&d, "○ Write the", "○ Remove the"));
    });
}

#[test]
fn a_change_elsewhere_leaves_a_search_as_it_is() {
    with(|| async {
        let mut d = Demo::new(120, 30).await;
        d.fill().await;
        d.press("5 /").await;
        d.write("flow").await;
        d.press("Enter Enter").await;
        d.has("Esc back");
        d.call(
            "note.create",
            json!({ "project": "_general", "path": "New.md", "body": "another flow" }),
        )
        .await;
        d.app.cx.reload();
        d.rest().await;
        d.has("Esc back");
        d.has("We keep the old flow");
        d.has("New");
    });
}

#[test]
fn what_is_refused_goes_back() {
    with(|| async {
        let mut d = Demo::new(120, 30).await;
        d.fill().await;
        d.has("Active 4/4");
        d.press("2").await;
        // over the limit, it asks
        d.press("Down Down Down Down Down s Up Up Up Enter").await;
        d.has("Already 4 active projects, your limit");
        d.press("Esc").await;
        let made = d.call("task.list", json!({ "project": "acme-portal" })).await;
        d.press("3").await;
        let file = d.home.path().join("projects/acme-portal/tasks");
        assert!(made["tasks"].is_array());
        fs::remove_dir_all(file).unwrap();
        d.press("x").await;
        d.has_not("“Answer the comments on MR !212”: Done");
        d.has_not("Answer the comments");
    });
}

#[test]
fn settings_are_changed() {
    with(|| async {
        let mut d = Demo::new(90, 40).await;
        d.press("6 Enter").await;
        d.press("Ctrl+w").await;
        d.write("Ana").await;
        d.press("Enter").await;
        d.has("Ana");
        d.press("n").await;
        d.write("Work").await;
        d.press("Ctrl+s").await;
        d.has("Work");
        d.press("a Down Down Enter").await;
        d.has("Showing Work");
        d.press("2").await;
        d.has("No projects here yet");
        d.press("n").await;
        d.write("Fresh").await;
        d.press("Tab").await;
        d.write("A project").await;
        d.press("Ctrl+s").await;
        d.has("Fresh");
        d.press("s Down Enter").await;
        d.write("Rui").await;
        d.press("Enter").await;
        d.has("Rui");
        d.press("u").await;
        d.has("Undone.");
        d.has("Active");
        d.press("e").await;
        d.write("er").await;
        d.press("Tab").await;
        d.write(", in short").await;
        d.press("Tab").await;
        d.write("+3").await;
        d.press("Ctrl+s").await;
        d.has("Fresher");
        d.press("Enter").await;
        d.has("A project, in short");
    });
}

#[test]
fn clearing_takes_only_what_was_chosen() {
    with(|| async {
        let mut d = Demo::new(100, 50).await;
        d.press("6 End Enter").await;
        d.has("This cannot be undone");
        // the tasks stay, and so must the projects
        d.press("Right").await;
        for _ in 0..13 {
            d.press("Tab").await;
        }
        d.has("Type clear data to confirm");
        d.write("clear data").await;
        d.press("Ctrl+s").await;
        d.has("Projects cannot be deleted while these are kept: Tasks");
        assert!(d.home.path().join("projects/finannze/pulse.md").exists());
    });
}
