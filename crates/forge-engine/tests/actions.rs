//! The catalogue: every entry reaches everything, and what an agent deletes comes back.

use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::{Arc, Mutex, mpsc},
};

use forge_engine::{
    actions::{self, Context, Effect, Link, Out, Reach, schema, tools},
    error::{Code, Result},
};
use serde_json::{Value, json};

fn ask(home: &Path, id: &str, input: Value) -> Result<Value> {
    let context = Context {
        home: home.into(),
        input,
        cwd: None,
        env: Arc::default(),
        agent: id.starts_with("tool:").then(|| "claude-code".into()),
        entry: String::new(),
        link: Link::none(),
    };
    actions::call(id, context)
}
fn done(home: &Path, id: &str, input: Value) -> Value {
    ask(home, id, input).unwrap_or_else(|e| panic!("{id}: {e}"))
}
fn home() -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("a folder");
    done(
        dir.path(),
        "project.create",
        json!({ "name": "Loja", "description": "Uma loja" }),
    );
    dir
}

#[test]
fn every_action_says_how_each_entry_reaches_it() {
    let tools: Vec<&str> = tools::names();
    let known: HashSet<&str> = tools.iter().copied().collect();
    assert_eq!(known.len(), tools.len(), "two tools with one name");
    let mut ids = HashSet::new();
    for a in actions::all() {
        assert!(ids.insert(a.id), "{} is there twice", a.id);
        assert!(
            a.id.split_once('.')
                .is_some_and(|(x, y)| !x.is_empty() && !y.is_empty()),
            "{}",
            a.id
        );
        assert!(
            !a.title.is_empty() && !a.about.is_empty(),
            "{} says nothing of itself",
            a.id
        );
        assert!(a.gives != "unknown", "{}: the app does not know what it gives", a.id);
        for (entry, reach) in [("agents", a.tool), ("terminal", a.command), ("app", a.app)] {
            match reach {
                Reach::Unsaid => panic!("{} does not say how the {entry} reach it", a.id),
                Reach::Not(why) => assert!(why.len() > 20, "{}: say why the {entry} do not have it", a.id),
                Reach::By(name) if entry == "agents" => assert!(known.contains(name), "{}: no tool {name}", a.id),
                Reach::By(_) | Reach::As(_) => {}
            }
        }
        if a.effect == Effect::Delete {
            let back = format!("{}.restore", a.id.split('.').next().unwrap_or_default());
            assert!(actions::find(&back).is_some(), "{} has no way back", a.id);
        }
    }
}

#[test]
fn tools_read_as_the_agents_expect() {
    let right = regex::Regex::new("^[a-z][a-z_]{2,40}$").unwrap();
    for t in tools::list() {
        let name = t["name"].as_str().unwrap_or_default();
        assert!(right.is_match(name), "{name}");
        assert_eq!(t["inputSchema"]["type"], "object", "{name}");
        for (key, field) in t["inputSchema"]["properties"].as_object().into_iter().flatten() {
            assert_eq!(schema::cased(key, '_'), *key, "{name}");
            assert!(field["description"].is_string(), "{name}: {key} says nothing");
        }
        assert_eq!(
            t["annotations"].as_object().map(serde_json::Map::len),
            Some(4),
            "{name}"
        );
    }
}

#[test]
fn a_task_and_a_comment_come_back_as_they_were() {
    let dir = home();
    let home = dir.path();
    let task = done(
        home,
        "task.create",
        json!({ "project": "loja", "title": "Ação", "body": "x" }),
    );
    let id = task["id"].as_str().unwrap_or_default();
    let said = done(
        home,
        "comment.add",
        json!({ "project": "loja", "task": id, "body": "oi" }),
    );
    let tasks = home.join("projects/loja/tasks");
    let before = fs::read_to_string(tasks.join("acao.md")).unwrap();

    let gone = done(
        home,
        "tool:delete_comment",
        json!({ "project": "Loja", "task": id, "comment": said["id"] }),
    );
    assert_eq!(
        done(home, "comment.list", json!({ "project": "loja", "task": id })),
        json!([])
    );
    done(
        home,
        "tool:restore_comment",
        json!({ "project": "loja", "trash": gone["trash"] }),
    );
    let listed = done(home, "comment.list", json!({ "project": "loja", "task": id }));
    assert_eq!(listed, json!([said]));

    let gone = done(home, "tool:delete_task", json!({ "project": "loja", "task": id }));
    assert!(!tasks.join("acao.md").exists());
    let trash = done(home, "trash.list", json!({ "project": "loja" }));
    assert_eq!(
        (&trash[0]["kind"], &trash[0]["title"]),
        (&json!("tasks"), &json!("Ação"))
    );
    assert_eq!(
        done(
            home,
            "task.restore",
            json!({ "project": "loja", "trash": gone["trash"] })
        ),
        json!({ "task": id })
    );
    assert_eq!(fs::read_to_string(tasks.join("acao.md")).unwrap(), before);
    assert_eq!(
        done(home, "comment.list", json!({ "project": "loja", "task": id })),
        listed
    );
    assert_eq!(done(home, "trash.list", json!({ "project": "loja" })), json!([]));

    let again = ask(
        home,
        "task.restore",
        json!({ "project": "loja", "trash": gone["trash"] }),
    );
    assert_eq!(again.unwrap_err().code, Code::NotFound);
    let out = ask(
        home,
        "task.restore",
        json!({ "project": "loja", "trash": "../../projects" }),
    );
    assert_eq!(out.unwrap_err().code, Code::NotFound);
}

#[test]
fn a_file_arrives_in_pieces_and_leaves_in_parts() {
    let dir = home();
    let home = dir.path();
    let send = |pieces: &[&[u8]], size: usize| {
        let (to, from) = mpsc::channel();
        for p in pieces {
            to.send(p.to_vec()).unwrap();
        }
        to.send(Vec::new()).unwrap();
        let context = Context {
            home: home.into(),
            input: json!({ "project": "loja", "name": "a.txt", "size": size }),
            cwd: None,
            env: Arc::default(),
            agent: None,
            entry: String::new(),
            link: Link::new(|_| {}, from, Arc::default()),
        };
        actions::call("file.add", context)
    };
    assert_eq!(send(&[b"abc", b"def"], 6).unwrap()["path"], "a.txt");
    assert_eq!(send(&[b"abc"], 6).unwrap_err().message, "the file did not arrive whole");
    assert_eq!(send(&[b"other"], 5).unwrap()["path"], "a (2).txt");

    let got: Arc<Mutex<(Vec<Value>, Vec<u8>)>> = Arc::default();
    let into = got.clone();
    let out = move |o| match o {
        Out::Event(v) => into.lock().unwrap().0.push(v),
        Out::Bytes(b) => into.lock().unwrap().1.extend(b),
    };
    let context = Context {
        home: home.into(),
        input: json!({ "project": "loja", "path": "a.txt", "range": "bytes=2-4" }),
        cwd: None,
        env: Arc::default(),
        agent: None,
        entry: String::new(),
        link: Link::new(out, mpsc::channel().1, Arc::default()),
    };
    actions::call("file.read", context).unwrap();
    let got = got.lock().unwrap();
    assert_eq!(got.1, b"cde");
    assert_eq!(got.0[0]["status"], 206);
}

#[test]
fn an_image_becomes_a_small_square() {
    let dir = home();
    let home = dir.path();
    let file = home.join("wide.png");
    image::RgbImage::from_fn(600, 300, |x, _| image::Rgb([(x % 255) as u8, 0, 0]))
        .save(&file)
        .unwrap();
    done(
        home,
        "tool:set_project_image",
        json!({ "project": "loja", "source": file }),
    );
    let made = image::open(home.join("projects/loja/image.webp")).unwrap();
    assert_eq!((made.width(), made.height()), (256, 256));
    fs::write(&file, "text").unwrap();
    let refused = ask(home, "profile.set-photo", json!({ "source": file }));
    assert_eq!(refused.unwrap_err().code, Code::Invalid);
    let relative = ask(
        home,
        "tool:set_project_image",
        json!({ "project": "loja", "source": "wide.png" }),
    );
    assert_eq!(relative.unwrap_err().message, "source is a full path");
}

#[test]
fn what_is_missing_or_unknown_is_said() {
    let dir = home();
    let home = dir.path();
    let why = |id: &str, input| ask(home, id, input).unwrap_err().message;
    assert_eq!(why("nothing", json!({})), "no action \"nothing\"");
    assert_eq!(why("tool:nothing", json!({})), "unknown tool: nothing");
    assert_eq!(why("task.create", Value::Null), "project is required");
    assert_eq!(
        why("task.create", json!({ "project": "x" })),
        "no project \"x\"; known: loja"
    );
    assert_eq!(
        why("tool:move_note", json!({ "project": "loja", "from": "a.md" })),
        "to is required"
    );
}

/// Left out in silence, a description with another name would be lost.
#[test]
fn a_tool_refuses_a_field_it_does_not_have() {
    let home = home();
    let create = |input: Value| ask(home.path(), "tool:create_task", input);
    let e = create(json!({ "project": "loja", "title": "One", "body": "Lost" })).unwrap_err();
    assert!(
        e.message.contains("no field \"body\"") && e.message.contains("description"),
        "{}",
        e.message
    );
    assert!(create(json!({ "project": "loja", "title": "One", "description": "Kept" })).is_ok());
}

#[test]
fn closing_the_window_is_a_choice_of_each_machine() {
    let home = home();
    let save = |input: Value| done(home.path(), "machine.save", input);
    assert_eq!(done(home.path(), "machine.get", json!({}))["closeToTray"], true);
    save(json!({ "name": "Desk" }));
    let now = save(json!({ "closeToTray": false }));
    assert_eq!((&now["name"], &now["closeToTray"]), (&json!("Desk"), &json!(false)));
    assert_eq!(save(json!({ "name": "" }))["closeToTray"], false);
    assert_eq!(save(json!({ "closeToTray": true }))["closeToTray"], true);
}

/// The next step tells an agent without the tools which command delivers it: it has to exist, with those flags.
#[test]
fn the_commands_an_agent_is_told_to_use_exist() {
    let text = include_str!("../src/flow/next.rs");
    let mut seen = 0;
    for said in text.split("\"forge ").skip(1) {
        let said = said.split_once("\"").map_or(said, |(command, _)| command);
        let mut words = said.split_whitespace();
        let name = format!(
            "{}.{}",
            words.next().unwrap_or_default(),
            words.next().unwrap_or_default()
        );
        let found = actions::all().find(|a| matches!(a.command, Reach::As(n) if n == name));
        let action = found.unwrap_or_else(|| panic!("there is no command {name}: forge {said}"));
        let flags: Vec<String> = action.input.iter().map(|f| f.flag()).collect();
        for flag in said.split("--").skip(1) {
            let flag: String = flag
                .chars()
                .take_while(|c| c.is_ascii_lowercase() || *c == '-')
                .collect();
            assert!(flags.contains(&flag), "forge {name} has no --{flag}: {flags:?}");
        }
        seen += 1;
    }
    assert!(seen > 10, "only {seen} commands were found");
}
