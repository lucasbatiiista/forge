//! Taking away what the user chooses, for good: all their notes, only the settings, or everything. Only what is listed
//! here goes; a file Forge does not know stays, and so do the user's repos. What to take is written down first, so that
//! an engine that ends in the middle is finished by the next one, before anyone writes again.

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Value, json};

use crate::{
    config::{self, config_file, machine_file, write_section},
    data, disk,
    error::*,
    flow::{
        build::close_trees,
        build_git::{clear, has_unsaved},
        build_repos::worktrees_in,
    },
    llm::api::{PROVIDERS, keychain},
    projects::areas::{count_files, read_yaml, write_yaml},
    sync, work,
};

/// What there is to choose, each with what must go along: nothing may be left without the project or area it is of.
pub const PARTS: &[(&str, &[&str])] = &[
    ("tasks", &[]),
    ("notes", &[]),
    ("files", &[]),
    ("intents", &[]),
    ("activity", &[]),
    ("trash", &[]),
    (
        "projects",
        &[
            "tasks",
            "notes",
            "files",
            "intents",
            "activity",
            "trash",
            "projectSettings",
        ],
    ),
    ("areas", &["tasks", "notes", "files", "activity", "trash"]),
    ("profile", &[]),
    ("preferences", &[]),
    ("projectSettings", &[]),
    ("ai", &[]),
    ("sync", &[]),
];
fn ids() -> impl Iterator<Item = &'static str> {
    PARTS.iter().map(|(id, _)| *id)
}
/// What is typed to confirm, in each language of the interface.
const CONFIRM: [&str; 2] = ["clear data", "limpar dados"];

const JOURNAL: &str = "local/clear.json";
/// The history of the sync, out of the way at once: half of it would be a broken repository.
const OLD_GIT: &str = "local/clear-git";
/// What `flow` keeps of an intent on this machine.
const COMMANDS: &str = "commands.json";

// ---------- before ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub id: &'static str,
    pub needs: &'static [&'static str],
    /// None for what is not counted, like the settings.
    pub count: Option<usize>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub parts: Vec<Part>,
    pub sync: bool,
    pub remote: Option<String>,
    /// An agent works or a terminal is open: it has to wait.
    pub busy: bool,
    /// Intents whose folder here has changes in no commit.
    pub unsaved: Vec<String>,
}

fn is_there(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
/// Only those that are Forge's: another folder there is the user's.
fn projects(home: &Path) -> Vec<String> {
    let root = home.join("projects");
    let mut all = disk::folders(&root);
    all.retain(|id| root.join(id).join("pulse.md").is_file() || root.join(id).join("project.yaml").is_file());
    all
}
fn areas(home: &Path) -> Vec<PathBuf> {
    let root = home.join("areas");
    disk::folders(&root).iter().map(|a| root.join(a)).collect()
}
/// Every folder that holds tasks, notes, files and activity.
fn scopes(home: &Path) -> Vec<PathBuf> {
    let of_projects = projects(home).into_iter().map(|id| home.join("projects").join(id));
    [home.to_path_buf()]
        .into_iter()
        .chain(areas(home))
        .chain(of_projects)
        .collect()
}
/// By project: also one that is gone may have left something here.
fn local_folders(home: &Path, kind: &str) -> Vec<PathBuf> {
    let root = home.join("local").join(kind);
    disk::folders(&root).iter().map(|p| root.join(p)).collect()
}

fn unsaved(home: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for project in local_folders(home, "worktrees") {
        for intent in disk::folders(&project) {
            if worktrees_in(&project.join(&intent)).iter().any(|w| has_unsaved(w)) {
                let of = project.file_name().unwrap_or_default().to_string_lossy();
                out.push(format!("{of}/{intent}"));
            }
        }
    }
    out
}

fn count(home: &Path, id: &str) -> Option<usize> {
    let sum = |of: &dyn Fn(&Path) -> usize| Some(scopes(home).iter().map(|s| of(s)).sum());
    match id {
        "tasks" => sum(&|s| count_files(&s.join("tasks"), ".md")),
        "notes" => sum(&|s| count_files(&s.join("notes"), ".md")),
        "files" => sum(&|s| count_files(&s.join("files"), "")),
        "intents" => sum(&|s| disk::folders(&s.join("work")).len()),
        "activity" => sum(&|s| {
            let dir = s.join("activity");
            disk::names(&dir)
                .iter()
                .map(|f| disk::text(&dir.join(f)).lines().count())
                .sum()
        }),
        "trash" => {
            let kinds = home.join("local/trash");
            let of = |kind: &String| {
                let kind = kinds.join(kind);
                let one = |scope: &String| disk::folders(&kind.join(scope)).len();
                disk::folders(&kind).iter().map(one).sum::<usize>()
            };
            Some(disk::folders(&kinds).iter().map(of).sum())
        }
        "projects" => Some(projects(home).len()),
        "areas" => Some(crate::projects::areas::read(home).len()),
        _ => None,
    }
}

pub fn preview(home: &Path) -> Result<Preview> {
    let sync = sync::status(home)?;
    let part = |(id, needs): &(&'static str, &'static [&'static str])| Part {
        id,
        needs,
        count: count(home, id),
    };
    Ok(Preview {
        parts: PARTS.iter().map(part).collect(),
        sync: sync.enabled,
        remote: sync.remote,
        busy: work::is_going(),
        unsaved: unsaved(home),
    })
}

// ---------- clearing ----------

#[derive(Debug, Clone, Serialize)]
pub struct Done {
    pub parts: Vec<String>,
    /// What could not be taken away now; the next engine tries once more.
    pub left: Vec<String>,
}

fn chosen(given: &Value) -> Result<BTreeSet<&'static str>> {
    let given: Vec<&str> = given
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut out = BTreeSet::new();
    for id in given {
        if id == "all" {
            out.extend(ids());
            continue;
        }
        let Some(id) = ids().find(|i| *i == id) else {
            return invalid(format!(
                "no part \"{id}\"; there are: {}, all",
                ids().collect::<Vec<_>>().join(", ")
            ));
        };
        out.insert(id);
    }
    if out.is_empty() {
        return invalid("choose at least one thing to delete");
    }
    for (id, needs) in PARTS.iter().filter(|(id, _)| out.contains(id)) {
        let missing: Vec<&str> = needs.iter().copied().filter(|n| !out.contains(n)).collect();
        if !missing.is_empty() {
            return invalid(format!("{id} cannot go without: {}", missing.join(", ")));
        }
    }
    Ok(out)
}

/// After it this engine must leave: what it still knows is of before.
pub fn run(home: &Path, parts: &Value, confirm: &str, lose_unsaved: bool) -> Result<Done> {
    let parts = chosen(parts)?;
    if !CONFIRM.contains(&confirm.trim().to_lowercase().as_str()) {
        return invalid(format!("to confirm, type: {}", CONFIRM[0]));
    }
    let alone = data::alone(home)?;
    let turn = crate::actions::writing();
    if parts.contains("intents") && !lose_unsaved {
        let unsaved = unsaved(home);
        if !unsaved.is_empty() {
            return Err(Error::new(
                Code::Conflict,
                format!("there are changes in no commit in: {}", unsaved.join(", ")),
            ));
        }
    }
    // what may refuse goes first, while nothing was deleted
    let disconnected = parts.contains("sync") && disconnect(home)?;
    if parts.contains("ai") {
        for p in &PROVIDERS {
            if matches!(keychain::get(p.id), Ok(Some(_))) && keychain::remove(p.id).is_err() {
                if disconnected {
                    fs::rename(home.join(OLD_GIT), home.join(".git"))?;
                }
                return Err(Error::new(
                    Code::Unavailable,
                    "the keychain did not let go of the AI key: nothing was deleted",
                ));
            }
        }
    }
    fs::create_dir_all(home.join("local"))?;
    fs::write(home.join(JOURNAL), json!({ "parts": parts }).to_string())?;
    let left = erase(home, &parts);
    if left.is_empty() {
        let _ = fs::remove_file(home.join(JOURNAL));
    }
    drop(turn);
    alone.leave();
    Ok(Done {
        parts: parts.iter().map(|p| (*p).to_string()).collect(),
        left,
    })
}

/// Out of the way before anything goes: with it there, the next sync would send the empty folder to the other machines.
/// True when there was one.
fn disconnect(home: &Path) -> Result<bool> {
    let (git, old) = (home.join(".git"), home.join(OLD_GIT));
    if !is_there(&git) {
        return Ok(false);
    }
    let gone = clear(&old)
        .and_then(|()| Ok(fs::create_dir_all(home.join("local"))?))
        .and_then(|()| Ok(fs::rename(&git, &old)?));
    gone.map(|()| true).map_err(|_| {
        Error::new(
            Code::Unavailable,
            "the folder .git of the sync is in use: nothing was deleted",
        )
    })
}

/// Called by an engine that starts, before anyone writes: ends what another one began. Only once: what is written after
/// is not to be taken away.
pub fn finish(home: &Path) -> Vec<String> {
    let file = home.join(JOURNAL);
    let Ok(text) = fs::read_to_string(&file) else {
        return Vec::new();
    };
    let kept: Value = serde_json::from_str(&text).unwrap_or_default();
    let left = chosen(&kept["parts"]).map_or_else(|_| Vec::new(), |parts| erase(home, &parts));
    let _ = fs::remove_file(file);
    left
}

/// Goes on over what fails, and may run again over what is gone.
fn erase(home: &Path, parts: &BTreeSet<&str>) -> Vec<String> {
    let mut left = Vec::new();
    let mut check = |done: Result<()>, path: &Path| {
        if let Err(e) = done {
            let name = path.strip_prefix(home).unwrap_or(path).display();
            left.push(format!("{name}: {}", e.message));
        }
    };
    let has = |id: &str| parts.contains(id);
    let section = |file: PathBuf, header: &str| (write_section(&file, header, ""), file);

    if has("sync") {
        if let Err(e) = disconnect(home) {
            return vec![e.message];
        }
        for file in [
            home.join(OLD_GIT),
            home.join(".gitignore"),
            home.join("local/sync.json"),
        ] {
            check(clear(&file), &file);
        }
        let (done, file) = section(config_file(home), "sync");
        check(done, &file);
    }

    for scope in scopes(home) {
        if has("tasks") {
            // the statuses are a setting of the project, but tasks that stay need them
            let tasks = scope.join("tasks");
            for name in disk::names(&tasks) {
                if name != "board.yaml" || has("projectSettings") {
                    check(clear(&tasks.join(&name)), &tasks.join(&name));
                }
            }
            let _ = fs::remove_dir(&tasks); // when it is empty
        }
        for part in ["notes", "files", "activity"] {
            if has(part) {
                check(clear(&scope.join(part)), &scope.join(part));
            }
        }
        if has("areas") && scope.parent() == Some(&home.join("areas")) {
            check(clear(&scope.join("tasks")), &scope.join("tasks"));
        }
        if has("intents") && scope != home {
            for part in ["work", "runs"] {
                check(clear(&scope.join(part)), &scope.join(part));
            }
        }
    }

    if has("intents") {
        for folder in local_folders(home, "worktrees") {
            check(close_trees(&folder), &folder);
        }
        for kind in ["agents", "reviews"] {
            for folder in local_folders(home, kind) {
                check(clear(&folder), &folder);
            }
        }
        for folder in local_folders(home, "build") {
            for name in disk::names(&folder).iter().filter(|n| *n != COMMANDS) {
                check(clear(&folder.join(name)), &folder.join(name));
            }
            let _ = fs::remove_dir(&folder);
        }
    }
    if has("files") {
        // what was arriving
        check(clear(&home.join("local/uploads")), &home.join("local/uploads"));
    }
    if has("trash") {
        check(clear(&home.join("local/trash")), &home.join("local/trash"));
    }

    if has("projectSettings") {
        for id in projects(home) {
            let file = home.join("projects").join(&id).join("config.yaml");
            // without its level, a project the user keeps on this machine would be sent
            let done = match sync::level(home, &id).as_str() {
                "full" => clear(&file),
                level => fs::write(&file, format!("sync: {level}\n")).map_err(Error::from),
            };
            check(done, &file);
        }
        for folder in local_folders(home, "build") {
            check(clear(&folder.join(COMMANDS)), &folder.join(COMMANDS));
            let _ = fs::remove_dir(&folder);
        }
        let (done, file) = section(machine_file(home), "intents.agents");
        check(done, &file);
    }

    if has("projects") {
        for id in projects(home) {
            let folder = home.join("projects").join(&id);
            check(clear(&folder), &folder);
        }
        let known = config::read(&machine_file(home));
        for id in known["projects"].as_object().into_iter().flat_map(|p| p.keys()) {
            let (done, file) = section(machine_file(home), &format!("projects.{id}"));
            check(done, &file);
        }
        let (done, file) = section(machine_file(home), "repos");
        check(done, &file);
        let (done, file) = section(config_file(home), "ui.projects");
        check(done, &file);
    }
    if has("areas") {
        for file in [config_file(home), machine_file(home)] {
            let (done, file) = section(file, "areas");
            check(done, &file);
        }
        // a later area with the same id is not to find them in it
        for id in projects(home) {
            let file = crate::projects::areas::project_yaml(home, &id);
            let mut data = read_yaml(&file);
            if data.remove("area").is_some() {
                check(write_yaml(&file, &data), &file);
            }
        }
        for area in areas(home) {
            let _ = fs::remove_dir(area); // only what is not Forge's keeps it
        }
        let _ = fs::remove_dir(home.join("areas"));
    }

    if has("profile") {
        let (done, file) = section(config_file(home), "user");
        check(done, &file);
        check(clear(&home.join("avatar.webp")), &home.join("avatar.webp"));
    }
    if has("preferences") {
        for header in [
            "limits",
            "ui.home",
            "ui.tasks_widget",
            "ui.projects",
            "updates",
            "summary",
            "intents.review",
        ] {
            let (done, file) = section(config_file(home), header);
            check(done, &file);
        }
        for header in ["machine", "app", "launcher"] {
            let (done, file) = section(machine_file(home), header);
            check(done, &file);
        }
        let file = home.join("local/update.json");
        check(clear(&file), &file);
    }
    if has("ai") {
        let (done, file) = section(machine_file(home), "llm");
        check(done, &file);
    }
    for file in [config_file(home), machine_file(home)] {
        if disk::read(&file).is_ok_and(|t| t.trim().is_empty()) {
            check(clear(&file), &file);
        }
    }
    check(sync::write_ignore(home), &home.join(".gitignore"));
    left
}
