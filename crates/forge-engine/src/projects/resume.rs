//! What "Where you left off" offers to go on with: the unfinished things last worked on, not the projects.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    notes::Recent,
    tasks::{Category, Column, Task},
};
use crate::{clock, re, text::plain_line};

/// Where an intent stands for the user; "later" and "done" leave nothing to go on with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Standing {
    Waiting,
    Running,
    Ready,
    Later,
    Done,
}

/// How far a checklist went, and the first item still open, without its marks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Step {
    pub done: usize,
    pub total: usize,
    pub next: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Item<'a> {
    Task {
        project: &'a str,
        at: f64,
        task: &'a Task,
        category: &'static str,
        step: Option<Step>,
    },
    Note {
        project: &'a str,
        at: f64,
        note: &'a Recent,
    },
    Intent {
        project: &'a str,
        at: f64,
        intent: &'a Value,
        standing: Standing,
    },
}
impl Item<'_> {
    fn at(&self) -> f64 {
        match self {
            Self::Task { at, .. } | Self::Note { at, .. } | Self::Intent { at, .. } => *at,
        }
    }
    fn project(&self) -> &str {
        match self {
            Self::Task { project, .. } | Self::Note { project, .. } | Self::Intent { project, .. } => project,
        }
    }
    fn is_like(&self, other: &Self) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Next<'a> {
    pub project: &'a str,
    pub task: &'a Task,
}

#[derive(Debug, Clone, Serialize)]
pub struct Resume<'a> {
    pub items: Vec<Item<'a>>,
    /// What to start, when little was left halfway.
    pub next: Vec<Next<'a>>,
}

/// Everything it chooses from.
#[derive(Debug, Clone, Copy, Default)]
pub struct From<'a> {
    /// The ones in motion, loose ones included, each with its board.
    pub projects: &'a [(String, super::tasks::Board)],
    /// Project, task and date of each comment.
    pub comments: &'a [(String, String, String)],
    pub notes: &'a [Recent],
    /// Each as it is answered (`ref`, `project`, `status`, `children`, `parent`, `created`, `last`), and where it stands.
    pub intents: &'a [(Value, Standing)],
    /// Milliseconds since 1970.
    pub now: i64,
}

const RESUME_MAX: usize = 6;
const KIND_MAX: usize = 3; // of the same kind, even when there is nothing else
const NOTE_MS: f64 = 14.0 * 86_400_000.0; // a note has no end of its own: of the older ones, only the last shows
const TOUCHED_MS: i64 = 60_000; // changed later than this after it was made: someone worked on it
const FEW: usize = 3; // with less than this to go on with, what to start next shows too

pub fn step_of(body: &str) -> Option<Step> {
    let mut open = Vec::new();
    let mut total = 0;
    for m in re!(r"(?m)^\s*[-*] \[( |x|X)\] ?(.*)$").captures_iter(body) {
        total += 1;
        if &m[1] == " " {
            open.push(plain_line(&m[2]));
        }
    }
    (total > 0).then(|| Step {
        done: total - open.len(),
        total,
        next: open.into_iter().next().filter(|s| !s.is_empty()),
    })
}

fn time(date: &str) -> i64 {
    clock::parse(date).unwrap_or(0)
}

/// One without a status is open, but neither to do nor in progress.
fn category(columns: &[Column], task: &Task) -> &'static str {
    if task.column.is_empty() {
        return "none";
    }
    let column = columns.iter().find(|c| c.id == task.column);
    column.map_or(Category::Todo, |c| c.category).as_str()
}

pub fn of<'a>(from: &From<'a>) -> Resume<'a> {
    let mut all: Vec<Item> = Vec::new();
    let mut todo: Vec<Next> = Vec::new();
    for (project, board) in from.projects {
        for task in &board.tasks {
            let category = category(&board.columns, task);
            if category == "done" {
                continue;
            }
            let said = from.comments.iter().filter(|(p, t, _)| p == project && *t == task.id);
            let comment = said.map(|(_, _, at)| time(at)).max().unwrap_or(0);
            let updated = time(&task.updated);
            // one only written down is waiting to start, not left halfway
            if category == "doing" || comment > 0 || updated - time(&task.created) > TOUCHED_MS {
                all.push(Item::Task {
                    project,
                    at: updated.max(comment) as f64,
                    task,
                    category,
                    step: step_of(&task.body),
                });
            } else if category == "todo" {
                todo.push(Next { project, task });
            }
        }
    }
    let in_motion = |id: &str| from.projects.iter().any(|(p, _)| p == id);
    let mut notes: Vec<&Recent> = from.notes.iter().filter(|n| in_motion(&n.project)).collect();
    notes.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    let shows = |(i, n): &(usize, &Recent)| *i == 0 || from.now as f64 - n.mtime < NOTE_MS;
    all.extend(notes.into_iter().enumerate().filter(shows).map(|(_, note)| Item::Note {
        project: &note.project,
        at: note.mtime,
        note,
    }));
    for (intent, standing) in from.intents {
        let Some(project) = intent["project"].as_str().filter(|p| in_motion(p)) else {
            continue;
        };
        let (created, last) = (&intent["created"]["at"], &intent["last"]["at"]);
        // made by dividing another one, and nobody has touched it
        let untouched = *standing == Standing::Ready && !intent["parent"].is_null() && created == last;
        if intent["status"] == "active"
            && intent["children"].is_null()
            && !matches!(standing, Standing::Later | Standing::Done)
            && !untouched
        {
            all.push(Item::Intent {
                project,
                at: time(last.as_str().unwrap_or_default()) as f64,
                intent,
                standing: *standing,
            });
        }
    }
    let items = choose(all);
    let rank = |t: &Task| {
        ["high", "medium", "low"]
            .iter()
            .position(|p| t.priority.as_deref() == Some(p))
    };
    let place = |t: &Task| (rank(t).unwrap_or(3), t.order.as_f64().unwrap_or(0.0));
    todo.sort_by(|a, b| {
        let ((a, x), (b, y)) = (place(a.task), place(b.task));
        a.cmp(&b).then(x.total_cmp(&y))
    });
    todo.truncate(if items.len() < FEW { FEW } else { 0 });
    Resume { items, next: todo }
}

/// The latest is always in. Then the kind with the fewest so far, a project not there yet, and the latest: a day full of
/// intents must not hide the note and the task left open.
fn choose(mut all: Vec<Item>) -> Vec<Item> {
    let latest = |a: &Item, b: &Item| b.at().total_cmp(&a.at());
    all.sort_by(latest);
    let mut items: Vec<Item> = Vec::new();
    while items.len() < RESUME_MAX {
        let like = |x: &Item| items.iter().filter(|y| y.is_like(x)).count();
        let known = |x: &Item| items.iter().any(|y| y.project() == x.project());
        let best = (0..all.len())
            .filter(|i| like(&all[*i]) < KIND_MAX)
            .min_by_key(|i| (like(&all[*i]), known(&all[*i]), *i));
        let Some(best) = best else { break };
        items.push(all.remove(best));
    }
    items.sort_by(latest);
    items
}
