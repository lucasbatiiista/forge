//! Projects: what each is, how it stands, and its settings.

use std::{fs, path::Path};

use serde_json::{Map, Value, json};

use super::{
    Action, Context,
    preferences::{SOURCE, picture_of},
    schema::{Field, Kind::*, may, need},
};
use crate::{
    clock, config, disk,
    error::{Code, Error, Result, invalid},
    projects::{activity, areas, files, home, project, settings, summary_run, tasks},
};

pub(super) const PROJECT: Field = need("project", Scope, "Project id or name");
pub(super) const STATUSES: &[&str] = &["active", "waiting", "planned", "paused", "archived"];

const REPOS: &[Field] = &[
    may("name", Text, "Left out: the last part of the remote"),
    may(
        "remote",
        Text,
        "git@github.com:you/repo.git or its https address; empty in one that is only on this machine",
    ),
    may("key", Text, "Of one that is only on this machine"),
    may("path", Text, "Where it is cloned on this machine; null: nowhere").or_null(),
];
const DOCUMENTS: &[Field] = &[
    need("repo", Text, "One of the project's repos, by name or key"),
    may(
        "path",
        Text,
        "The folder of each intent in the repo, with {id} and optionally {slug}",
    ),
];
pub(super) const REVIEW: &[Field] = &[
    may("spec", Flag, "Another agent reads the Spec before the user").or_null(),
    may("requirements", Flag, "The same, for the requirements").or_null(),
    may("code", Flag, "Others review each work unit built").or_null(),
    may(
        "agent",
        Text,
        "Who reviews: \"intent\", the agent of the intent, or the id of an installed one",
    )
    .or_null(),
];

/// Everything a project's settings keep.
const SETTINGS: &[Field] = &[
    PROJECT,
    may("description", Text, "One sentence, up to 500 characters"),
    may(
        "repos",
        List(&Object(REPOS)),
        "The whole list: one left out is taken from the project (its folder stays)",
    ),
    may("folder", Text, "The implementation folder on this machine; null: none").or_null(),
    may(
        "sync",
        Choice(&["full", "index", "none"]),
        "What goes to the user's other machines: everything, only the summary, or nothing",
    ),
    may(
        "documents",
        Object(DOCUMENTS),
        "Where the next intents keep their requirements; null: in Forge",
    )
    .or_null(),
    may(
        "summaryTtl",
        Whole,
        "Minutes a summary holds; null: as the general setting says",
    )
    .or_null(),
    may(
        "review",
        Object(REVIEW),
        "Null in one of them: as the general setting says",
    ),
];

fn need_project(id: &str) -> Result<()> {
    if areas::is_loose(id) {
        return invalid("a loose scope is not a project");
    }
    Ok(())
}

/// The bytes of a small image Forge keeps; not found when there is none.
pub(super) fn send_picture(c: &Context, file: &Path) -> Result<Value> {
    if !file.exists() {
        return Err(Error::new(Code::NotFound, "there is no image"));
    }
    super::files::send(c, file, &files::serve(file, None, false, false)?)
}

/// Every project, the archived ones too, with what its row shows. `mtime` goes back with a change, to see that nobody
/// else changed it meanwhile.
fn list(home: &Path) -> Result<Value> {
    let raw = project::list(home)?;
    let areas_now = areas::read(home);
    let mut out = home::by_area(home, &raw, &clock::now(), true, &areas_now, areas::ALL_AREAS);
    summary_run::in_list(home, &mut out.projects);
    let mut out = json!(out);
    let mut rows = Vec::new();
    for mut row in out["projects"].as_array_mut().map(std::mem::take).unwrap_or_default() {
        let id = row["id"].as_str().unwrap_or_default().to_string();
        let Some(p) = raw.iter().find(|p| p.id == id) else {
            continue;
        };
        let own = settings::read(home, &id).ok();
        let (open, done) = tasks::summary(home, &id);
        let image = project::image_file(home, &id)?;
        let more = json!({
            "area": areas::of_project(home, &id, &areas_now),
            "mtime": p.mtime,
            "updated": p.pulse.updated,
            "machine": p.pulse.machine,
            "image": image.exists().then(|| disk::mtime(&image).round()),
            "description": own.as_ref().map_or("", |s| &s.description),
            "repoCount": own.as_ref().map_or(0, |s| s.repos.len()),
            "sync": own.as_ref().map_or(settings::SyncLevel::Full, |s| s.sync),
            "tasksOpen": open,
            "tasksDone": done,
        });
        if let (Value::Object(row), Value::Object(more)) = (&mut row, more) {
            row.extend(more);
        }
        rows.push(row);
    }
    out["projects"] = Value::Array(rows);
    out["order"] = json!(config::project_order(home));
    Ok(out)
}

/// Everything is checked before anything is written.
pub(super) fn create(c: &Context) -> Result<String> {
    let mut pulse = c.input.as_object().cloned().unwrap_or_default();
    let description = settings::check_description(&pulse.shift_remove("description").unwrap_or_default())?;
    let area = pulse.shift_remove("area").filter(|a| !a.is_null());
    if let Some(area) = &area
        && !areas::read(&c.home)
            .iter()
            .any(|a| Some(a.id.as_str()) == area.as_str())
    {
        return invalid(format!("no area \"{}\"", area.as_str().unwrap_or_default()));
    }
    let id = project::create(&c.home, &Value::Object(pulse))?;
    settings::write(&c.home, &id, &json!({ "description": description }), &[])?;
    if let Some(area) = area {
        areas::set_of_project(&c.home, &id, &area)?;
    }
    Ok(id)
}

pub const ACTIONS: &[Action] = &[
    Action::read(
        "project.list",
        "List projects",
        "Every project, the archived ones too, with what needs attention",
        &[],
        |c| list(&c.home),
    )
    .gives("ProjectList")
    .by_tool("list_projects"),
    Action::write(
        "project.create",
        "Create a project",
        "Create a project with a name and a one-sentence description",
        &[
            need("name", Text, "Up to 80 characters"),
            need("description", Text, "One sentence"),
            may("status", Choice(&["active", "planned"]), "How it starts"),
            may("deadline", Text, "YYYY-MM-DD"),
            may("area", Text, "Area id"),
            may("id", Text, "Lowercase letters, numbers and hyphens; left out, made from the name"),
        ],
        |c| Ok(json!({ "id": create(c)? })),
    )
    .gives("{ id: string }")
    .by_tool("create_project"),
    Action::write(
        "project.update",
        "Change a project",
        "Change its name, status, deadline or who it waits on; what is left out stays",
        &[
            PROJECT,
            may("name", Text, "Up to 80 characters"),
            may("status", Choice(STATUSES), "Waiting needs waitingOn"),
            may("waitingOn", Text, "Who or what it waits on").or_null(),
            may("deadline", Text, "YYYY-MM-DD").or_null(),
            may("headline", Text, "The summary's one line"),
            may("summary", Text, "The summary's text, in markdown"),
            may("mtime", Number, "When it was read: refused when it changed since"),
        ],
        |c| {
            need_project(c.project())?;
            let mut patch: Map<String, Value> = c.input.as_object().cloned().unwrap_or_default();
            patch.retain(|k, _| k != "project" && k != "mtime");
            let mtime = project::update(&c.home, c.project(), &Value::Object(patch), c.input["mtime"].as_f64())?;
            Ok(json!({ "mtime": mtime }))
        },
    )
    .gives("{ mtime: number }")
    .by_tool("update_project"),
    Action::write(
        "project.rename-id",
        "Change a project's id",
        "Change the id of a project: its folder and everything that points to it follow. Only when the user asked for it; to change the name, use update_project.",
        &[PROJECT, need("id", Text, "Lowercase letters, numbers and hyphens")],
        |c| {
            need_project(c.project())?;
            Ok(json!({ "id": project::rename(&c.home, c.project(), &c.input["id"])? }))
        },
    )
    .gives("{ id: string }")
    .tool("rename_project_id"),
    Action::write(
        "project.set-area",
        "Move a project to an area",
        "Move a project to another area",
        &[PROJECT, need("area", Text, "Area id (see list_areas)")],
        |c| Ok(json!(areas::set_of_project(&c.home, c.project(), &c.input["area"])?)),
    )
    .gives("string")
    .tool("set_project_area"),
    Action::write(
        "project.order",
        "Order the projects",
        "Set the order in which projects show, by id, across every status",
        &[need("order", List(&Text), "Project ids, in order")],
        |c| match config::clean_project_order(&c.input["order"]) {
            Some(order) => {
                config::write_project_order(&c.home, &order)?;
                Ok(json!({ "order": order }))
            }
            None => invalid("the order must be a list of project ids"),
        },
    )
    .gives("{ order: string[] }")
    .tool("order_projects"),
    Action::read(
        "project.settings",
        "A project's settings",
        "Its description, repos, implementation folder, what syncs, and where its intents' requirements go",
        &[PROJECT],
        |c| Ok(json!(settings::read(&c.home, c.project())?)),
    )
    .gives("ProjectSettings")
    .tool("get_project_settings"),
    Action::write(
        "project.save-settings",
        "Change a project's settings",
        "Change the settings of a project; what is left out stays. Lists replace the whole one: read get_project_settings first.",
        SETTINGS,
        |c| {
            let agents = crate::llm::agent::usable();
            let mut input = c.input.clone();
            if input.get("folder").is_some() {
                input["folder"] = super::files::folder(c, "folder");
            }
            Ok(json!(settings::write(&c.home, c.project(), &input, &agents)?))
        },
    )
    .gives("ProjectSettings")
    .tool("save_project_settings"),
    Action::work(
        "project.detect-repos",
        "Find the repos of a folder",
        "The git repositories in a folder of this machine, up to two levels deep, with their remotes; it changes nothing",
        &[PROJECT, need("folder", Text, "Path of the folder on this machine")],
        |c| Ok(json!({ "repos": settings::detect_repos(&super::files::folder(c, "folder"), c.project())? })),
    )
    .gives("{ repos: DetectedRepo[] }")
    .tool("detect_project_repos"),
    Action::read(
        "project.activity",
        "A project's activity",
        "What changed in it, newest first",
        &[
            PROJECT,
            may("limit", Whole, "At most this many (default 50, max 500)"),
            may("before", Text, "Only before this ISO time, to page back"),
        ],
        |c| {
            let events = activity::read(&c.home, c.project(), c.count("limit", 50, 500), c.input["before"].as_str());
            Ok(json!({ "events": events, "since": activity::since(&c.home, c.project()) }))
        },
    )
    .gives("{ events: ActivityEvent[]; since: string | null }")
    .by_tool("get_activity"),
    Action::work(
        "project.set-image",
        "Change a project's image",
        "Use an image of this machine as the project's, only when the user asked for it",
        &[PROJECT, SOURCE],
        |c| {
            let file = project::image_file(&c.home, c.project())?;
            let bytes = picture_of(c)?;
            let _turn = super::writing();
            fs::write(file, bytes)?;
            activity::log(&c.home, c.project(), json!({ "kind": "project.image", "to": "set" }));
            Ok(json!({}))
        },
    )
    .gives("Record<string, never>")
    .tool("set_project_image"),
    Action::write(
        "project.remove-image",
        "Remove a project's image",
        "Go back to the project's initials",
        &[PROJECT],
        |c| {
            let file = project::image_file(&c.home, c.project())?;
            if file.exists() {
                fs::remove_file(file)?;
                activity::log(&c.home, c.project(), json!({ "kind": "project.image", "to": "removed" }));
            }
            Ok(json!({}))
        },
    )
    .gives("Record<string, never>")
    .tool("remove_project_image"),
    Action::work(
        "project.image",
        "A project's image",
        "The image itself",
        &[PROJECT],
        |c| send_picture(c, &project::image_file(&c.home, c.project())?),
    )
    .gives("Served")
    .no_tool("it is the file image.webp of the project's folder, which an agent opens by itself"),
];
