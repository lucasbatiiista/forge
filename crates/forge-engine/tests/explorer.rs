//! The rest of a project's folder, and its implementation folder, as the Files tab shows them: only to look at. What each
//! file is called is in tests/scenarios/steps/explorer.jsonl; here, what leads out of the folders and the saved images.

use std::{
    fs,
    path::{Path, PathBuf},
};

use forge_engine::{
    maker::as_agent,
    projects::{comments, explorer, files::Kind, notes, project, settings, tasks},
};
use serde_json::json;

struct Home {
    root: PathBuf,
    home: PathBuf,
    code: PathBuf,
}
impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
const P: &str = "one";

fn made(name: &str) -> Home {
    let root = std::env::temp_dir().join(format!("forge-explorer-{name}-{}", std::process::id()));
    let (home, code) = (root.join("home"), root.join("code"));
    fs::create_dir_all(code.join("src/node_modules")).unwrap();
    fs::create_dir(code.join(".git")).unwrap();
    fs::write(code.join("src/a.ts"), "export {}").unwrap();
    fs::write(code.join(".env"), "A=1").unwrap();
    fs::write(root.join("secret.txt"), "no").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("secret.txt"), code.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(&root, code.join("out")).unwrap();
    }
    for id in [P, "two"] {
        project::create(&home, &json!({ "id": id, "name": id })).unwrap();
    }
    Home { root, home, code }
}
fn paths(list: &[explorer::Place]) -> Vec<&str> {
    list.iter().map(|e| e.path.as_str()).collect()
}
fn with_code(h: &Home) {
    settings::write(&h.home, P, &json!({ "folder": h.code }), &[]).unwrap();
}

#[test]
fn notes_tasks_and_intents_show_as_the_files_they_are() {
    let h = made("names");
    let home = &h.home;
    notes::create(home, P, &json!({ "path": "Ideas.md", "body": "x" })).unwrap();
    notes::save_image(home, P, "image/png", &[137, 80, 78, 71], "").unwrap();
    let task = tasks::create(home, P, &json!({ "title": "", "body": "Buy the **map**" })).unwrap();
    as_agent(Some("codex"), || {
        comments::add(home, P, &task.id, &json!({ "body": "hello" }))
    })
    .unwrap();
    let work = home.join("projects").join(P).join("work/0001-monthly-report");
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join("intent.yaml"), "title: Monthly report\n").unwrap();
    let all = explorer::list(home, P).unwrap();
    let at = |path: &str| {
        all.iter()
            .find(|e| e.path == path)
            .unwrap_or_else(|| panic!("no {path}"))
    };
    assert_eq!(at(":notes/ideas.md").about.title.as_deref(), Some("Ideas"));
    assert_eq!(at(":notes/ideas.md").about.made_by, Some(None));
    assert!(
        all.iter()
            .any(|e| e.path.starts_with(":notes/.attachments/") && e.kind == Kind::File)
    );
    for path in [":tasks/buy-the-map.md", ":tasks/comments/buy-the-map"] {
        let about = &at(path).about;
        assert_eq!(
            (about.task.as_deref(), about.title.as_deref()),
            (Some(task.id.as_str()), Some("Buy the map"))
        );
    }
    let comment = all
        .iter()
        .find(|e| e.path.starts_with(":tasks/comments/buy-the-map/"))
        .unwrap();
    assert!(comment.about.comment.as_ref().is_some_and(|c| c.starts_with('c')));
    assert_eq!(comment.about.made_by, Some(Some("codex".into())));
    assert!(
        all.iter()
            .any(|e| e.path.starts_with(":activity/") && e.path.ends_with(".jsonl"))
    );
    assert_eq!(at(":root/pulse.md").kind, Kind::File);
    assert!(
        !all.iter()
            .any(|e| [":root/notes", ":root/tasks", ":root/work"].contains(&e.path.as_str()))
    );
    assert_eq!(
        at(":intents/0001-monthly-report").about.title.as_deref(),
        Some("Monthly report")
    );
    assert_eq!(at(":intents/0001-monthly-report/intent.yaml").about.title, None);
    let two = explorer::list(home, "two").unwrap();
    assert!(!paths(&two).iter().any(|p| [":tasks", ":code"].contains(p)));
}

#[test]
fn the_implementation_folder_is_read_a_folder_at_a_time_and_nothing_outside_it() {
    let h = made("code");
    let home = &h.home;
    with_code(&h);
    let all = explorer::list(home, P).unwrap();
    let code: Vec<&str> = paths(&all).into_iter().filter(|p| p.starts_with(":code")).collect();
    assert_eq!(code, [":code"]);
    let places = explorer::paths(home, P).unwrap();
    assert!(places[":code"].as_str().unwrap().ends_with("code") && places[""].as_str().unwrap().ends_with("one"));
    assert!(!explorer::paths(home, "two").unwrap().contains_key(":code"));
    let list = |dir: &str| explorer::code(home, P, &json!(dir));
    assert_eq!(paths(&list(":code").unwrap()), [":code/.env", ":code/src"]);
    assert_eq!(paths(&list(":code/src").unwrap()), [":code/src/a.ts"]);
    assert!(
        explorer::file_at(home, P, ":code/src/a.ts")
            .unwrap()
            .ends_with("code/src/a.ts")
    );
    for bad in [
        ":code/../secret.txt",
        ":code/link.txt",
        ":code/out/secret.txt",
        ":code/.git/config",
        ":code/src",
    ] {
        let e = explorer::file_at(home, P, bad).unwrap_err();
        assert!(e.message.starts_with("no "), "{bad}");
    }
    for bad in [":code/..", ":code/out"] {
        assert!(list(bad).is_err(), "{bad}");
    }
}

#[cfg(unix)]
#[test]
fn a_link_in_the_projects_folder_leads_nowhere() {
    let h = made("links");
    let own = h.home.join("projects").join(P);
    fs::create_dir_all(own.join("notes")).unwrap();
    std::os::unix::fs::symlink(&h.root, own.join("notes/out")).unwrap();
    std::os::unix::fs::symlink(h.root.join("secret.txt"), own.join("notes/link.md")).unwrap();
    for bad in [":notes/out/secret.txt", ":notes/link.md", ":root/notes/link.md"] {
        assert!(explorer::file_at(&h.home, P, bad).is_err(), "{bad}");
        assert!(explorer::on_disk(&h.home, P, bad).is_err(), "{bad}");
    }
}

#[test]
fn what_is_on_the_page_is_found_on_the_disk() {
    let h = made("disk");
    let own = h.home.join("projects").join(P);
    let at = |path: &str| explorer::on_disk(&h.home, P, path);
    let is = |path: &str, file: &Path, kind| assert_eq!(at(path).unwrap(), (file.to_path_buf(), kind), "{path}");
    for path in ["", ":files", ":intents"] {
        is(path, &own, Kind::Folder); // nothing kept yet
    }
    let file = own.join("files/refs/a, b.png");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, "x").unwrap();
    is(":files", &own.join("files"), Kind::Folder);
    is("refs/a, b.png", &file, Kind::File);
    is(":root/pulse.md", &own.join("pulse.md"), Kind::File);
    for bad in [
        "nope.png",
        "../pulse.md",
        ":root/../../x",
        ":nope",
        ":code",
        ":notes/..",
    ] {
        assert!(at(bad).is_err(), "{bad}");
    }
    with_code(&h);
    assert_eq!(at(":code").unwrap().1, Kind::Folder);
}
