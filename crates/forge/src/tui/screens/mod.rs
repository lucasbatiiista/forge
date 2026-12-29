//! The parts of Forge, each on its own. Another one is another module, and a line in `all`.

mod intents;
mod notes;
mod overview;
mod projects;
pub mod settings;
mod tasks;

use crossterm::event::{KeyCode, KeyEvent};
use ratatui::{layout::Rect, text::Span};
use serde_json::{Value, json};

pub use intents::via_name;

use super::{
    Cx, Screen,
    data::{Project, STATUSES, Task},
    menu::{Choice, Menu},
    rows::span,
    theme,
};
use crate::{
    commands::is_warning,
    lang::{any, t, tv},
    text::{date, day, days_to, line},
};

pub fn all() -> Vec<Box<dyn Screen>> {
    vec![
        Box::new(overview::Overview::default()),
        Box::new(projects::Projects::default()),
        Box::new(tasks::Tasks::default()),
        Box::new(intents::Intents::default()),
        Box::new(notes::Notes::default()),
        Box::new(settings::Settings::default()),
    ]
}

/// From this width on, what is chosen shows beside the list.
const WIDE: u16 = 96;

/// The list and what is open: side by side, or one at a time.
#[derive(Debug, Default)]
struct Two {
    /// The keys are for what is open.
    inside: bool,
    wide: bool,
}

impl Two {
    fn split(&mut self, area: Rect, part: u16) -> (Option<Rect>, Option<Rect>) {
        self.wide = area.width >= WIDE;
        if !self.wide {
            return if self.inside {
                (None, Some(area))
            } else {
                (Some(area), None)
            };
        }
        let left = area.width * part / 100;
        let right = Rect::new(area.x + left + 2, area.y, area.width - left - 2, area.height);
        (Some(Rect { width: left, ..area }), Some(right))
    }
    /// The line between both.
    fn rule(&self, f: &mut ratatui::Frame, right: Option<Rect>) {
        if let Some(r) = right.filter(|_| self.wide) {
            for y in r.y..r.bottom() {
                f.render_widget(span("│", theme::dim()), Rect::new(r.x - 2, y, 1, 1));
            }
        }
    }
    /// Keys that go in and out.
    fn key(&mut self, key: &KeyEvent, has: bool) -> bool {
        match key.code {
            KeyCode::Enter | KeyCode::Right | KeyCode::Char('l') if !self.inside && has => self.inside = true,
            KeyCode::Esc | KeyCode::Left | KeyCode::Char('h') if self.inside => self.inside = false,
            _ => return false,
        }
        true
    }
}

/// The scopes to choose from, with the one there is now though it is archived or of another area.
pub fn scopes(cx: &Cx, now: &str) -> Vec<(String, String)> {
    let mut ids = cx.data.scopes();
    if !now.is_empty() && !ids.iter().any(|s| s == now) {
        ids.insert(0, now.into());
    }
    ids.into_iter()
        .map(|id| (id.clone(), cx.data.scope_name(&id)))
        .collect()
}

/// The scope for something new: the one that is seen, or the first of the area.
fn scope_for_new(cx: &Cx, now: Option<&str>) -> String {
    now.map(str::to_string)
        .or_else(|| cx.data.scopes().first().cloned())
        .unwrap_or_else(|| "_general".into())
}

// ---------- how things look ----------

fn status_name(status: &str) -> String {
    any(&format!("status.{status}")).map_or_else(|| line(status), str::to_string)
}

/// Of a group of projects.
fn group_name(status: &str) -> &'static str {
    match status {
        "active" => t("group.active"),
        "waiting" => t("group.waiting"),
        "planned" => t("group.planned"),
        "paused" => t("group.paused"),
        _ => t("group.archived"),
    }
}

fn status_span(status: &str) -> Span<'static> {
    let style = match status {
        "active" => theme::good(),
        "waiting" => theme::warn(),
        "planned" => theme::accent(),
        _ => theme::dim(),
    };
    span("● ", style)
}

fn signals(p: &Project) -> Vec<Span<'static>> {
    let mut out = Vec::new();
    for s in &p.signals {
        let style = if is_warning(s) { theme::warn() } else { theme::accent() };
        if !out.is_empty() {
            out.push(span(" · ", theme::dim()));
        }
        out.push(span(crate::commands::signal(s), style));
    }
    out
}

/// The mark of a task's status.
fn category_span(category: &str) -> Span<'static> {
    match category {
        "doing" => span("◐ ", theme::accent()),
        "done" => span("● ", theme::good()),
        "todo" => span("○ ", theme::plain()),
        _ => span("◌ ", theme::dim()),
    }
}

fn due_span(due: &str, cx: &Cx, done: bool) -> Span<'static> {
    let Some(d) = date(due) else {
        return span(line(due), theme::warn());
    };
    let left = days_to(d, cx.today());
    let style = match left {
        _ if done => theme::dim(),
        ..0 => theme::bad(),
        0..=2 => theme::warn(),
        _ => theme::dim(),
    };
    span(day(d, cx.today()), style)
}

fn priority_span(p: &str) -> Span<'static> {
    let name = any(&format!("priority.{p}")).map_or_else(|| line(p), str::to_string);
    span(name, if p == "high" { theme::warn() } else { theme::dim() })
}

fn task_row(cx: &Cx, scope: &str, task: &Task, with_project: bool) -> super::rows::Row {
    let category = cx.data.board(scope).map_or("none", |b| b.category(task)).to_string();
    let done = category == "done";
    let name = span(task.name(), if done { theme::dim() } else { theme::plain() });
    let mut left = vec![category_span(&category), name];
    let (checked, all) = task.checks();
    if all > 0 {
        left.push(span(format!("  {checked}/{all}"), theme::dim()));
    }
    if let Some(n) = task.comments.filter(|n| *n > 0) {
        left.push(span(format!("  ✉ {n}"), theme::dim()));
    }
    for l in &task.labels {
        left.push(span(format!("  #{}", line(l)), theme::dim()));
    }
    let mut right = Vec::new();
    let mut add = |s: Span<'static>| {
        if !right.is_empty() {
            right.push(span("  ", theme::plain()));
        }
        right.push(s);
    };
    if let Some(p) = task.priority.as_deref().filter(|_| !done) {
        add(priority_span(p));
    }
    if let Some(d) = &task.due {
        add(due_span(d, cx, done));
    }
    if with_project {
        add(span(crate::text::cut(&cx.data.scope_name(scope), 18), theme::dim()));
    }
    super::rows::Row::item(format!("{scope}/{}", task.id), left).right(right)
}

// ---------- what more than one screen does ----------

/// Changes the status of a project. Waiting asks on whom; one more than the limit is only told, never refused.
fn choose_project_status(cx: &mut Cx, p: &Project) {
    let one = |s: &str| {
        let note = any(&format!("status.{s}.note")).unwrap_or_default();
        Choice::new(status_name(s)).note(note).now(s == p.status)
    };
    let choices = STATUSES.iter().map(|s| one(s)).collect();
    let p = p.clone();
    cx.open(Menu::new(line(&p.name), choices, move |app, i| {
        let cx = &mut app.cx;
        let status = STATUSES[i];
        if status == "waiting" {
            return ask_waiting(cx, &p);
        }
        if status == p.status {
            return;
        }
        let limit = cx.data.limits["wipLimit"]
            .as_u64()
            .filter(|_| cx.data.limits["wipEnabled"] == true);
        let active: Vec<Project> = cx.data.here().filter(|x| x.status == "active").cloned().collect();
        match limit {
            Some(limit) if status == "active" && active.len() as u64 >= limit => over_limit(cx, &p, active, limit),
            _ => set_project_status(cx, &p, status),
        }
    }));
}

fn over_limit(cx: &mut Cx, p: &Project, active: Vec<Project>, limit: u64) {
    let mut choices = vec![Choice::new(t("limit.anyway"))];
    choices.extend(
        active
            .iter()
            .map(|x| Choice::new(tv("limit.pause", &[("name", &line(&x.name))]))),
    );
    let p = p.clone();
    let title = tv("limit.title", &[("n", &limit)]);
    cx.open(Menu::new(title, choices, move |app, i| {
        if let Some(other) = i.checked_sub(1).and_then(|i| active.get(i)) {
            let input = json!({ "project": other.id, "status": "paused" });
            app.cx.act(
                "project.update",
                input,
                tv(
                    "toast.status",
                    &[("name", &line(&other.name)), ("status", &status_name("paused"))],
                ),
            );
        }
        set_project_status(&mut app.cx, &p, "active");
    }));
}

fn set_project_status(cx: &mut Cx, p: &Project, status: &str) {
    cx.undo_with("project.update", was(p));
    let said = tv(
        "toast.status",
        &[("name", &line(&p.name)), ("status", &status_name(status))],
    );
    cx.act("project.update", json!({ "project": p.id, "status": status }), said);
}

/// What puts the status back.
fn was(p: &Project) -> Value {
    let mut input = json!({ "project": p.id, "status": p.status });
    if let Some(w) = p.waiting_on.as_ref().filter(|_| p.status == "waiting") {
        input["waitingOn"] = json!(w);
    }
    input
}

fn ask_waiting(cx: &mut Cx, p: &Project) {
    use super::form::{Field, Form};
    let now = p.waiting_on.clone().unwrap_or_default();
    let fields = vec![Field::line("who", t("field.waiting"), &line(&now)).about(t("waiting.about"))];
    let (id, before, name) = (p.id.clone(), was(p), line(&p.name));
    let send = move |f: &Form, _: bool| {
        let who = f.value("who");
        if who.trim().is_empty() {
            return Err(t("waiting.about").to_string());
        }
        let input = json!({ "project": id, "status": "waiting", "waitingOn": who.trim() });
        Ok(vec![("project.update".to_string(), input)])
    };
    let form = Form::new(cx, name.clone(), fields, send, move |app, _, _| {
        app.cx.undo_with("project.update", before);
        app.cx.say(tv(
            "toast.status",
            &[("name", &name), ("status", &status_name("waiting"))],
        ));
    });
    cx.open(form);
}
