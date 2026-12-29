//! Clearing takes away what was chosen, and nothing else.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
    process::Command,
    sync::Arc,
};

use forge_engine::{
    actions::{self, Context, Link},
    clear,
    error::{Code, Result},
};
use serde_json::{Value, json};

fn ask(home: &Path, id: &str, input: Value) -> Result<Value> {
    let mut env: BTreeMap<String, String> = std::env::vars().filter(|(n, _)| !n.starts_with("GIT_")).collect();
    env.insert("FORGE_KEYCHAIN_SERVICE".into(), "forge-test-none".into());
    env.insert("GIT_CONFIG_GLOBAL".into(), "/dev/null".into());
    let context = Context {
        home: home.into(),
        input,
        cwd: None,
        env: Arc::new(env),
        agent: None,
        entry: String::new(),
        link: Link::none(),
    };
    actions::call(id, context)
}
fn clear_data(home: &Path, parts: &Value) -> Result<Value> {
    ask(home, "data.clear", json!({ "parts": parts, "confirm": "clear data" }))
}
fn git(at: &Path, args: &[&str]) -> String {
    let mut c = Command::new("git");
    for (name, _) in std::env::vars().filter(|(n, _)| n.starts_with("GIT_")) {
        c.env_remove(name);
    }
    let who = ["-c", "user.name=T", "-c", "user.email=t@t"];
    let said = c.args(who).args(args).current_dir(at).output().unwrap();
    let why = String::from_utf8_lossy(&said.stderr);
    assert!(said.status.success(), "{args:?}: {why}");
    String::from_utf8(said.stdout).unwrap()
}

const FILES: &[(&str, &str)] = &[
    (
        "config.toml",
        "[user]\nname = \"Ana\"\n\n[limits]\nwip = 6\n\n[sync]\nauto = false\n\n[updates]\ncheck = false\n\n[ui.projects]\norder = [\"one\"]\n\n[areas]\nlist = [\n  { id = \"personal\", name = \"Me\" },\n  { id = \"work\", name = \"Work\" },\n]\n",
    ),
    ("avatar.webp", "photo"),
    ("mine.txt", "not of Forge"),
    ("projects/other/readme.md", "not of Forge"),
    ("tasks/loose.md", "x"),
    ("tasks/board.yaml", "columns: []\n"),
    ("tasks/comments/loose/one.md", "x"),
    ("notes/loose.md", "x"),
    ("notes/.attachments/a.png", "x"),
    ("files/loose.txt", "x"),
    ("activity/2026-12-29-pc.jsonl", "{}\n{}\n"),
    ("areas/work/tasks/w.md", "x"),
    ("areas/work/tasks/board.yaml", "columns: []\n"),
    ("areas/work/notes/w.md", "x"),
    ("areas/work/files/w.txt", "x"),
    ("areas/work/activity/2026-12-29-pc.jsonl", "{}\n"),
    ("projects/one/pulse.md", "---\nname: One\nstatus: active\n---\n"),
    ("projects/one/project.yaml", "description: \"d\"\narea: \"work\"\n"),
    ("projects/one/config.yaml", "sync: none\nsummary:\n  ttl_minutes: 5\n"),
    ("projects/one/image.webp", "x"),
    ("projects/one/tasks/a.md", "x"),
    ("projects/one/notes/folder/a.md", "x"),
    ("projects/one/files/a.txt", "x"),
    ("projects/one/activity/2026-12-29-pc.jsonl", "{}\n"),
    ("projects/one/work/0001-a/intent.yaml", "x"),
    (
        "local/machine.toml",
        "[machine]\nname = \"pc\"\n\n[app]\nclose = \"quit\"\n\n[areas]\ncurrent = \"work\"\n\n[projects.one]\nfolder = \"/x\"\n\n[repos]\n\"h/o/r\" = \"/x/r\"\n\n[intents.agents]\none = \"codex\"\n\n[llm]\nprovider = \"agent\"\nagent = \"codex\"\n",
    ),
    ("local/update.json", "{}"),
    ("local/uploads/abc.part", "x"),
    ("local/agents/one/0001-a.json", "{}"),
    ("local/reviews/one/0001-a.json", "{}"),
    ("local/build/one/0001-a.json", "{}"),
    ("local/build/one/commands.json", "{}"),
    ("local/trash/notes/one/abc123/n.md", "x"),
];
fn filled() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for (path, text) in FILES {
        let file = dir.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    dir
}
fn all(home: &Path) -> BTreeMap<String, String> {
    fn look(root: &Path, at: &Path, out: &mut BTreeMap<String, String>) {
        for f in fs::read_dir(at).unwrap().map(|f| f.unwrap().path()) {
            if f.is_dir() {
                look(root, &f, out);
            } else {
                let name = f.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                out.insert(name, String::from_utf8_lossy(&fs::read(&f).unwrap()).into_owned());
            }
        }
    }
    let mut out = BTreeMap::new();
    look(home, home, &mut out);
    out
}

/// What went and what changed, after clearing these parts.
fn after(parts: &Value) -> (BTreeSet<String>, BTreeMap<String, String>) {
    let dir = filled();
    let before = all(dir.path());
    let done = clear_data(dir.path(), parts).unwrap();
    assert_eq!(done["left"], json!([]), "{parts}");
    let now = all(dir.path());
    let gone = before.keys().filter(|k| !now.contains_key(*k)).cloned().collect();
    let changed = now.into_iter().filter(|(k, v)| before.get(k) != Some(v)).collect();
    (gone, changed)
}
fn names(list: &[&str]) -> BTreeSet<String> {
    list.iter().map(|s| (*s).to_string()).collect()
}

#[test]
fn each_content_goes_alone() {
    let cases: [(&str, &[&str]); 6] = [
        (
            "tasks",
            &[
                "tasks/loose.md",
                "tasks/comments/loose/one.md",
                "areas/work/tasks/w.md",
                "projects/one/tasks/a.md",
            ],
        ),
        (
            "notes",
            &[
                "notes/loose.md",
                "notes/.attachments/a.png",
                "areas/work/notes/w.md",
                "projects/one/notes/folder/a.md",
            ],
        ),
        (
            "files",
            &[
                "files/loose.txt",
                "areas/work/files/w.txt",
                "projects/one/files/a.txt",
                "local/uploads/abc.part",
            ],
        ),
        (
            "activity",
            &[
                "activity/2026-12-29-pc.jsonl",
                "areas/work/activity/2026-12-29-pc.jsonl",
                "projects/one/activity/2026-12-29-pc.jsonl",
            ],
        ),
        (
            "intents",
            &[
                "projects/one/work/0001-a/intent.yaml",
                "local/agents/one/0001-a.json",
                "local/reviews/one/0001-a.json",
                "local/build/one/0001-a.json",
            ],
        ),
        ("trash", &["local/trash/notes/one/abc123/n.md"]),
    ];
    for (part, expected) in cases {
        let (gone, changed) = after(&json!([part]));
        assert_eq!(gone, names(expected), "{part}");
        assert!(changed.is_empty(), "{part}: {changed:?}");
    }
}

#[test]
fn settings_go_and_nothing_else_does() {
    let (gone, changed) = after(&json!(["preferences"]));
    assert_eq!(gone, names(&["local/update.json"]));
    let config = &changed["config.toml"];
    assert!(config.contains("Ana") && config.contains("id = \"work\"") && config.contains("[sync]"));
    assert!(!config.contains("[limits]") && !config.contains("[updates]") && !config.contains("[ui"));
    let machine = &changed["local/machine.toml"];
    assert!(machine.contains("[projects.one]") && machine.contains("[repos]") && machine.contains("[llm]"));
    assert!(!machine.contains("[machine]") && !machine.contains("[app]"));

    let (gone, changed) = after(&json!(["profile"]));
    assert_eq!(gone, names(&["avatar.webp"]));
    assert!(changed.len() == 1 && !changed["config.toml"].contains("[user]"));

    let (gone, changed) = after(&json!(["ai"]));
    assert!(gone.is_empty() && changed.len() == 1);
    assert!(!changed["local/machine.toml"].contains("[llm]"));
}

/// Without its level, a project kept only on this machine would be sent to the others.
#[test]
fn a_project_that_stays_syncs_no_more_than_before() {
    let (gone, changed) = after(&json!(["projectSettings"]));
    assert_eq!(gone, names(&["local/build/one/commands.json"]));
    assert_eq!(changed["projects/one/config.yaml"], "sync: none\n");
    assert!(!changed["local/machine.toml"].contains("codex\"\n\n[llm]"));
}

#[test]
fn everything_leaves_only_what_is_not_of_forge() {
    let dir = filled();
    clear_data(dir.path(), &json!(["all"])).unwrap();
    let left: BTreeSet<String> = all(dir.path()).into_keys().collect();
    assert_eq!(left, names(&["mine.txt", "projects/other/readme.md"]));
}

#[test]
fn areas_go_without_the_projects() {
    let dir = filled();
    clear_data(
        dir.path(),
        &json!(["areas", "tasks", "notes", "files", "activity", "trash"]),
    )
    .unwrap();
    assert!(!dir.path().join("areas").exists());
    let project = fs::read_to_string(dir.path().join("projects/one/project.yaml")).unwrap();
    assert!(project.contains("description") && !project.contains("area"));
}

#[test]
fn what_is_not_clear_deletes_nothing() {
    let dir = filled();
    let before = all(dir.path());
    let no = |input: Value| ask(dir.path(), "data.clear", input).unwrap_err();
    for input in [
        json!({ "confirm": "clear data" }),
        json!({ "parts": [], "confirm": "clear data" }),
        json!({ "parts": ["everything"], "confirm": "clear data" }),
        json!({ "parts": ["notes"], "confirm": "yes" }),
        json!({ "parts": ["notes"] }),
    ] {
        assert_eq!(no(input).code, Code::Invalid);
    }
    let error = no(json!({ "parts": ["projects", "notes"], "confirm": "clear data" }));
    assert!(
        error.message.contains("projects cannot go without: tasks"),
        "{}",
        error.message
    );
    assert_eq!(all(dir.path()), before);
    // the other language, and how it is typed
    ask(
        dir.path(),
        "data.clear",
        json!({ "parts": ["notes"], "confirm": " Limpar Dados " }),
    )
    .unwrap();
}

#[test]
fn it_says_what_there_is() {
    let dir = filled();
    let said = ask(dir.path(), "data.clear-preview", json!({})).unwrap();
    let count = |id: &str| {
        let part = said["parts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id)
            .unwrap();
        part["count"].clone()
    };
    for (id, n) in [
        ("tasks", 3),
        ("notes", 3),
        ("files", 3),
        ("intents", 1),
        ("activity", 4),
        ("trash", 1),
        ("projects", 1),
        ("areas", 2),
    ] {
        assert_eq!(count(id), n, "{id}");
    }
    assert_eq!(count("preferences"), Value::Null);
    assert_eq!(said["sync"], false);
}

#[test]
fn one_cut_in_the_middle_is_finished_once() {
    let dir = filled();
    let home = dir.path();
    fs::write(home.join("local/clear.json"), r#"{"parts":["notes"]}"#).unwrap();
    assert!(clear::finish(home).is_empty());
    assert!(!home.join("notes").exists() && home.join("tasks/loose.md").exists());
    fs::create_dir_all(home.join("notes")).unwrap();
    fs::write(home.join("notes/new.md"), "x").unwrap();
    assert!(clear::finish(home).is_empty());
    assert!(home.join("notes/new.md").exists());
}

/// The copy in the repository of the sync is what the user can come back from.
#[test]
fn without_the_sync_the_remote_stays_as_it_is() {
    let dir = filled();
    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "-q", "--bare", "-b", "main"]);
    let home = dir.path();
    let path = remote.path().to_string_lossy().replace('\\', "/");
    let address = format!("file:///{}", path.trim_start_matches('/'));
    ask(home, "sync.enable", json!({ "remote": address })).unwrap();
    let there = || git(remote.path(), &["ls-tree", "-r", "--name-only", "main"]);
    let before = there();
    assert!(before.contains("notes/loose.md"));
    clear_data(home, &json!(["all"])).unwrap();
    assert!(!home.join(".git").exists() && !home.join(".gitignore").exists());
    assert!(!home.join("local/clear-git").exists());
    assert_eq!(there(), before);
}

/// With the repository still there, the next sync would send the empty folder.
#[cfg(unix)]
#[test]
fn a_sync_that_cannot_be_disconnected_keeps_everything() {
    use std::os::unix::fs::PermissionsExt;
    let dir = filled();
    let home = dir.path();
    git(home, &["init", "-q"]);
    let local = |mode| fs::set_permissions(home.join("local"), fs::Permissions::from_mode(mode)).unwrap();
    let before = all(home);
    local(0o555);
    let refused = clear_data(home, &json!(["all"]));
    local(0o755);
    let error = refused.unwrap_err();
    assert!(error.message.contains("nothing was deleted"), "{}", error.message);
    assert_eq!(all(home), before);
    // nor by the engine that ends one that was cut
    fs::write(home.join("local/clear.json"), r#"{"parts":["notes","sync"]}"#).unwrap();
    local(0o555);
    let left = clear::finish(home);
    local(0o755);
    assert_eq!(left.len(), 1);
    assert_eq!(all(home).len(), before.len() + 1);
}

#[test]
fn work_in_no_commit_goes_only_when_told_to() {
    let dir = filled();
    let repo = tempfile::tempdir().unwrap();
    git(repo.path(), &["init", "-q", "-b", "main"]);
    git(repo.path(), &["commit", "-q", "--allow-empty", "-m", "first"]);
    let tree = dir.path().join("local/worktrees/one/0001-a/base");
    git(
        repo.path(),
        &["worktree", "add", "-q", "-b", "made", tree.to_str().unwrap()],
    );
    fs::write(tree.join("new.txt"), "x").unwrap();
    let error = clear_data(dir.path(), &json!(["intents"])).unwrap_err();
    assert_eq!(error.code, Code::Conflict);
    assert!(error.message.ends_with("one/0001-a"), "{}", error.message);
    assert!(tree.join("new.txt").exists() && dir.path().join("projects/one/work").exists());
    let input = json!({ "parts": ["intents"], "confirm": "clear data", "loseUnsaved": true });
    ask(dir.path(), "data.clear", input).unwrap();
    assert!(!tree.exists());
    // the user's repo is as it was, with the branch and without a folder that is gone
    assert_eq!(git(repo.path(), &["worktree", "list"]).lines().count(), 1);
    assert!(git(repo.path(), &["branch"]).contains("made"));
}
