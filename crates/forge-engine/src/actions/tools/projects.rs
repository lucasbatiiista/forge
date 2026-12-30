//! Projects, tasks, notes and files in a conversation.

use serde_json::{Map, Value, json};

use super::{
    super::{
        files::source,
        projects::{STATUSES, create},
        schema::{Field, Kind::*, may, need},
        tasks::PROJECT,
        writing,
    },
    Does::*,
    Tool, tool,
    views::{
        self, by_maker, category, clearable, column_name, column_of, find_task, given, limit, live, made, moment,
        note_name, ordered, placed, project_only, projects, put, scope_name, wanted,
    },
};
use crate::{
    clock, config,
    error::{Code, Error, Result, invalid, not_found},
    places,
    projects::{activity, areas, comments, explorer, files, notes, project, pulse::Status, settings, tasks, validity},
};

const MADE_BY: Field = may(
    "madeBy",
    Choice(&["ai", "user"]),
    "Only what an AI agent created, or only what the user did",
);
const ANY_PROJECT: Field = Field {
    required: false,
    ..PROJECT
}
.about("Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas (\"_general\" for the first area). Leave out for every project.");
const ANY_SCOPE: Field = Field {
    required: false,
    ..PROJECT
}
.about("Project id or name. For tasks and notes without a project, use the area's loose scope id from list_areas (\"_general\" for the first area). Leave out for every scope.");
const OWN_OR_ALL: Field = Field {
    required: false,
    ..PROJECT
};
const STATUS: Field = may("status", Text, "Status id or name, a category, or \"\" for no status");
const PRIORITIES: &[&str] = &["high", "medium", "low"];

/// The one asked for, or every one alive.
fn scopes(c: &super::Context, raw: &[project::Raw]) -> Vec<String> {
    if c.has("project") {
        vec![c.project().into()]
    } else {
        live(&c.home, raw)
    }
}

pub(super) const TOOLS: &[Tool] = &[
    tool(
        "overview",
        "Forge overview",
        "Start here. The user's Forge at a glance: who and which machine, every project that is not archived with its status, headline and signals (cooling, deadline passed or near), and the tasks in progress, late and due in the next 7 days across all projects.",
        Read,
        &[],
        |c| {
            let raw = views::all(&c.home)?;
            let now = clock::now();
            let today = clock::iso_local(&now);
            let soon = clock::iso_local(&now.checked_add(jiff::Span::new().hours(7 * 24)).unwrap_or(now));
            let (mut doing, mut late, mut due_soon) = (Vec::new(), Vec::new(), Vec::new());
            for id in live(&c.home, &raw) {
                let Ok(b) = tasks::board(&c.home, &id) else { continue };
                let name = scope_name(&c.home, &raw, &id);
                for t in ordered(&b) {
                    let kind = category(&b, &t.column);
                    if kind == Some(tasks::Category::Done) {
                        continue;
                    }
                    let row = placed(&id, &name, views::task(&b, t, false));
                    let due = t.due.as_deref().filter(|d| !d.is_empty());
                    if due.is_some_and(|d| d < today.as_str()) {
                        late.push(row.clone());
                    } else if due.is_some_and(|d| d <= soon.as_str()) {
                        due_soon.push(row.clone());
                    }
                    if kind == Some(tasks::Category::Doing) {
                        doing.push(row);
                    }
                }
            }
            let open = |p: &crate::projects::compute::ProjectView| p.status != Status::Archived;
            let list: Vec<Value> = projects(&c.home, &raw)
                .iter()
                .filter(|p| open(p))
                .map(|p| json!({ "id": p.id, "name": p.name, "status": p.status, "headline": p.headline, "signals": p.signals }))
                .collect();
            Ok(json!({
                "user": config::user_name(&c.home),
                "machine": config::machine_name(&c.home),
                "today": today,
                "projects": list,
                "tasks": { "in_progress": doing, "late": late, "due_soon": due_soon },
            }))
        },
    ),
    tool(
        "list_projects",
        "List projects",
        "Projects with status (active, waiting, planned, paused, archived), area, description, headline, deadline, who or what it is waiting on, signals and task counts. Archived projects are left out unless status asks for them.",
        Read,
        &[
            may("status", Choice(STATUSES), "Only projects with this status"),
            may("area", Text, "Only projects in this area (id or name, see list_areas)"),
        ],
        |c| {
            let status = given(c, "status")?;
            let all = areas::read(&c.home);
            let area = match given(c, "area")?.map(str::to_lowercase) {
                None => None,
                Some(a) => match all.iter().find(|x| x.id == a || x.name.to_lowercase() == a) {
                    Some(x) => Some(x.id.clone()),
                    None => return not_found(format!("no area \"{a}\"")),
                },
            };
            let raw = views::all(&c.home)?;
            let mut out = Vec::new();
            for p in projects(&c.home, &raw) {
                let is = json!(p.status);
                let wanted = status.map_or(p.status != Status::Archived, |s| is == s);
                let of = areas::of_project(&c.home, &p.id, &all);
                if !wanted || area.as_ref().is_some_and(|a| *a != of) {
                    continue;
                }
                let (open, done) = tasks::summary(&c.home, &p.id);
                let description = settings::read(&c.home, &p.id).map_or_else(|_| String::new(), |s| s.description);
                let mut one = Map::new();
                put(&mut one, json!({
                    "id": p.id, "name": p.name, "status": p.status, "area": of, "description": description,
                    "headline": p.headline,
                }));
                made(&mut one, p.made_by.as_deref());
                put(&mut one, json!({
                    "deadline": p.deadline, "waiting_on": p.waiting_on, "signals": p.signals,
                    "tasks": { "open": open, "done": done }, "last_update": p.last_session.map(|s| s.at),
                }));
                out.push(Value::Object(one));
            }
            Ok(Value::Array(out))
        },
    ),
    tool(
        "get_project",
        "Get a project",
        "One project in full: status, description, the AI summary (headline and text), deadline, waiting on, area, signals, repositories (and whether each is cloned on this machine), the project folder, task counts per status and the latest activity.",
        Read,
        &[PROJECT],
        |c| {
            let id = c.project();
            if areas::is_loose(id) {
                return invalid("a loose scope is not a project; use list_tasks or list_notes");
            }
            let raw = views::all(&c.home)?;
            let Some(p) = projects(&c.home, &raw).into_iter().find(|p| p.id == id) else {
                return not_found(format!("project \"{id}\" could not be read"));
            };
            let own = settings::read(&c.home, id)?;
            let mut counts: Map<String, Value> = Map::new();
            if let Ok(b) = tasks::board(&c.home, id) {
                for t in &b.tasks {
                    let n = counts.entry(column_name(&b, &t.column)).or_insert(json!(0));
                    *n = json!(n.as_u64().unwrap_or(0) + 1);
                }
            }
            let state = crate::projects::summary_run::state(&c.home, id, &p)?;
            let repos: Vec<Value> = own
                .repos
                .iter()
                .map(|r| json!({ "name": r.name, "remote": r.remote, "path": r.path, "cloned_here": r.found }))
                .collect();
            let mut out = Map::new();
            put(&mut out, json!({
                "id": p.id, "name": p.name, "status": p.status,
                "area": areas::of_project(&c.home, id, &areas::read(&c.home)),
                "description": own.description, "headline": p.headline,
            }));
            made(&mut out, p.made_by.as_deref());
            put(&mut out, json!({
                "summary": p.summary,
                "summary_updated": p.summary_at,
                "summary_expired": state.expired,
                "summary_ttl_minutes": own.summary_ttl.unwrap_or_else(|| validity::read(&c.home)),
                "summary_ttl_of_its_own": own.summary_ttl.is_some(),
                "deadline": p.deadline,
                "waiting_on": p.waiting_on,
                "signals": p.signals,
                "last_update": p.last_session.map(|s| s.at),
                "folder": own.folder,
                "repos": repos,
                "tasks_by_status": counts,
                "recent_activity": activity::read(&c.home, id, 10, None),
            }));
            Ok(Value::Object(out))
        },
    ),
    tool(
        "list_areas",
        "List areas",
        "Areas group projects (Personal, Work…). Each has its project count and its loose scope id, where tasks and notes without a project live.",
        Read,
        &[],
        |c| {
            let all = areas::read(&c.home);
            let ids = project::ids(&c.home)?;
            Ok(all
                .iter()
                .map(|a| {
                    json!({
                        "id": a.id,
                        "name": if a.name.is_empty() { "Personal" } else { &a.name },
                        "loose_scope": areas::loose_id(&a.id),
                        "projects": ids.iter().filter(|id| areas::of_project(&c.home, id, &all) == a.id).count(),
                        "color": a.color,
                        "icon": a.icon,
                        "focus": a.focus,
                    })
                })
                .collect())
        },
    ),
    tool(
        "list_tasks",
        "List tasks",
        "Tasks of one project, or of every project that is not archived plus the tasks without a project. Each with status, category (todo, doing, done), priority, due date, labels, checklist progress and comment count. Done tasks are left out unless asked for.",
        Read,
        &[
            ANY_PROJECT,
            may("category", Choice(&["todo", "doing", "done", "none"]), "Only this category; 'none' = tasks without a status"),
            may("status", Text, "Only this status (column id or name); needs project"),
            may("label", Text, "Only tasks with this label"),
            may("query", Text, "Only tasks whose title or description contains this text"),
            MADE_BY,
            may("includeDone", Flag, "Include done tasks (default false)"),
            may("limit", Whole, "At most this many tasks (default 100, max 500)"),
        ],
        |c| {
            let raw = views::all(&c.home)?;
            let scopes = scopes(c, &raw);
            let (wanted_kind, status) = (given(c, "category")?, given(c, "status")?);
            if status.is_some() && scopes.len() > 1 {
                return invalid("status needs a project");
            }
            let label = given(c, "label")?.map(str::to_lowercase);
            let query = given(c, "query")?.map(str::to_lowercase);
            let mine = by_maker(c)?;
            let with_done = c.flag("includeDone") || wanted_kind == Some("done");
            let most = limit(c, 100, 500)?;
            let (mut out, mut total) = (Vec::new(), 0);
            for id in scopes {
                let Ok(b) = tasks::board(&c.home, &id) else { continue };
                let column = status.map(|s| column_of(&b, s)).transpose()?;
                let name = scope_name(&c.home, &raw, &id);
                for t in ordered(&b) {
                    let kind = category(&b, &t.column).map(tasks::Category::as_str);
                    let fits = (with_done || kind != Some("done"))
                        && mine(t.made_by.as_deref())
                        && wanted_kind.is_none_or(|w| if w == "none" { kind.is_none() } else { kind == Some(w) })
                        && column.as_ref().is_none_or(|x| t.column == *x)
                        && label.as_ref().is_none_or(|l| t.labels.iter().any(|x| x.to_lowercase() == *l))
                        && query.as_ref().is_none_or(|q| format!("{}\n{}", t.title, t.body).to_lowercase().contains(q));
                    if fits {
                        total += 1;
                        if out.len() < most {
                            out.push(placed(&id, &name, views::task(&b, t, false)));
                        }
                    }
                }
            }
            let truncated = total > out.len();
            Ok(json!({ "tasks": out, "total": total, "truncated": truncated }))
        },
    ),
    tool(
        "get_task",
        "Get a task",
        "One task in full: status, priority, due date, labels, the description (markdown, with its checklist) and every comment, newest first. Also lists the board's statuses.",
        Read,
        &[PROJECT, need("task", Text, "Task id (from list_tasks)")],
        |c| {
            let (home, id) = (&c.home, c.project());
            let b = tasks::board(home, id)?;
            let t = find_task(&b, &c.input["task"])?;
            let raw = views::all(home)?;
            let mut out = views::task(&b, t, true);
            out.insert("intent".into(), super::intents::of_task(home, &raw, id, &t.id)?);
            let said: Vec<Value> = comments::list(home, id, &t.id)?
                .into_iter()
                .map(|x| {
                    let mut one = Map::new();
                    put(&mut one, json!({
                        "id": x.id, "author": x.author, "machine": x.machine, "created": x.created, "edited": x.edited,
                    }));
                    made(&mut one, x.made_by.as_deref());
                    one.insert("text".into(), json!(x.body));
                    Value::Object(one)
                })
                .collect();
            let statuses: Vec<Value> = b
                .columns
                .iter()
                .map(|x| json!({ "id": x.id, "name": column_name(&b, &x.id), "category": x.category }))
                .collect();
            put(&mut out, json!({ "comments": said, "statuses": statuses }));
            Ok(placed(id, &scope_name(home, &raw, id), out))
        },
    ),
    tool(
        "get_activity",
        "Get activity",
        "The activity log, newest first: tasks created, edited, moved, deleted; comments; notes created, edited, moved; status, summary, deadline and settings changes. Each event has its time, machine, kind and what it refers to. One project, or every scope.",
        Read,
        &[
            ANY_SCOPE,
            may("limit", Whole, "At most this many events (default 30, max 200)"),
            may("before", Text, "Only events before this ISO time (to page back)"),
        ],
        |c| {
            let (most, before) = (limit(c, 30, 200)?, given(c, "before")?);
            Ok(json!(if c.has("project") {
                activity::read(&c.home, c.project(), most, before)
            } else {
                activity::read_across(&c.home, &super::super::home::scopes(&c.home)?, most, before)
            }))
        },
    ),
    tool(
        "list_notes",
        "List notes",
        "The notes and folders of a project (or a loose scope), with their paths, titles and when each changed. One with `unread: true` is there but could not be read; with an empty path, it is the whole folder of notes.",
        Read,
        &[PROJECT, MADE_BY],
        |c| {
            let mine = by_maker(c)?;
            let every = !c.has("madeBy");
            let notes::List { entries, unread, .. } = notes::list(&c.home, c.project())?;
            Ok(entries
                .iter()
                .filter(|e| every || e.kind == "note" && mine(e.made_by.as_deref()))
                .filter(|e| !unread.contains(&e.path)) // a folder that does not open is said once
                .map(|e| {
                    let mut one = Map::new();
                    one.insert("path".into(), json!(e.path));
                    if let Some(title) = &e.title {
                        one.insert("title".into(), json!(title));
                    }
                    one.insert("kind".into(), json!(e.kind));
                    made(&mut one, e.made_by.as_deref());
                    one.insert("modified".into(), json!(moment(e.mtime)));
                    Value::Object(one)
                })
                .chain(unread.iter().map(|path| json!({ "path": path, "unread": true })))
                .collect())
        },
    ),
    tool(
        "read_note",
        "Read a note",
        "The markdown text of one note.",
        Read,
        &[PROJECT, need("path", Text, "Note path from list_notes, e.g. \"ideas/roadmap.md\"")],
        |c| {
            let n = notes::read(&c.home, c.project(), &json!(wanted(c, "path")?))?;
            let mut out = Map::new();
            put(&mut out, json!({ "project": c.project(), "path": n.path, "title": n.title }));
            made(&mut out, n.made_by.as_deref());
            put(&mut out, json!({ "modified": moment(n.mtime), "version": n.mtime, "text": n.body }));
            Ok(Value::Object(out))
        },
    ),
    tool(
        "search_notes",
        "Search notes",
        "Search note titles and text (accents and case ignored) in one project or in every scope; each hit has the matching line.",
        Read,
        &[need("query", Text, "Text to look for"), ANY_SCOPE],
        |c| {
            let query = wanted(c, "query")?;
            let raw = views::all(&c.home)?;
            let mut out = Vec::new();
            for id in scopes(c, &raw) {
                for h in notes::search(&c.home, &id, query).unwrap_or_default() {
                    let mut one = Map::new();
                    one.insert("project".into(), json!(id));
                    put(&mut one, json!(h));
                    out.push(Value::Object(one));
                }
            }
            Ok(Value::Array(out))
        },
    ),
    tool(
        "create_task",
        "Create a task",
        "Create a task in a project (or a loose scope). Without status it lands in the first To do status; status takes a status id or name, a category (todo, doing, done) or \"\" for no status.",
        Write,
        &[
            PROJECT,
            may("title", Text, "Title, up to 200 characters. Optional when there is a description: the lists then show that"),
            may("description", Text, "Description in markdown; `- [ ]` lines become a checklist"),
            STATUS,
            may("priority", Choice(PRIORITIES), "Priority"),
            may("due", Text, "Due date, YYYY-MM-DD"),
            may("labels", List(&Text), "Up to 8 labels, 1–24 characters each"),
        ],
        |c| {
            let id = c.project();
            let mut input = Map::new();
            for (from, to) in [("title", "title"), ("description", "body"), ("priority", "priority"), ("due", "due")] {
                if let Some(v) = given(c, from)? {
                    input.insert(to.into(), json!(v));
                }
            }
            if c.input["status"] == "" {
                input.insert("column".into(), json!(""));
            } else if let Some(status) = given(c, "status")? {
                input.insert("column".into(), json!(column_of(&tasks::board(&c.home, id)?, status)?));
            }
            if c.has("labels") {
                input.insert("labels".into(), c.input["labels"].clone());
            }
            let t = tasks::create(&c.home, id, &Value::Object(input))?;
            let b = tasks::board(&c.home, id)?;
            let mut out = Map::new();
            out.insert("project".into(), json!(id));
            out.extend(views::task(&b, &t, true));
            Ok(Value::Object(out))
        },
    ),
    tool(
        "update_task",
        "Update a task",
        "Change a task: title, description (replaces it whole), status (move it; a done category marks it done), priority, due date or labels (replace the list). Fields left out stay; an empty string clears priority or due.",
        Write,
        &[
            PROJECT,
            need("task", Text, "Task id"),
            may("title", Text, "New title; an empty string leaves the task without one, if it has a description"),
            may("description", Text, "New description in markdown (replaces the old one)"),
            STATUS,
            may("priority", Choice(&["high", "medium", "low", ""]), "Priority, or \"\" to clear"),
            may("due", Text, "Due date YYYY-MM-DD, or \"\" to clear"),
            may("labels", List(&Text), "The whole new label list"),
        ],
        |c| {
            let id = c.project();
            let b = tasks::board(&c.home, id)?;
            let tid = find_task(&b, &c.input["task"])?.id.clone();
            let mut input = Map::new();
            for (from, to) in [("title", "title"), ("description", "body")] {
                if c.has(from) {
                    input.insert(to.into(), json!(c.text(from)));
                }
            }
            if let Some(v) = c.input.get("status") {
                let status = v.as_str().map_or_else(|| if v.is_null() { String::new() } else { v.to_string() }, Into::into);
                input.insert("column".into(), json!(column_of(&b, &status)?));
            }
            for k in ["priority", "due"] {
                input.extend(clearable(c, k)?.map(|v| (k.to_string(), v)));
            }
            if c.has("labels") {
                input.insert("labels".into(), c.input["labels"].clone());
            }
            if input.is_empty() {
                return invalid("nothing to change");
            }
            let t = tasks::update(&c.home, id, &tid, &Value::Object(input))?;
            let b = tasks::board(&c.home, id)?;
            let mut out = Map::new();
            out.insert("project".into(), json!(id));
            out.extend(views::task(&b, &t, true));
            Ok(Value::Object(out))
        },
    ),
    tool(
        "add_comment",
        "Comment on a task",
        "Add a comment (markdown) to a task, signed with the user's name and this machine, and marked as written by you.",
        Write,
        &[PROJECT, need("task", Text, "Task id"), need("text", Text, "Comment in markdown")],
        |c| {
            let id = c.project();
            let tid = find_task(&tasks::board(&c.home, id)?, &c.input["task"])?.id.clone();
            let x = comments::add(&c.home, id, &tid, &json!({ "body": wanted(c, "text")? }))?;
            let mut out = Map::new();
            put(&mut out, json!({
                "project": id, "task": tid, "id": x.id, "author": x.author, "machine": x.machine, "created": x.created,
            }));
            made(&mut out, x.made_by.as_deref());
            Ok(Value::Object(out))
        },
    ),
    tool(
        "create_note",
        "Create a note",
        "Create a note (markdown). The path may include folders and ends in the title as the user should read it (\"ideas/Road map.md\"; \".md\" is added when missing); the file is named after it in kebab-case, and the answer has its path. Refused if a note there already has this title: use save_note to change one.",
        Write,
        &[PROJECT, need("path", Text, "Note path"), may("text", Text, "The note in markdown")],
        |c| {
            let body = given(c, "text")?.unwrap_or_default();
            let input = json!({ "path": note_name(wanted(c, "path")?), "body": body });
            let n = notes::create(&c.home, c.project(), &input)?;
            let mut out = Map::new();
            put(&mut out, json!({
                "project": c.project(), "path": n.path, "title": n.title, "modified": moment(n.mtime),
            }));
            made(&mut out, n.made_by.as_deref());
            Ok(Value::Object(out))
        },
    ),
    tool(
        "save_note",
        "Save a note",
        "Replace the whole text of a note that exists: read it with read_note, then send the changed text with the version read_note returned. If the note changed since (the user may be editing it), nothing is saved: read it again and merge.",
        Replaces,
        &[
            PROJECT,
            need("path", Text, "Note path from list_notes"),
            need("text", Text, "The note's new full text"),
            need("version", Number, "The version read_note returned"),
        ],
        |c| {
            let path = note_name(wanted(c, "path")?);
            notes::read(&c.home, c.project(), &json!(path))?; // must exist: this one never creates
            if !c.input["version"].is_number() {
                return invalid("version is required: read the note first");
            }
            let input = json!({ "path": path, "body": c.text("text"), "base": c.input["version"] });
            let n = notes::save(&c.home, c.project(), &input).map_err(|e| match e.code {
                Code::Stale => Error::new(Code::Stale, "the note changed since you read it; read it again, merge, and save"),
                _ => e,
            })?;
            let mtime = n["mtime"].as_f64().unwrap_or_default();
            Ok(json!({ "project": c.project(), "path": n["path"], "modified": moment(mtime) }))
        },
    ),
    tool(
        "list_saved_files",
        "List a project's saved files",
        "The files the user keeps with a project in Forge (reference images, documents, models), newest first, and the images inside its notes. Each has its full path on this machine: open it with your own tool. Not the project's source code.",
        Read,
        &[PROJECT, may("query", Text, "Only files whose path contains this text"), MADE_BY],
        |c| {
            let id = c.project();
            let query = given(c, "query")?.map(str::to_lowercase);
            let has = |path: &str| query.as_ref().is_none_or(|q| path.to_lowercase().contains(q));
            let mine = by_maker(c)?;
            let root = files::files_dir(&c.home, id)?;
            let files::List { entries, order, .. } = files::list(&c.home, id)?;
            let (folders, mut kept): (Vec<_>, Vec<_>) = entries.into_iter().partition(|e| e.kind == files::Kind::Folder);
            kept.retain(|e| mine(e.made_by.as_deref()) && has(&e.path));
            kept.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
            let total = kept.len();
            let shown: Vec<Value> = kept
                .iter()
                .take(200)
                .map(|e| {
                    let mut one = Map::new();
                    put(&mut one, json!({ "path": e.path, "file": root.join(&e.path), "size": e.size }));
                    made(&mut one, e.made_by.as_deref());
                    one.insert("modified".into(), json!(moment(e.mtime)));
                    Value::Object(one)
                })
                .collect();
            let mut images = Vec::new();
            for i in notes::images(&c.home, id)? {
                let note = i["note"].as_str();
                if query.is_none() || note.is_some_and(has) {
                    let file = notes::image_file(&c.home, id, i["name"].as_str().unwrap_or_default())?;
                    images.push(json!({ "file": file, "note": note }));
                }
            }
            let folders: Vec<String> = folders.into_iter().map(|e| e.path).collect();
            Ok(json!({ "files": shown, "total": total, "order": order, "folders": folders, "note_images": images }))
        },
    ),
    tool(
        "reveal_file",
        "Show a file or folder on the user's screen",
        "Opens the system's file manager (Explorer, Finder…) on this machine at a file or folder of a project, only when the user asks to see it there. Without a path, the project's folder in Forge.",
        Read,
        &[
            PROJECT,
            may("path", Text, "A path from list_saved_files, or \":notes\", \":tasks\", \":intents\" or \":code\" (the implementation folder), alone or followed by a path inside it"),
        ],
        |c| {
            let (at, folder) = explorer::on_disk(&c.home, c.project(), given(c, "path")?.unwrap_or_default())?;
            places::reveal(&at, folder == files::Kind::Folder)?;
            Ok(json!({ "shown": at }))
        },
    )
    .long(),
    tool(
        "save_file",
        "Save a file with a project",
        "Copy a file of this machine into the files a project keeps in Forge; the original stays. A name already taken gets a number. Files over 10 MB are not synced to the user's other machines.",
        Write,
        &[
            PROJECT,
            need("source", Text, "Full path of the file on this machine"),
            may("folder", Text, "One of the folders list_saved_files returned; without it, the top"),
            may("name", Text, "Name to give it, with its extension; without it, the file's own"),
        ],
        |c| {
            let id = c.project();
            wanted(c, "source")?;
            let source = source(c)?;
            let own = source.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let name = json!(given(c, "name")?.map_or(own, Into::into));
            let folder = json!(given(c, "folder")?);
            files::check_place(&c.home, id, &folder, &name)?;
            let arrived = files::copy_in(&c.home, &source)?;
            let _turn = writing();
            let saved = files::add(&c.home, id, &folder, &name, arrived)?;
            let at = files::files_dir(&c.home, id)?.join(saved["path"].as_str().unwrap_or_default());
            Ok(json!({ "project": id, "path": saved["path"], "size": saved["size"], "file": at }))
        },
    )
    .long(),
    tool(
        "create_file_folder",
        "Create a folder for saved files",
        "Create a folder among the files a project keeps in Forge. The folder it goes in must exist.",
        Write,
        &[PROJECT, need("path", Text, "The folder, e.g. \"references\" or \"references/city\"")],
        |c| {
            let path = files::add_folder(&c.home, c.project(), &json!(wanted(c, "path")?))?;
            Ok(json!({ "project": c.project(), "path": path }))
        },
    ),
    tool(
        "move_saved_file",
        "Move or rename a saved file",
        "Rename or move one of the files or folders a project keeps in Forge. Refused when the new name is taken.",
        Write,
        &[
            PROJECT,
            need("from", Text, "Path from list_saved_files"),
            need("to", Text, "The new path, with its folder (which must exist) and extension"),
            may("toProject", Scope, "Another project to move it to, or a loose scope; without it, the same project"),
        ],
        |c| {
            let to = if c.has("toProject") { c.text("toProject") } else { c.project() };
            let input = json!({
                "fromProject": c.project(), "toProject": to, "from": wanted(c, "from")?, "to": wanted(c, "to")?
            });
            Ok(json!({ "project": to, "path": files::transfer(&c.home, &input)? }))
        },
    ),
    tool(
        "order_saved_files",
        "Order saved files",
        "Set the order in which the files and folders of one folder show in Forge. What is left out goes first, newest first; an empty list drops the order.",
        Replaces,
        &[
            PROJECT,
            may("folder", Text, "The folder; without it, the top"),
            need("names", List(&Text), "Names in that folder, without its path"),
        ],
        |c| {
            let folder = json!(given(c, "folder")?);
            let order = files::reorder(&c.home, c.project(), &folder, &c.input["names"])?;
            Ok(json!({ "project": c.project(), "order": order }))
        },
    ),
    tool(
        "create_project",
        "Create a project",
        "Create a project with a name and a one-sentence description (up to 160 characters). Status active (default) or planned; optional deadline (YYYY-MM-DD), area and id (lowercase letters, numbers, hyphens; derived from the name when left out).",
        Write,
        &[
            need("name", Text, "Project name"),
            need("description", Text, "One sentence, up to 160 characters"),
            may("status", Choice(&["active", "planned"]), "Starting status"),
            may("deadline", Text, "Deadline, YYYY-MM-DD"),
            may("area", Text, "Area id (see list_areas)"),
            may("id", Text, "Project id"),
        ],
        |c| {
            wanted(c, "name")?;
            if crate::text::len(&settings::check_description(&json!(wanted(c, "description")?))?) > 160 {
                return invalid("the description takes up to 160 characters");
            }
            let status = given(c, "status")?.unwrap_or("active");
            if status != "active" && status != "planned" {
                return invalid("status is active or planned");
            }
            Ok(json!({ "id": create(c)?, "name": c.input["name"], "status": status }))
        },
    ),
    tool(
        "update_project",
        "Update a project",
        "Change a project's status (active, waiting, planned, paused, archived; waiting needs waiting_on), who or what it waits on, its deadline (an empty string clears it) or its name. Fields left out stay.",
        Write,
        &[
            PROJECT,
            may("status", Choice(STATUSES), "New status"),
            may("waitingOn", Text, "Who or what the project waits on, or \"\" to clear"),
            may("deadline", Text, "Deadline YYYY-MM-DD, or \"\" to clear"),
            may("name", Text, "New name"),
        ],
        |c| {
            let id = project_only(c)?;
            let mut patch = Map::new();
            if c.has("status") {
                patch.insert("status".into(), c.input["status"].clone());
            }
            for k in ["waitingOn", "deadline"] {
                patch.extend(clearable(c, k)?.map(|v| (k.to_string(), v)));
            }
            if c.has("name") {
                patch.insert("name".into(), json!(wanted(c, "name")?));
            }
            if patch.is_empty() {
                return invalid("nothing to change");
            }
            let find = || -> Result<_> { Ok(projects(&c.home, &views::all(&c.home)?).into_iter().find(|p| p.id == id)) };
            let on = patch.get("waitingOn").is_some_and(|v| !v.is_null());
            if patch.get("status").is_some_and(|s| s == "waiting")
                && !on
                && find()?.is_none_or(|p| p.waiting_on.is_none())
            {
                return invalid("waiting needs waiting_on: who or what is it waiting on?");
            }
            project::update(&c.home, id, &Value::Object(patch), None)?;
            let Some(p) = find()? else {
                return not_found(format!("project \"{id}\" could not be read"));
            };
            Ok(json!({
                "id": id, "name": p.name, "status": p.status, "waiting_on": p.waiting_on, "deadline": p.deadline
            }))
        },
    ),
    tool(
        "set_project_summary",
        "Set a project's summary",
        "Write the project's summary, as the Generate with AI button does: a headline (one line, up to 160 characters, where the project stands) and a short markdown text (a paragraph and a 2–4 item list). Base it on the project, its tasks and activity (get_project, list_tasks, get_activity). Replaces the current summary.",
        Replaces,
        &[
            PROJECT,
            need("headline", Text, "One line, up to 160 characters"),
            need("summary", Text, "Markdown: a short paragraph and a 2–4 item list"),
        ],
        |c| {
            let id = project_only(c)?;
            project::save_summary(&c.home, id, wanted(c, "headline")?, wanted(c, "summary")?, false)?;
            Ok(json!({ "id": id, "headline": c.input["headline"] }))
        },
    ),
    tool(
        "refresh_project_summary",
        "Write a project's summary again",
        "Have the AI chosen in Forge's settings write the project's summary again from its data, as the Update with AI button does. Takes up to a few minutes and spends that model, or the user's subscription: only when the user asks. To write it yourself, use set_project_summary.",
        Replaces,
        &[PROJECT, may("language", Choice(&["en", "pt"]), "Language of the text")],
        |c| {
            let id = project_only(c)?;
            let lang = c.input["language"].as_str().unwrap_or("en");
            let done = crate::projects::summary_run::write(&c.home, id, lang)?;
            Ok(json!({ "id": id, "headline": done.text.headline, "summary": done.text.summary, "model": done.model }))
        },
    )
    .long(),
    tool(
        "list_tools_installed",
        "List the programs Forge can use",
        "The programs of this machine that parts of Forge need (git, the agents, the GitHub and GitLab CLIs): which are installed, and where to read how to install the others. Forge installs none.",
        Read,
        &[],
        super::super::ai::programs,
    ),
    tool(
        "get_ai_model",
        "Get the AI model",
        "What Forge asks on this machine when it needs an AI (a project's summary): the user's own agent, with their subscription, or a model by API or on a local server. Also the agents that can be chosen.",
        Read,
        &[],
        super::super::ai::model_of,
    ),
    tool(
        "set_ai_model",
        "Choose the AI model",
        "Change what Forge asks when it needs an AI, only when the user asked for it: an agent installed here, or a provider with its address and model. An API key is never given here: the user sets it in Settings.",
        Sets,
        &[
            need(
                "provider",
                Choice(&["agent", "local", "openai", "anthropic", "gemini", "openrouter", "custom"]),
                "What answers",
            ),
            may("agent", Text, "With provider \"agent\": its id, from get_ai_model"),
            may("baseUrl", Text, "The server's address; left out, the provider's own"),
            may("model", Text, "The model's name, when it is not an agent"),
        ],
        super::super::ai::set_model,
    ),
    tool(
        "set_summary_validity",
        "Set how long a summary holds",
        "How long, in minutes, a project's AI summary holds before Forge writes it again when the user opens the project: 5 to 43200, or 0 for only when asked. With a project, for that one (null: as the general setting says); without, for every project.",
        Sets,
        &[need("minutes", Whole, "Minutes, 0 or null").or_null(), OWN_OR_ALL],
        |c| {
            if !c.has("project") {
                return Ok(json!({ "ttl_minutes": validity::write(&c.home, &c.input["minutes"])? }));
            }
            let id = project_only(c)?;
            let own = settings::write(&c.home, id, &json!({ "summaryTtl": c.input["minutes"] }), &[])?.summary_ttl;
            let minutes = own.unwrap_or_else(|| validity::read(&c.home));
            Ok(json!({ "id": id, "ttl_minutes": minutes, "of_its_own": own.is_some() }))
        },
    ),
    tool(
        "check_update",
        "Check for a Forge update",
        "Ask GitHub now whether a newer Forge release exists: the version here, the latest one, whether it is newer and its release notes page. Installs nothing.",
        Asks,
        &[],
        super::super::upkeep::check,
    ),
    tool(
        "install_update",
        "Install the newest Forge",
        "Download the newest Forge release, check it and replace the programs installed on this machine. Only when the user asks for it. What is running goes on in the old version until it ends.",
        Replaces,
        &[],
        super::super::upkeep::install,
    )
    .outside(),
];
