//! A project's tasks and its board, in Forge's own open format:
//! - `tasks/<name>.md`: one file per task, called like the task and renamed with it; YAML frontmatter and the description
//!   in markdown as the body;
//! - `tasks/board.yaml`: the statuses (board columns), in order; the category (todo | doing | done) says what counts as
//!   progress.
//!
//! One file per task, so two machines editing different tasks never conflict in the sync (D185, D186). A task's place in
//! its column is a fractional `order`, so moving a card rewrites only that card. A task with `column: ""` has no status
//! yet and counts as open.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    activity,
    areas::{read_yaml, scope},
    comments,
    names::{find_task_file, free_slug, id_of, is_task_id, name_old_files, name_task, task_slug},
};
use crate::{
    clock,
    config::user_name,
    disk,
    error::*,
    formats::{from_f64, yaml},
    ids::new_id,
    maker, re,
    text::{collate, front_matter, json as compact, len, one_line, quoted, task_label, trim, trim_end},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Todo,
    Doing,
    Done,
}

impl Category {
    fn of(v: &Value) -> Option<Self> {
        Self::deserialize(v).ok()
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::Doing => "doing",
            Self::Done => "done",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Column {
    pub id: String,
    /// None: the default name, in the page's language.
    pub name: Option<String>,
    pub category: Category,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub column: String,
    pub order: serde_json::Number,
    pub priority: Option<String>,
    pub due: Option<String>,
    pub labels: Vec<String>,
    pub body: String,
    pub created: String,
    pub updated: String,
    /// The agent that created it; none: the user.
    pub made_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comments: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub columns: Vec<Column>,
    pub tasks: Vec<Task>,
    /// Where the "No status" group sits among the statuses (0: before the first).
    pub loose_at: usize,
}

const PRIORITIES: [&str; 3] = ["low", "medium", "high"];
const LABELS_MAX: usize = 8;
const LABEL_MAX: usize = 24;
const TITLE_MAX: usize = 200;
const BODY_MAX: usize = 20_000;
const COLUMNS_MAX: usize = 12;
const NAME_MAX: usize = 40;
const REF_MAX: usize = 120; // what the activity keeps of a task without a title

fn is_column_id(id: &str) -> bool {
    re!("^[a-z0-9][a-z0-9-]{0,31}$").is_match(id)
}

fn tasks_dir(home: &Path, id: &str) -> Result<PathBuf> {
    Ok(scope(home, id)?.join("tasks"))
}

fn task_file(dir: &Path, tid: &str) -> Result<PathBuf> {
    find_task_file(dir, tid).map_or_else(|| not_found(format!("no task \"{tid}\"")), Ok)
}

// ---------- reading ----------

pub fn default_columns() -> Vec<Column> {
    [Category::Todo, Category::Doing, Category::Done]
        .map(|category| Column {
            id: category.as_str().into(),
            name: None,
            category,
        })
        .to_vec()
}

/// An older `board.yaml` has `done: true | false` instead of a category.
fn category_of(category: &Value, done: &Value, id: &str) -> Category {
    Category::of(category).unwrap_or(match (done, id) {
        (Value::Bool(true), _) => Category::Done,
        (_, "doing") => Category::Doing,
        _ => Category::Todo,
    })
}

fn read_columns(dir: &Path) -> (Vec<Column>, usize) {
    let data = Value::Object(read_yaml(&dir.join("board.yaml")));
    let mut columns: Vec<Column> = data["columns"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let id = c["id"].as_str().filter(|id| is_column_id(id))?;
            Some(Column {
                id: id.into(),
                name: c["name"].as_str().map(trim).filter(|n| !n.is_empty()).map(Into::into),
                category: category_of(&c["category"], &c["done"], id),
            })
        })
        .collect();
    if columns.is_empty() {
        columns = default_columns();
    }
    let at = data["no_status_at"].as_i64().unwrap_or(0).max(0) as usize;
    let at = at.min(columns.len());
    (columns, at)
}

/// What a person left around the text of a file: blank lines before it, spaces after it.
pub(super) fn body_in(body: &str) -> String {
    trim_end(body.trim_start_matches('\n')).to_string()
}

fn parse_task(tid: &str, text: &str) -> Option<Task> {
    let (head, body) = front_matter(text)?;
    let fm = yaml::parse(head).ok()?;
    let title = match &fm["title"] {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        _ => return None,
    };
    let word = |k: &str| fm[k].as_str().unwrap_or_default().to_string();
    Some(Task {
        id: tid.into(),
        title,
        column: word("column"),
        order: fm["order"].as_number().cloned().unwrap_or_else(|| 0.into()),
        priority: Some(word("priority")).filter(|p| PRIORITIES.contains(&p.as_str())),
        due: Some(word("due")).filter(|d| clock::is_day(d)),
        labels: fm["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|l| Some(trim(l.as_str()?)).filter(|l| !l.is_empty()).map(Into::into))
            .take(LABELS_MAX)
            .collect(),
        body: body_in(body),
        created: word("created"),
        updated: word("updated"),
        made_by: maker::made_by_in(fm.get("made_by")),
        comments: None,
    })
}

/// 3, never 3.0
fn whole(n: f64) -> serde_json::Number {
    from_f64(n).as_number().cloned().unwrap_or_else(|| 0.into())
}
fn position(t: &Task) -> f64 {
    t.order.as_f64().unwrap_or(0.0)
}

pub fn board(home: &Path, id: &str) -> Result<Board> {
    let dir = tasks_dir(home, id)?;
    let (columns, loose_at) = read_columns(&dir);
    let mut tasks: Vec<Task> = Vec::new();
    let comments = comments::counts(&dir);
    for f in disk::markdown(&dir) {
        let text = disk::text(&dir.join(&f));
        let Some(mut task) = id_of(&f, &text, is_task_id).and_then(|tid| parse_task(&tid, &text)) else {
            continue;
        };
        if tasks.iter().any(|t| t.id == task.id) {
            continue; // a copy of a file made by hand has the same id
        }
        if !task.column.is_empty() && !columns.iter().any(|c| c.id == task.column) {
            task.column.clone_from(&columns[0].id); // a column removed elsewhere: show it in the first
        }
        task.comments = Some(comments.get(&task.id).copied().unwrap_or(0));
        tasks.push(task);
    }
    tasks.sort_by(|a, b| {
        position(a)
            .total_cmp(&position(b))
            .then_with(|| collate(&a.created, &b.created))
    });
    Ok(Board {
        columns,
        tasks,
        loose_at,
    })
}

/// Files called by their ids, from before they had names: once, when Forge starts. A scope that fails stays as it was.
pub fn name_old(home: &Path, ids: &[String]) {
    for id in ids {
        if let Err(e) = tasks_dir(home, id).and_then(|dir| name_old_files(&dir)) {
            eprintln!("tasks of {id}: {e}");
        }
    }
}

// ---------- writing ----------

fn render(t: &Task) -> String {
    let mut head = vec![
        format!("id: {}", quoted(&t.id)),
        format!("title: {}", quoted(&t.title)),
        format!("column: {}", quoted(&t.column)),
        format!("order: {}", crate::formats::number(&t.order)),
    ];
    head.extend(t.priority.as_ref().map(|p| format!("priority: {}", quoted(p))));
    head.extend(t.due.as_ref().map(|d| format!("due: {}", quoted(d))));
    if !t.labels.is_empty() {
        head.push(format!("labels: {}", compact(&json!(t.labels))));
    }
    head.push(format!("created: {}", quoted(&t.created)));
    head.push(format!("updated: {}", quoted(&t.updated)));
    head.extend(t.made_by.as_ref().map(|m| format!("made_by: {}", quoted(m))));
    let body = if t.body.is_empty() {
        String::new()
    } else {
        format!("\n{}\n", t.body)
    };
    format!("---\n{}\n---\n{body}", head.join("\n"))
}

/// Puts on the task what the input has, checked; the rest stays.
fn apply(task: &mut Task, input: &Value, columns: &[Column]) -> Result<()> {
    if let Some(v) = input.get("title") {
        let Some(title) = v.as_str() else {
            return invalid("the title is a text");
        };
        if len(title) > TITLE_MAX {
            return invalid(format!("the title takes up to {TITLE_MAX} characters"));
        }
        task.title = one_line(title);
    }
    if let Some(v) = input.get("column") {
        match v
            .as_str()
            .filter(|c| c.is_empty() || columns.iter().any(|x| x.id == *c))
        {
            Some(c) => task.column = c.into(),
            None => return invalid("unknown column"),
        }
    }
    if let Some(v) = input.get("order") {
        match v.as_f64() {
            Some(n) => task.order = whole(n),
            None => return invalid("invalid order"),
        }
    }
    if let Some(v) = input.get("priority") {
        task.priority = match v {
            Value::Null => None,
            Value::String(p) if PRIORITIES.contains(&p.as_str()) => Some(p.clone()),
            _ => return invalid("priority is low, medium or high"),
        };
    }
    if let Some(v) = input.get("due") {
        task.due = match v {
            Value::Null => None,
            Value::String(d) if d.is_empty() => None,
            Value::String(d) if clock::is_day(d) && clock::parse(d).is_some() => Some(d.clone()),
            _ => return invalid("the due date is YYYY-MM-DD"),
        };
    }
    if let Some(v) = input.get("labels") {
        let words: Option<Vec<&str>> = v.as_array().and_then(|l| l.iter().map(Value::as_str).collect());
        let Some(words) = words else {
            return invalid("labels are a list of words");
        };
        let mut labels: Vec<String> = Vec::new();
        for label in words.into_iter().map(one_line).filter(|l| !l.is_empty()) {
            if len(&label) > LABEL_MAX {
                return invalid(format!("a label takes up to {LABEL_MAX} characters"));
            }
            if !labels.iter().any(|l| l.to_lowercase() == label.to_lowercase()) {
                labels.push(label);
            }
        }
        if labels.len() > LABELS_MAX {
            return invalid(format!("a task takes up to {LABELS_MAX} labels"));
        }
        task.labels = labels;
    }
    if let Some(v) = input.get("body") {
        match v.as_str().filter(|b| len(b) <= BODY_MAX) {
            Some(b) => task.body = trim_end(b).into(),
            None => return invalid(format!("the description takes up to {BODY_MAX} characters")),
        }
    }
    // a title is optional; with neither a title nor a description there would be nothing to show
    if task.title.is_empty() && trim(&task.body).is_empty() {
        return invalid("a task needs a title or a description");
    }
    Ok(())
}

fn ref_of(t: &Task) -> Value {
    json!({ "task": t.id, "title": task_label(&t.title, &t.body, REF_MAX) })
}

/// Creates a task, at the end of its column unless an order is given. An id, a date and an author are taken only to
/// restore a task just deleted (Undo).
pub fn create(home: &Path, id: &str, input: &Value) -> Result<Task> {
    let dir = tasks_dir(home, id)?;
    let Board { columns, tasks, .. } = board(home, id)?;
    let restored = input["id"].as_str().filter(|t| is_task_id(t));
    let tid = restored.map_or_else(|| new_id('t'), Into::into);
    let now = clock::iso_local(&clock::now());
    let first = columns
        .iter()
        .find(|c| c.category == Category::Todo)
        .unwrap_or(&columns[0]);
    let mut task = Task {
        id: tid,
        title: String::new(),
        column: first.id.clone(),
        order: 0.into(),
        priority: None,
        due: None,
        labels: Vec::new(),
        body: String::new(),
        created: input["created"]
            .as_str()
            .filter(|c| !c.is_empty())
            .unwrap_or(&now)
            .into(),
        updated: now.clone(),
        made_by: maker::agent_now().or_else(|| restored.and_then(|_| maker::made_by_in(input.get("madeBy")))),
        comments: None,
    };
    apply(&mut task, input, &columns)?;
    if find_task_file(&dir, &task.id).is_some() {
        return Err(Error::new(Code::Exists, "the task already exists"));
    }
    if input.get("order").is_none() {
        let last = tasks.iter().rfind(|t| t.column == task.column);
        task.order = whole(last.map_or(1.0, |t| position(t).floor() + 1.0));
    }
    fs::create_dir_all(&dir)?;
    fs::write(
        dir.join(free_slug(&dir, &task_slug(&task.title, &task.body), ".md")),
        render(&task),
    )?;
    let kind = if restored.is_some() {
        "task.restored"
    } else {
        "task.created"
    };
    activity::log(home, id, json!({ "kind": kind, "ref": ref_of(&task) }));
    Ok(task)
}

/// `base_body`: the description the change was written on; refused when it is another one by now.
pub fn update(home: &Path, id: &str, tid: &str, input: &Value) -> Result<Task> {
    let dir = tasks_dir(home, id)?;
    let file = task_file(&dir, tid)?;
    let Some(current) = parse_task(tid, &disk::read(&file)?) else {
        return invalid("the task file is not valid; fix it by hand first");
    };
    if input["base_body"]
        .as_str()
        .is_some_and(|b| trim_end(b) != trim_end(&current.body))
    {
        return Err(Error::new(Code::Stale, "the description changed elsewhere"));
    }
    let mut next = current.clone();
    apply(&mut next, input, &read_columns(&dir).0)?;
    next.updated = clock::iso_local(&clock::now());
    fs::write(&file, render(&next))?;
    if task_slug(&next.title, &next.body) != task_slug(&current.title, &current.body) {
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        name_task(&dir, &name, tid, &next.title, &next.body, true)?;
    }
    if next.column != current.column {
        activity::log(
            home,
            id,
            json!({ "kind": "task.status", "ref": ref_of(&next), "from": current.column, "to": next.column }),
        );
    }
    // the order alone (a drag inside a column) is not activity
    let fields: Vec<&str> = [
        ("title", next.title != current.title),
        ("body", next.body != current.body),
        ("priority", next.priority != current.priority),
        ("due", next.due != current.due),
        ("labels", next.labels != current.labels),
    ]
    .into_iter()
    .filter_map(|(k, changed)| changed.then_some(k))
    .collect();
    if !fields.is_empty() {
        activity::log(
            home,
            id,
            json!({ "kind": "task.edited", "ref": ref_of(&next), "fields": fields }),
        );
    }
    Ok(next)
}

/// The task as it was, for Undo; only its id when the file could not be read.
pub fn delete(home: &Path, id: &str, tid: &str) -> Result<Value> {
    let file = task_file(&tasks_dir(home, id)?, tid)?;
    let task = parse_task(tid, &disk::read(&file)?);
    fs::remove_file(&file)?;
    let r = task.as_ref().map_or_else(|| json!({ "task": tid }), ref_of);
    activity::log(home, id, json!({ "kind": "task.deleted", "ref": r }));
    Ok(task.map_or_else(|| json!({ "id": tid }), |t| json!(t)))
}

/// Replaces the statuses. One that goes away takes its tasks to `moveTo` (required when it has any).
pub fn write_columns(home: &Path, id: &str, input: &Value) -> Result<Board> {
    let dir = tasks_dir(home, id)?;
    let Some(list) = input["columns"].as_array().filter(|l| !l.is_empty()) else {
        return invalid("a board needs at least one column");
    };
    if list.len() > COLUMNS_MAX {
        return invalid(format!("up to {COLUMNS_MAX} columns"));
    }
    let mut columns: Vec<Column> = Vec::new();
    for c in list {
        let cid = c["id"]
            .as_str()
            .filter(|cid| is_column_id(cid) && !columns.iter().any(|x| x.id == *cid));
        let Some(cid) = cid else {
            return invalid("invalid column id");
        };
        let name = match &c["name"] {
            Value::Null => None,
            Value::String(n) if !trim(n).is_empty() && len(n) <= NAME_MAX => Some(trim(n).to_string()),
            _ => return invalid(format!("a column name takes 1 to {NAME_MAX} characters")),
        };
        if c.get("category").is_some_and(|v| Category::of(v).is_none()) {
            return invalid("a status category is todo, doing or done");
        }
        columns.push(Column {
            id: cid.into(),
            name,
            category: category_of(&c["category"], &c["done"], cid),
        });
    }
    let before = board(home, id)?;
    let at = match input.get("looseAt") {
        None => before.loose_at,
        Some(v) => match v.as_u64() {
            Some(n) => n as usize,
            None => return invalid("invalid position for No status"),
        },
    };
    let at = at.min(columns.len());
    let has = |cid: &str| columns.iter().any(|c| c.id == cid);
    let orphans: Vec<&Task> = before
        .tasks
        .iter()
        .filter(|t| !t.column.is_empty() && !has(&t.column))
        .collect();
    if !orphans.is_empty() && !input["moveTo"].as_str().is_some_and(has) {
        return invalid("the removed column has tasks: say where they go");
    }
    fs::create_dir_all(&dir)?;
    let mut text = String::from("columns:\n");
    for c in &columns {
        text.push_str(&format!("  - id: {}\n", c.id));
        if let Some(name) = &c.name {
            text.push_str(&format!("    name: {}\n", quoted(name)));
        }
        text.push_str(&format!("    category: {}\n", c.category.as_str()));
    }
    if at > 0 {
        text.push_str(&format!("no_status_at: {at}\n"));
    }
    fs::write(dir.join("board.yaml"), text)?;
    // only a change of the statuses themselves, not the position of "No status"
    if before.columns != columns {
        activity::log(home, id, json!({ "kind": "board.statuses" }));
    }
    for t in orphans {
        update(home, id, &t.id, &json!({ "column": input["moveTo"] }))?; // after the board, so the target exists
    }
    board(home, id)
}

// ---------- summaries and live updates ----------

/// "- [ ] a / - [x] b" in a description: done and total.
pub fn checklist(body: &str) -> Option<(usize, usize)> {
    let items: Vec<bool> = re!(r"(?m)^\s*[-*] \[( |x|X)\]")
        .captures_iter(body)
        .map(|m| !m[1].starts_with(' '))
        .collect();
    (!items.is_empty()).then(|| (items.iter().filter(|d| **d).count(), items.len()))
}

/// Open and done.
pub fn summary(home: &Path, id: &str) -> (usize, usize) {
    let Ok(board) = board(home, id) else { return (0, 0) };
    let is_done = |t: &&Task| {
        board
            .columns
            .iter()
            .any(|c| c.id == t.column && c.category == Category::Done)
    };
    let done = board.tasks.iter().filter(is_done).count();
    (board.tasks.len() - done, done)
}

/// Changes when a task or the board is added, removed or edited.
pub fn signature(scope: &Path) -> String {
    let dir = scope.join("tasks");
    if !dir.exists() {
        return String::new();
    }
    let names = disk::names(&dir);
    let newest = names
        .iter()
        .map(|f| disk::mtime(&dir.join(f)))
        .fold(disk::mtime(&dir), f64::max);
    format!("{}:{newest}:{}", names.len(), comments::signature(&dir))
}

/// Who writes on this machine.
pub(super) fn author(home: &Path) -> String {
    user_name(home).unwrap_or_default()
}
