//! Taking the data to another folder, with the real programs and a user of its own: never the one who runs the tests.

use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    time::{Duration, Instant},
};

use serde_json::{Value, json};

/// An agent's session that stays open.
struct Session {
    child: Child,
    to: Option<ChildStdin>,
    from: BufReader<ChildStdout>,
}
impl Session {
    fn start(user: &Path, folder: Option<&Path>) -> Self {
        let mut c = Command::new(env!("CARGO_BIN_EXE_forge-core"));
        c.arg("mcp")
            .env("HOME", user)
            .env("USERPROFILE", user)
            .env_remove("FORGE_HOME")
            .env_remove("FORGE_DATA_FILE")
            .env("FORGE_LIVE", "1") // its own ~/.forge, inside the folder of the test
            .env("FORGE_IDLE_MS", "300");
        if let Some(folder) = folder {
            c.env("FORGE_HOME", folder);
        }
        let mut child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let (to, from) = (child.stdin.take(), BufReader::new(child.stdout.take().unwrap()));
        Self { child, to, from }
    }
    fn tool(&mut self, name: &str, arguments: &Value) -> Result<Value, String> {
        let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": arguments } });
        writeln!(self.to.as_mut().unwrap(), "{ask}").unwrap();
        let mut line = String::new();
        self.from.read_line(&mut line).unwrap();
        let answer: Value = serde_json::from_str(&line).unwrap();
        let text = answer["result"]["content"][0]["text"].as_str().unwrap().to_string();
        if answer["result"]["isError"] == true {
            return Err(text);
        }
        Ok(serde_json::from_str(&text).unwrap())
    }
    /// While the engine gives its place to the next one, a call may find neither.
    fn until(&mut self, name: &str, arguments: &Value) -> Value {
        let start = Instant::now();
        loop {
            match self.tool(name, arguments) {
                Ok(v) => return v,
                Err(e) if start.elapsed() > Duration::from_secs(20) => panic!("{name}: {e}"),
                Err(_) => std::thread::sleep(Duration::from_millis(50)),
            }
        }
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.to.take();
        let _ = self.child.wait();
    }
}

fn wait(what: &str, done: impl Fn() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(30), "{what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn same(answer: &Value, folder: &Path) -> bool {
    Path::new(answer.as_str().unwrap()).canonicalize().unwrap() == folder.canonicalize().unwrap()
}

#[test]
fn who_is_open_follows_the_data_to_its_new_folder_and_back() {
    let place = tempfile::tempdir().unwrap();
    let user = place.path().join("user");
    let (old, new) = (user.join(".forge"), place.path().join("disk"));
    fs::create_dir_all(&user).unwrap();
    let mut asks = Session::start(&user, None);
    let mut other = Session::start(&user, None);
    asks.tool("create_project", &json!({ "name": "One", "description": "A project" }))
        .unwrap();
    other
        .tool("create_task", &json!({ "project": "one", "title": "Before" }))
        .unwrap();

    let now = asks.tool("get_data_folder", &json!({})).unwrap();
    assert_eq!(now["fixed"], false);
    assert!(same(&now["path"], &old));
    let to = asks.tool("move_data_folder", &json!({ "path": new })).unwrap();
    assert!(same(&to["path"], &new.join(".forge")));

    // the one that did not ask finds it too, and writes there
    other.until("create_task", &json!({ "project": "one", "title": "After" }));
    let tasks = new.join(".forge/projects/one/tasks");
    assert_eq!(
        fs::read_dir(&tasks)
            .unwrap()
            .filter(|f| f.as_ref().unwrap().path().is_file())
            .count(),
        2
    );
    wait("the old folder is still there", || !old.exists());
    assert!(same(
        &asks.until("get_data_folder", &json!({}))["path"],
        &new.join(".forge")
    ));

    // a disk that is not connected: no empty Forge in its place
    drop((asks, other));
    wait("the engine stays", || {
        forge_protocol::place::read(&new.join(".forge")).is_none()
    });
    // Windows holds the folder until the process that was there is gone
    wait("the folder is in use", || {
        fs::rename(&new, place.path().join("away")).is_ok()
    });
    let said = Command::new(env!("CARGO_BIN_EXE_forge-core"))
        .arg("mcp")
        .env("HOME", &user)
        .env("USERPROFILE", &user)
        .env_remove("FORGE_HOME")
        .env_remove("FORGE_DATA_FILE")
        .env("FORGE_LIVE", "1")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&said.stderr).contains("is not there"));
    assert!(!old.exists() && !new.exists());
    fs::rename(place.path().join("away"), &new).unwrap();

    let mut asks = Session::start(&user, None);
    asks.tool("move_data_folder", &json!({ "path": user })).unwrap();
    asks.until("create_task", &json!({ "project": "one", "title": "Home again" }));
    wait("the other folder is still there", || !new.join(".forge").exists());
    assert!(old.join("projects/one/project.yaml").is_file());
}

#[test]
fn data_already_there_is_used_only_when_told_to() {
    let place = tempfile::tempdir().unwrap();
    let (user, there) = (place.path().join("user"), place.path().join("disk/.forge"));
    fs::create_dir_all(&user).unwrap();
    fs::create_dir_all(there.join("projects")).unwrap();
    fs::write(there.join("config.toml"), "[user]\nname = \"Other\"\n").unwrap();
    let mut asks = Session::start(&user, None);
    asks.tool("save_profile", &json!({ "name": "Me" })).unwrap();
    let refused = asks.tool("move_data_folder", &json!({ "path": there })).unwrap_err();
    assert!(refused.starts_with("exists"), "{refused}");
    asks.tool("move_data_folder", &json!({ "path": there, "use_existing": true }))
        .unwrap();
    let start = Instant::now();
    while asks.until("get_profile", &json!({}))["name"] != "Other" {
        assert!(start.elapsed() < Duration::from_secs(20));
    }
    assert!(
        fs::read_to_string(user.join(".forge/config.toml"))
            .unwrap()
            .contains("Me")
    );
}

#[test]
fn a_folder_given_from_outside_does_not_change() {
    let place = tempfile::tempdir().unwrap();
    let (user, own) = (place.path().join("user"), place.path().join("own"));
    fs::create_dir_all(&user).unwrap();
    let mut asks = Session::start(&user, Some(&own));
    assert_eq!(asks.tool("get_data_folder", &json!({})).unwrap()["fixed"], true);
    let refused = asks
        .tool("move_data_folder", &json!({ "path": place.path().join("new") }))
        .unwrap_err();
    assert!(refused.starts_with("unsupported"), "{refused}");
    assert!(!place.path().join("new").exists());
}

/// What began before the move ends first, in the folder that goes: it is not left behind.
#[test]
fn a_file_being_sent_goes_with_the_data() {
    let place = tempfile::tempdir().unwrap();
    let (user, new) = (place.path().join("user"), place.path().join("disk"));
    fs::create_dir_all(&user).unwrap();
    let mut asks = Session::start(&user, None);
    asks.tool("create_project", &json!({ "name": "One", "description": "A project" }))
        .unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let old = user.join(".forge");
        let app = forge_protocol::client::Client::connect_with(&old, "app", std::collections::BTreeMap::new())
            .await
            .unwrap();
        let input = json!({ "project": "one", "name": "sent.txt", "folder": "" });
        let mut sending = app.open("file.add", input, None).await;
        sending.send(b"first ".to_vec()).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        let to = new.clone();
        let moving = tokio::task::spawn_blocking(move || (asks.tool("move_data_folder", &json!({ "path": to })), asks));
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(!new.join(".forge").exists(), "it did not wait");
        sending.send(b"second".to_vec()).await;
        sending.send(Vec::new()).await;
        let end = sending.next().await;
        assert!(matches!(end, forge_protocol::client::Part::Done(_)), "{end:?}");
        let (moved, _asks) = moving.await.unwrap();
        moved.unwrap();
        let mut found = Vec::new();
        look(&new.join(".forge/projects/one"), &mut found);
        assert_eq!(found, ["first second"]);
    });
}
fn look(folder: &Path, found: &mut Vec<String>) {
    for f in fs::read_dir(folder).unwrap().map(|f| f.unwrap().path()) {
        if f.is_dir() {
            look(&f, found);
        } else if f.ends_with("sent.txt") {
            found.push(fs::read_to_string(f).unwrap());
        }
    }
}

/// The git repository of the sync goes along, also when a sync is at work.
#[cfg(unix)]
#[test]
fn it_goes_on_syncing_from_the_new_folder() {
    use std::os::unix::fs::PermissionsExt;
    let place = tempfile::tempdir().unwrap();
    let (user, new) = (place.path().join("user"), place.path().join("disk"));
    let remote = place.path().join("remote.git");
    fs::create_dir_all(&user).unwrap();
    let git = |at: &Path, args: &[&str]| {
        let mut c = Command::new("git");
        for (name, _) in std::env::vars().filter(|(n, _)| n.starts_with("GIT_")) {
            c.env_remove(name);
        }
        let said = c.args(args).current_dir(at).env("HOME", &user).output().unwrap();
        assert!(
            said.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&said.stderr)
        );
        String::from_utf8(said.stdout).unwrap()
    };
    git(place.path(), &["init", "-q", "--bare", "-b", "main", "remote.git"]);
    let mut asks = Session::start(&user, None);
    let mut other = Session::start(&user, None);
    asks.tool("create_project", &json!({ "name": "One", "description": "A project" }))
        .unwrap();
    asks.tool("enable_sync", &json!({ "remote": remote })).unwrap();
    let slow = remote.join("hooks/pre-receive");
    fs::write(&slow, "#!/bin/sh\nsleep 2\n").unwrap();
    fs::set_permissions(&slow, fs::Permissions::from_mode(0o755)).unwrap();
    asks.tool("create_task", &json!({ "project": "one", "title": "Before" }))
        .unwrap();
    let syncing = std::thread::spawn(move || (other.tool("sync_now", &json!({})), other));
    std::thread::sleep(Duration::from_millis(700));
    asks.tool("move_data_folder", &json!({ "path": new })).unwrap();
    let (synced, _other) = syncing.join().unwrap();
    synced.unwrap();
    let home = new.join(".forge");
    fs::remove_file(&slow).unwrap();
    asks.until("create_task", &json!({ "project": "one", "title": "After" }));
    asks.until("sync_now", &json!({}));
    assert_eq!(git(&home, &["status", "--porcelain"]), "");
    assert!(git(&remote, &["ls-tree", "-r", "--name-only", "main"]).contains("after"));
    wait("the old folder is still there", || !user.join(".forge").exists());
}

/// A session of before the update keeps the old path, and asks for an engine there.
#[test]
fn no_engine_starts_where_the_data_was() {
    let place = tempfile::tempdir().unwrap();
    let (user, new) = (place.path().join("user"), place.path().join("disk"));
    let old = user.join(".forge");
    fs::create_dir_all(&user).unwrap();
    let mut asks = Session::start(&user, None);
    asks.tool("move_data_folder", &json!({ "path": new })).unwrap();
    asks.until("get_data_folder", &json!({})); // the engine that comes takes the old copy away
    wait("the old folder is still there", || !old.exists());
    let said = Command::new(env!("CARGO_BIN_EXE_forge-core"))
        .args(["serve", "--home"])
        .arg(&old)
        .env("HOME", &user)
        .env("USERPROFILE", &user)
        .env_remove("FORGE_HOME")
        .env_remove("FORGE_DATA_FILE")
        .env("FORGE_LIVE", "1")
        .output()
        .unwrap();
    assert!(!said.status.success());
    assert!(String::from_utf8_lossy(&said.stderr).contains("was moved to"));
    assert!(!old.exists());
}

/// Who is open goes on, with an engine that knows nothing of what is gone.
#[test]
fn who_is_open_goes_on_after_the_data_is_cleared() {
    let place = tempfile::tempdir().unwrap();
    let user = place.path().join("user");
    fs::create_dir_all(&user).unwrap();
    let mut asks = Session::start(&user, None);
    let mut other = Session::start(&user, None);
    asks.tool("create_project", &json!({ "name": "One", "description": "A project" }))
        .unwrap();
    other
        .tool("create_task", &json!({ "project": "one", "title": "Before" }))
        .unwrap();
    let parts = json!([
        "projects",
        "tasks",
        "notes",
        "files",
        "intents",
        "activity",
        "trash",
        "projectSettings"
    ]);
    asks.tool("clear_data", &json!({ "parts": parts, "confirm": "clear data" }))
        .unwrap();
    assert!(!user.join(".forge/projects/one").exists());
    let made = other.until("create_project", &json!({ "name": "One", "description": "Again" }));
    assert_eq!(made["id"], "one");
    assert_eq!(
        asks.until("list_tasks", &json!({ "project": "one" }))["tasks"],
        json!([])
    );
}
