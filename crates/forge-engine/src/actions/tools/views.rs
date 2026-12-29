//! How an agent sees what Forge keeps: names beside ids, and only what a conversation uses.

use std::path::Path;

use serde_json::{Map, Value, json};

use super::super::Context;
use crate::{
    clock,
    error::{Result, invalid, not_found},
    projects::{
        areas, compute, home,
        project::{self, Raw},
        pulse::Status,
        tasks::{self, Board, Category, Task},
    },
    text::task_label,
};

// ---------- what was asked ----------

/// Absent, null and empty are the same.
pub fn given<'a>(c: &'a Context, name: &str) -> Result<Option<&'a str>> {
    match &c.input[name] {
        Value::Null => Ok(None),
        Value::String(s) if s.is_empty() => Ok(None),
        Value::String(s) => Ok(Some(s)),
        _ => invalid(format!("{} must be text", super::schema::cased(name, '_'))),
    }
}

/// `given`, and refused when it is not there.
pub fn wanted<'a>(c: &'a Context, name: &str) -> Result<&'a str> {
    match given(c, name)? {
        Some(s) => Ok(s),
        None => invalid(format!("{} is required", super::schema::cased(name, '_'))),
    }
}

/// None: it stays as it is. Null: it goes away.
pub fn clearable(c: &Context, name: &str) -> Result<Option<Value>> {
    match c.input.get(name) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(Value::Null)),
        Some(Value::String(s)) if s.is_empty() => Ok(Some(Value::Null)),
        Some(Value::String(s)) => Ok(Some(json!(s))),
        Some(_) => invalid(format!("{} must be text or null", super::schema::cased(name, '_'))),
    }
}

pub fn limit(c: &Context, default: usize, max: usize) -> Result<usize> {
    match &c.input["limit"] {
        Value::Null => Ok(default),
        v => match v.as_f64() {
            Some(n) if n.fract() == 0.0 && n >= 1.0 => Ok((n as usize).min(max)),
            _ => invalid("limit must be a positive integer"),
        },
    }
}

/// Only what agents created, or only what the user did.
pub fn by_maker(c: &Context) -> Result<impl Fn(Option<&str>) -> bool + use<>> {
    let ai = match given(c, "madeBy")? {
        None => None,
        Some("ai") => Some(true),
        Some("user") => Some(false),
        Some(_) => return invalid("made_by is ai or user"),
    };
    Ok(move |by: Option<&str>| ai.is_none_or(|ai| by.is_some_and(|b| !b.is_empty()) == ai))
}

// ---------- projects ----------

pub fn project_only(c: &Context) -> Result<&str> {
    if areas::is_loose(c.project()) {
        return invalid("a loose scope is not a project");
    }
    Ok(c.project())
}

/// Every project, each by the limits of its own area.
pub fn projects(home_dir: &Path, raw: &[Raw]) -> Vec<compute::ProjectView> {
    let all = areas::read(home_dir);
    home::by_area(home_dir, raw, &clock::now(), true, &all, areas::ALL_AREAS).projects
}

/// Whose tasks and notes count: no project, and the projects not archived.
pub fn live(home: &Path, raw: &[Raw]) -> Vec<String> {
    let mut out = areas::loose_ids(home);
    let open = raw.iter().filter(|p| p.pulse.status != Some(Status::Archived));
    out.extend(open.map(|p| p.id.clone()));
    out
}

pub fn scope_name(home: &Path, raw: &[Raw], id: &str) -> String {
    if areas::is_loose(id) {
        let all = areas::read(home);
        let area = all.iter().find(|a| areas::loose_id(&a.id) == id);
        return match area.map(|a| a.name.as_str()).filter(|n| !n.is_empty()) {
            Some(name) => format!("No project · {name}"),
            None => "No project".into(),
        };
    }
    raw.iter()
        .find(|p| p.id == id)
        .and_then(|p| p.pulse.name.clone())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| id.into())
}

// ---------- tasks ----------

fn category_name(c: Category) -> &'static str {
    match c {
        Category::Todo => "To do",
        Category::Doing => "In progress",
        Category::Done => "Done",
    }
}
fn shown_as(c: &tasks::Column) -> &str {
    c.name.as_deref().unwrap_or_else(|| category_name(c.category))
}

pub fn column_name<'a>(b: &'a Board, id: &'a str) -> &'a str {
    match b.columns.iter().find(|c| c.id == id) {
        Some(c) => shown_as(c),
        None if id.is_empty() => "No status",
        None => id,
    }
}

pub fn category(b: &Board, id: &str) -> Option<Category> {
    b.columns.iter().find(|c| c.id == id).map(|c| c.category)
}

/// A status by its id, its name, a category or "" for none.
pub fn column_of(b: &Board, status: &str) -> Result<String> {
    let v = crate::text::trim(status).to_lowercase();
    if v.is_empty() || v == "none" || v == "no status" {
        return Ok(String::new());
    }
    let one = |f: &dyn Fn(&tasks::Column) -> bool| b.columns.iter().find(|c| f(c));
    let hit = one(&|c| c.id == v)
        .or_else(|| one(&|c| shown_as(c).to_lowercase() == v))
        .or_else(|| one(&|c| c.category.as_str() == v || category_name(c.category).to_lowercase() == v));
    match hit {
        Some(c) => Ok(c.id.clone()),
        None => {
            let known: Vec<String> = b
                .columns
                .iter()
                .map(|c| format!("{} ({})", c.id, shown_as(c)))
                .collect();
            invalid(format!(
                "no status \"{status}\"; this board has: {}, or \"\" for no status",
                known.join(", ")
            ))
        }
    }
}

pub fn put(to: &mut Map<String, Value>, more: Value) {
    if let Value::Object(more) = more {
        to.extend(more);
    }
}

/// An item an agent created says which one; without it, the user created it.
pub fn made(to: &mut Map<String, Value>, by: Option<&str>) {
    if let Some(by) = by.filter(|b| !b.is_empty()) {
        to.insert("made_by".into(), json!(by));
    }
}

pub fn task(b: &Board, t: &Task, with_body: bool) -> Map<String, Value> {
    let mut out = Map::new();
    put(
        &mut out,
        json!({
            "id": t.id, "title": t.title, "status": column_name(b, &t.column), "status_id": t.column,
            "category": category(b, &t.column), "priority": t.priority, "due": t.due, "labels": t.labels,
        }),
    );
    if let Some((done, total)) = tasks::checklist(&t.body).filter(|(_, total)| *total > 0) {
        out.insert("checklist".into(), json!({ "done": done, "total": total }));
    }
    put(
        &mut out,
        json!({ "comments": t.comments.unwrap_or(0), "created": t.created, "updated": t.updated }),
    );
    made(&mut out, t.made_by.as_deref());
    if with_body {
        out.insert("description".into(), json!(t.body));
    } else if t.title.is_empty() {
        // without a title, the start of the description is what tells it apart in a list
        out.insert("excerpt".into(), json!(task_label(&t.title, &t.body, 200)));
    }
    out
}

/// By status, then as the user ordered them.
pub fn ordered(b: &Board) -> Vec<&Task> {
    let rank = |t: &Task| b.columns.iter().position(|c| c.id == t.column).map_or(-1, |i| i as i64);
    let mut out: Vec<&Task> = b.tasks.iter().collect();
    let order = |t: &Task| t.order.as_f64().unwrap_or(0.0);
    out.sort_by(|x, y| rank(x).cmp(&rank(y)).then(order(x).total_cmp(&order(y))));
    out
}

pub fn find_task<'a>(b: &'a Board, id: &Value) -> Result<&'a Task> {
    let shown = id.as_str().map_or_else(|| id.to_string(), Into::into);
    match b.tasks.iter().find(|t| Some(t.id.as_str()) == id.as_str()) {
        Some(t) => Ok(t),
        None => not_found(format!("no task \"{shown}\" here")),
    }
}

/// A task with where it is.
pub fn placed(project: &str, name: &str, task: Map<String, Value>) -> Value {
    let mut out = Map::new();
    put(&mut out, json!({ "project": project, "project_name": name }));
    out.extend(task);
    Value::Object(out)
}

pub fn moment(ms: f64) -> String {
    jiff::Timestamp::from_millisecond(ms as i64).map_or_else(|_| String::new(), clock::iso_utc)
}

pub fn note_name(path: &str) -> String {
    if path.to_lowercase().ends_with(".md") {
        path.into()
    } else {
        format!("{path}.md")
    }
}

pub fn all(home: &Path) -> Result<Vec<Raw>> {
    project::list(home)
}
