//! What the engine answered last, as the screens use it.

use serde::Deserialize;
use serde_json::Value;

use crate::{lang::t, text::line};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub status: String,
    pub headline: String,
    pub deadline: Option<String>,
    pub waiting_on: Option<String>,
    pub summary: String,
    pub summary_at: Option<String>,
    pub signals: Vec<Value>,
    pub area: String,
    /// Goes back with a change as it came.
    pub mtime: Value,
    pub updated: Option<String>,
    pub machine: Option<String>,
    pub description: String,
    pub repo_count: usize,
    pub sync: String,
    pub tasks_open: usize,
    pub tasks_done: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub column: String,
    pub order: f64,
    pub priority: Option<String>,
    pub due: Option<String>,
    pub labels: Vec<String>,
    pub body: String,
    pub created: String,
    pub updated: String,
    pub made_by: Option<String>,
    pub comments: Option<usize>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Column {
    pub id: String,
    pub name: Option<String>,
    pub category: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Board {
    pub columns: Vec<Column>,
    pub tasks: Vec<Task>,
    pub loose_at: usize,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Area {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub machine: String,
    pub created: String,
    pub edited: Option<String>,
    pub made_by: Option<String>,
    pub body: String,
}

/// What its screens show of the home. Each part comes in an answer of its own.
#[derive(Debug, Default)]
pub struct Data {
    pub projects: Vec<Project>,
    pub boards: Vec<(String, Board)>,
    /// As the engine gives them: a change sends them all back.
    pub areas: Value,
    pub all: Vec<Area>,
    pub current: String,
    pub limits: Value,
    pub sync: Value,
    /// The projects and the boards came at least once.
    pub ready: bool,
}

pub const ALL: &str = "all";
pub const STATUSES: [&str; 5] = ["active", "waiting", "planned", "paused", "archived"];

impl Column {
    pub fn name(&self) -> String {
        match &self.name {
            Some(name) => line(name),
            None => crate::lang::any(&format!("category.{}", self.category))
                .unwrap_or(t("category.none"))
                .into(),
        }
    }
}

impl Task {
    /// Its title; without one, the first words of what it says.
    pub fn name(&self) -> String {
        if !self.title.trim().is_empty() {
            return line(&self.title);
        }
        let plain = |l: &str| {
            let l = line(l);
            let l = l.trim_start_matches(['#', '>', '-', '*', '+', ' ']);
            let l = ["[ ] ", "[x] ", "[X] "]
                .iter()
                .find_map(|m| l.strip_prefix(m))
                .unwrap_or(l);
            l.to_string()
        };
        let first = self
            .body
            .lines()
            .map(plain)
            .find(|l| l.chars().any(char::is_alphanumeric));
        first.unwrap_or_else(|| t("task.untitled").into())
    }
    /// How many items of its checklist are done, and how many there are.
    pub fn checks(&self) -> (usize, usize) {
        let mut n = (0, 0);
        for l in self.body.lines() {
            let l = l.trim_start();
            let Some(rest) = ["- ", "* ", "+ "].iter().find_map(|m| l.strip_prefix(m)) else {
                continue;
            };
            let done = rest.starts_with("[x] ") || rest.starts_with("[X] ");
            n.0 += usize::from(done);
            n.1 += usize::from(done || rest.starts_with("[ ] "));
        }
        n
    }
}

impl Board {
    /// The status of a task; one whose status is gone shows in the first, as on the app's board.
    pub fn column(&self, task: &Task) -> Option<&Column> {
        if task.column.is_empty() {
            return None;
        }
        self.columns
            .iter()
            .find(|c| c.id == task.column)
            .or(self.columns.first())
    }
    pub fn category(&self, task: &Task) -> &str {
        self.column(task).map_or("none", |c| &c.category)
    }
    pub fn first(&self, category: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.category == category)
    }
}

/// The tasks and notes without a project live in one scope for each area.
pub fn is_loose(scope: &str) -> bool {
    scope.starts_with('_')
}

impl Data {
    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|p| p.id == id)
    }
    pub fn board(&self, scope: &str) -> Option<&Board> {
        self.boards.iter().find(|(id, _)| id == scope).map(|(_, b)| b)
    }
    pub fn task(&self, scope: &str, id: &str) -> Option<&Task> {
        self.board(scope)?.tasks.iter().find(|t| t.id == id)
    }
    /// The answer of a change, before everything is read again.
    pub fn put_task(&mut self, scope: &str, v: &Value) {
        let Ok(mut new) = Task::deserialize(v) else { return };
        let Some((_, b)) = self.boards.iter_mut().find(|(id, _)| id == scope) else {
            return;
        };
        match b.tasks.iter_mut().find(|t| t.id == new.id) {
            Some(old) => {
                new.comments = new.comments.or(old.comments);
                *old = new;
            }
            None => b.tasks.push(new),
        }
    }

    fn in_area(&self, area: &str) -> bool {
        self.current == ALL || self.current.is_empty() || area == self.current
    }
    /// The projects of the current area.
    pub fn here(&self) -> impl Iterator<Item = &Project> {
        self.projects.iter().filter(|p| self.in_area(&p.area))
    }
    fn loose_of(area: &str) -> String {
        format!("_{}", if area == "personal" { "general" } else { area })
    }
    /// The scopes of the current area: its projects, but the archived ones, and what has no project.
    pub fn scopes(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .here()
            .filter(|p| p.status != "archived")
            .map(|p| p.id.clone())
            .collect();
        let loose = self.all.iter().filter(|a| self.in_area(&a.id));
        out.extend(loose.map(|a| Self::loose_of(&a.id)));
        out
    }
    pub fn area_name(&self, id: &str) -> String {
        if id == ALL {
            return t("area.all").into();
        }
        let name = self.all.iter().find(|a| a.id == id).map(|a| line(&a.name));
        match name {
            Some(n) if !n.is_empty() => n,
            Some(_) => t("area.first").into(),
            None => line(id),
        }
    }
    pub fn scope_name(&self, scope: &str) -> String {
        if !is_loose(scope) {
            return self.project(scope).map_or_else(|| line(scope), |p| line(&p.name));
        }
        if self.all.len() < 2 {
            return t("scope.loose").into();
        }
        let area = self.all.iter().find(|a| Self::loose_of(&a.id) == scope);
        let area = area.map_or_else(|| line(scope), |a| self.area_name(&a.id));
        format!("{} · {area}", t("scope.loose"))
    }
}
