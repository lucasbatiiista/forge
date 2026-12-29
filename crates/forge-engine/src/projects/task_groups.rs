//! The Tasks widget's choices and the list they make.

use jiff::civil::Date;
use serde::Serialize;
use serde_json::Value;

use super::tasks::{Board, Category, Column, Task};
use crate::{
    clock,
    text::{collate, len, task_label, trim},
};

/// A status by its category; none: without a status.
pub const SHOWS: [&str; 4] = ["doing", "todo", "none", "done"];
pub const GROUPS: [&str; 5] = ["status", "project", "priority", "due", "none"];
pub const SORTS: [&str; 5] = ["priority", "due", "updated", "created", "title"];
pub const FIELDS: [&str; 5] = ["project", "priority", "due", "labels", "checklist"];
pub const PRIORITIES: [&str; 4] = ["high", "medium", "low", "none"];
pub const DUES: [&str; 5] = ["late", "today", "week", "later", "none"];
pub const MAKERS: [&str; 2] = ["ai", "user"];

/// An empty list of projects, priorities, dates, labels or makers is every one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Widget {
    pub show: Vec<&'static str>,
    pub group: &'static str,
    pub sort: &'static str,
    pub fields: Vec<&'static str>,
    pub projects: Vec<String>,
    pub priorities: Vec<&'static str>,
    pub due: Vec<&'static str>,
    pub labels: Vec<String>,
    pub made_by: Vec<&'static str>,
}

/// Anything not known is dropped, and what is missing takes its default.
pub fn clean(input: &Value) -> Widget {
    let some = |k: &str, all: &[&'static str], default: &[&'static str]| match input[k].as_array() {
        Some(list) => all.iter().copied().filter(|x| list.iter().any(|v| v == x)).collect(),
        None => default.to_vec(),
    };
    let one = |k: &str, all: &[&'static str]| all.iter().copied().find(|x| input[k] == *x);
    let words = |k: &str| {
        let mut out: Vec<String> = Vec::new();
        for w in input[k].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !w.is_empty() && len(w) <= 80 && out.len() < 100 && !out.iter().any(|x| x == w) {
                out.push(w.into());
            }
        }
        out
    };
    Widget {
        show: some("show", &SHOWS, &["doing", "todo", "none"]),
        group: one("group", &GROUPS).unwrap_or("status"),
        sort: one("sort", &SORTS).unwrap_or("priority"),
        fields: some("fields", &FIELDS, &["project", "priority", "due"]),
        projects: words("projects"),
        priorities: some("priorities", &PRIORITIES, &[]),
        due: some("due", &DUES, &[]),
        labels: words("labels"),
        made_by: some("madeBy", &MAKERS, &[]),
    }
}
impl Default for Widget {
    fn default() -> Self {
        clean(&Value::Null)
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Entry<'a> {
    pub project: &'a str,
    pub task: &'a Task,
    pub column: Option<&'a Column>,
    /// The status's place on its board.
    pub at: usize,
    pub show: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct Group<'a> {
    pub key: String,
    pub entries: Vec<Entry<'a>>,
}

/// A task whose status is gone shows in the first one, as on its board.
pub fn entries(boards: &[(String, Board)]) -> Vec<Entry<'_>> {
    let mut out = Vec::new();
    for (project, board) in boards {
        for task in &board.tasks {
            let at = board.columns.iter().position(|c| c.id == task.column).unwrap_or(0);
            let column = board.columns.get(at).filter(|_| !task.column.is_empty());
            out.push(Entry {
                project,
                task,
                column,
                at: column.map_or(0, |_| at),
                show: column.map_or("none", |c| c.category.as_str()),
            });
        }
    }
    out
}

/// The day a date starts with; one that no calendar has (30 February) goes on into the next month.
fn day(date: &str) -> Option<Date> {
    let mut parts = date.get(..10)?.split('-').map(str::parse::<i32>);
    let (y, m, d) = (parts.next()?.ok()?, parts.next()?.ok()? - 1, parts.next()?.ok()?);
    let first = Date::new((y + m.div_euclid(12)) as i16, (m.rem_euclid(12) + 1) as i8, 1).ok()?;
    first.checked_add(jiff::Span::new().days(d - 1)).ok()
}

pub fn due_of(due: Option<&str>, today: Date) -> &'static str {
    let Some(due) = due.and_then(day) else { return "none" };
    match clock::days_between(today, due) {
        ..0 => "late",
        0 => "today",
        1..=7 => "week",
        _ => "later",
    }
}

/// Everything but the status, so the quick filters can say how many each has.
pub fn matching<'a>(entries: &[Entry<'a>], w: &Widget, text: &str, today: Date) -> Vec<Entry<'a>> {
    let q = trim(text).to_lowercase();
    let any = |list: &[&str], v: &str| list.is_empty() || list.contains(&v);
    let is = |e: &&Entry| {
        let t = e.task;
        (w.projects.is_empty() || w.projects.iter().any(|p| p == e.project))
            && any(&w.priorities, t.priority.as_deref().unwrap_or("none"))
            && any(&w.due, due_of(t.due.as_deref(), today))
            && any(&w.made_by, if t.made_by.is_some() { "ai" } else { "user" })
            && (w.labels.is_empty() || w.labels.iter().any(|l| t.labels.contains(l)))
            && (q.is_empty() || t.title.to_lowercase().contains(&q) || t.body.to_lowercase().contains(&q))
    };
    entries.iter().filter(is).copied().collect()
}

/// With none chosen, every one shows.
pub fn shown<'a>(entries: &[Entry<'a>], w: &Widget) -> Vec<Entry<'a>> {
    let is = |e: &&Entry| w.show.is_empty() || w.show.contains(&e.show);
    entries.iter().filter(is).copied().collect()
}

/// `name_of`: a status as it is read, so the same one of two projects makes one group. Done tasks are always the newest
/// first: what was finished last is what one looks for.
pub fn grouped<'a>(
    entries: &[Entry<'a>],
    w: &Widget,
    name_of: impl Fn(&Column) -> String,
    today: Date,
) -> Vec<Group<'a>> {
    let newest = |a: &str, b: &str| clock::parse(b).unwrap_or(0).cmp(&clock::parse(a).unwrap_or(0));
    let rank = |t: &Task| {
        PRIORITIES
            .iter()
            .position(|p| t.priority.as_deref().unwrap_or("none") == *p)
    };
    let due = |t: &Task| t.due.as_deref().and_then(day).unwrap_or(Date::MAX);
    let mut sorted = entries.to_vec();
    sorted.sort_by(|a, b| {
        let done = |e: &Entry| e.show == Category::Done.as_str();
        let (x, y) = (a.task, b.task);
        let chosen = || match w.sort {
            _ if done(a) => std::cmp::Ordering::Equal,
            "priority" => rank(x).cmp(&rank(y)),
            "due" => due(x).cmp(&due(y)),
            "created" => newest(&x.created, &y.created),
            "title" => collate(&task_label(&x.title, &x.body, 300), &task_label(&y.title, &y.body, 300)),
            _ => std::cmp::Ordering::Equal,
        };
        done(a)
            .cmp(&done(b))
            .then_with(chosen)
            .then_with(|| newest(&x.updated, &y.updated))
    });
    let key_of = |e: &Entry| match w.group {
        "status" => e.column.map_or("none".into(), |c| format!("{}/{}", e.show, name_of(c))),
        "project" => e.project.to_string(),
        "priority" => e.task.priority.clone().unwrap_or_else(|| "none".into()),
        "due" => due_of(e.task.due.as_deref(), today).into(),
        _ => String::new(),
    };
    // two projects may write a status with another case
    let same = |a: &str, b: &str| a.to_lowercase() == b.to_lowercase();
    let mut out: Vec<Group> = Vec::new();
    for e in sorted {
        let key = key_of(&e);
        match out.iter_mut().find(|g| same(&g.key, &key)) {
            Some(g) => g.entries.push(e),
            None => out.push(Group { key, entries: vec![e] }),
        }
    }
    // statuses: by category, then where each sits on its board; projects: in the order they came
    let index = |all: &[&str], v: &str| all.iter().position(|x| *x == v).unwrap_or(0);
    out.sort_by_cached_key(|g| match w.group {
        "status" => {
            let places = g.entries.iter().map(|e| index(&SHOWS, e.show) * 1000 + e.at);
            places.min().unwrap_or(0)
        }
        "priority" => index(&PRIORITIES, &g.key),
        "due" => index(&DUES, &g.key),
        _ => entries.iter().position(|e| e.project == g.key).unwrap_or(0),
    });
    out
}
