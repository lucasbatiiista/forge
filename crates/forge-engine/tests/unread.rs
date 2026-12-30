//! What cannot be read among the notes of a project is said with the list, to the screens and to the agents.
#![cfg(unix)]

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Arc,
};

use forge_engine::actions::{self, Context, Link};
use serde_json::{Value, json};

/// A folder or a file that nobody reads until this is dropped, also when the test fails: the home can then be removed.
struct Closed {
    path: PathBuf,
    was: fs::Permissions,
}
impl Closed {
    fn new(path: PathBuf) -> Self {
        let was = fs::metadata(&path).unwrap().permissions();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        let closed = Self { path, was };
        assert!(
            fs::File::open(&closed.path).is_err(),
            "root reads everything: run the tests as another user"
        );
        closed
    }
}
impl Drop for Closed {
    fn drop(&mut self) {
        let _ = fs::set_permissions(&self.path, self.was.clone());
    }
}

fn done(home: &Path, id: &str, input: Value) -> Value {
    let context = Context {
        home: home.into(),
        input,
        cwd: None,
        env: Arc::default(),
        agent: id.starts_with("tool:").then(|| "claude-code".into()),
        entry: String::new(),
        link: Link::none(),
    };
    actions::call(id, context).unwrap_or_else(|e| panic!("{id}: {e}"))
}
fn home() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    done(
        dir.path(),
        "project.create",
        json!({ "name": "Loja", "description": "Uma loja" }),
    );
    dir
}
fn note(home: &Path, path: &str) {
    done(
        home,
        "note.create",
        json!({ "project": "loja", "path": path, "body": "x" }),
    );
}
fn list(home: &Path) -> Value {
    done(home, "note.list", json!({ "project": "loja" }))
}
fn told(home: &Path) -> Vec<Value> {
    let all = done(home, "tool:list_notes", json!({ "project": "loja" }));
    all.as_array().expect("still a list").clone()
}
fn paths<'a>(all: impl IntoIterator<Item = &'a Value>) -> Vec<&'a str> {
    let mut out: Vec<&str> = all.into_iter().map(|e| e["path"].as_str().unwrap()).collect();
    out.sort_unstable();
    out
}
/// What an agent is told could not be read, and the rest.
fn parted(all: &[Value]) -> (Vec<&str>, Vec<&str>) {
    let (unread, read): (Vec<&Value>, Vec<&Value>) = all.iter().partition(|e| e["unread"] == true);
    (paths(unread), paths(read))
}

#[test]
fn c18_a_folder_of_notes_that_is_not_there_is_empty_and_not_a_failure() {
    let dir = home();
    let home = dir.path();
    let _ = fs::remove_dir_all(home.join("projects/loja/notes"));
    let all = list(home);
    assert_eq!((&all["entries"], &all["unread"]), (&json!([]), &json!([])));
    assert_eq!(told(home), Vec::<Value>::new());
}

#[test]
fn c18_a_folder_of_notes_that_does_not_open_is_said() {
    let dir = home();
    let home = dir.path();
    note(home, "one.md");
    let closed = Closed::new(home.join("projects/loja/notes"));
    let all = list(home);
    assert_eq!((&all["entries"], &all["unread"]), (&json!([]), &json!([""])));
    assert_eq!(parted(&told(home)), (vec![""], vec![]));

    drop(closed);
    let all = list(home);
    assert_eq!(all["unread"], json!([]));
    assert_eq!(paths(all["entries"].as_array().unwrap()), ["one.md"]);
    assert_eq!(parted(&told(home)), (vec![], vec!["one.md"]));
}

#[test]
fn c18_one_note_that_cannot_be_read_is_said_and_the_others_are_listed() {
    let dir = home();
    let home = dir.path();
    note(home, "one.md");
    note(home, "plans/two.md");
    note(home, "plans/closed.md");
    let closed = Closed::new(home.join("projects/loja/notes/plans/closed.md"));
    let all = list(home);
    assert_eq!(all["unread"], json!(["plans/closed.md"]));
    let others = ["one.md", "plans", "plans/two.md"];
    assert_eq!(paths(all["entries"].as_array().unwrap()), others);
    assert_eq!(parted(&told(home)), (vec!["plans/closed.md"], others.to_vec()));

    drop(closed);
    assert_eq!(list(home)["unread"], json!([]));
    assert_eq!(parted(&told(home)).0, Vec::<&str>::new());
}

#[test]
fn c18_a_folder_inside_that_does_not_open_is_said_and_the_others_are_listed() {
    let dir = home();
    let home = dir.path();
    note(home, "one.md");
    note(home, "plans/two.md");
    let _closed = Closed::new(home.join("projects/loja/notes/plans"));
    let all = list(home);
    assert_eq!(all["unread"], json!(["plans"]));
    assert!(paths(all["entries"].as_array().unwrap()).contains(&"one.md"));
    let told = told(home);
    let (unread, read) = parted(&told);
    assert_eq!(unread, ["plans"]);
    assert!(read.contains(&"one.md"));
}
