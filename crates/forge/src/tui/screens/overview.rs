//! How everything stands: the projects, what needs attention, and the tasks in progress and due soon.

use crossterm::event::{KeyCode, KeyEvent, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect};

use super::{WIDE, due_span, signals, status_span, task_row};
use crate::{
    commands::is_warning,
    lang::{count, t, tv},
    text::{date, day, days_to, line},
    tui::{
        Cx, Hint, Screen, Target,
        rows::{Click, Row, Rows, span},
        theme,
    },
};

#[derive(Default)]
pub struct Overview {
    left: Rows,
    right: Rows,
    /// The keys are for the second column.
    beside: bool,
    wide: bool,
}

/// What a row leads to, from its key.
fn target(key: &str) -> Option<Target> {
    let (kind, rest) = key.split_once(':')?;
    match kind {
        "project" => Some(Target::Project(rest.into())),
        // a section can repeat what another has: its name comes first
        _ => {
            let (scope, task) = rest.split_once('/')?;
            Some(Target::Task(scope.into(), task.into()))
        }
    }
}

fn projects(cx: &Cx) -> Vec<Row> {
    let mut out = Vec::new();
    for status in ["active", "waiting", "planned", "paused"] {
        let all: Vec<_> = cx.data.here().filter(|p| p.status == status).collect();
        if all.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(Row::blank());
        }
        let limit = cx.data.limits["wipLimit"]
            .as_u64()
            .filter(|_| cx.data.limits["wipEnabled"] == true);
        let name = super::group_name(status);
        match limit.filter(|_| status == "active") {
            Some(limit) => {
                let mut head = Row::head(name, None);
                let over = all.len() as u64 > limit;
                let style = if over { theme::warn() } else { theme::dim() };
                head.left.push(span(format!(" {}/{limit}", all.len()), style));
                out.push(head);
            }
            None => out.push(Row::head(name, Some(all.len()))),
        }
        for p in all {
            let tasks = p.tasks_open + p.tasks_done;
            let mut right = signals(p);
            if tasks > 0 {
                if !right.is_empty() {
                    right.push(span("  ", theme::plain()));
                }
                right.push(span(format!("{}/{tasks}", p.tasks_done), theme::dim()));
            }
            let mut left = vec![status_span(status), span(line(&p.name), theme::bold())];
            let about = match &p.waiting_on {
                Some(who) if status == "waiting" => tv("waiting.on", &[("who", &line(who))]),
                _ => line(&p.headline),
            };
            left.push(span(format!("  {about}"), theme::dim()));
            out.push(Row::item(format!("project:{}", p.id), left).right(right));
        }
    }
    if out.is_empty() {
        out.push(Row::note(t("overview.first")));
    }
    out
}

/// What is late or wrong, what is being done, and what comes next.
fn now(cx: &Cx) -> Vec<Row> {
    let days = cx.data.limits["deadlineHorizonDays"].as_i64().unwrap_or(14);
    let scopes = cx.data.scopes();
    let open: Vec<_> = scopes
        .iter()
        .filter_map(|s| Some((s, cx.data.board(s)?)))
        .flat_map(|(s, b)| b.tasks.iter().map(move |t| (s, b.category(t), t)))
        .filter(|(_, category, _)| *category != "done")
        .collect();
    let left = |due: &Option<String>| due.as_deref().and_then(date).map(|d| days_to(d, cx.today()));

    let mut attention: Vec<Row> = cx
        .data
        .here()
        .filter(|p| p.status == "active" && p.signals.iter().any(is_warning))
        .map(|p| {
            let name = vec![span("! ", theme::warn()), span(line(&p.name), theme::plain())];
            Row::item(format!("project:{}", p.id), name).right(signals(p))
        })
        .collect();
    let mut late: Vec<_> = open
        .iter()
        .filter(|(_, _, t)| left(&t.due).is_some_and(|n| n < 0))
        .collect();
    late.sort_by(|a, b| a.2.due.cmp(&b.2.due));
    let row = |section: &str, scope: &str, task| {
        let mut row = task_row(cx, scope, task, true);
        row.key = row.key.map(|k| format!("{section}:{k}"));
        row
    };
    attention.extend(late.iter().map(|(s, _, t)| row("late", s, t)));

    let doing: Vec<Row> = open
        .iter()
        .filter(|(_, c, _)| *c == "doing")
        .map(|(s, _, t)| row("doing", s, t))
        .collect();

    let mut due: Vec<(String, Row)> = open
        .iter()
        .filter(|(_, _, t)| left(&t.due).is_some_and(|n| (0..=days).contains(&n)))
        .map(|(s, _, t)| (t.due.clone().unwrap_or_default(), row("due", s, t)))
        .collect();
    let projects = cx.data.here().filter(|p| p.status == "active" || p.status == "waiting");
    due.extend(
        projects
            .filter(|p| left(&p.deadline).is_some_and(|n| (0..=days).contains(&n)))
            .map(|p| {
                let at = p.deadline.clone().unwrap_or_default();
                let name = vec![
                    span("◆ ", theme::accent()),
                    span(line(&p.name), theme::plain()),
                    span(format!("  {}", t("deadline.project")), theme::dim()),
                ];
                (
                    at.clone(),
                    Row::item(format!("project:{}#due", p.id), name).right(vec![due_span(&at, cx, false)]),
                )
            }),
    );
    due.sort_by(|a, b| a.0.cmp(&b.0));
    let due: Vec<Row> = due.into_iter().map(|(_, r)| r).collect();

    let mut out = Vec::new();
    let sections = [
        (t("section.attention"), attention, t("section.attention.none")),
        (t("section.doing"), doing, t("section.doing.none")),
        (t("section.due"), due, t("section.due.none")),
    ];
    for (title, rows, none) in sections {
        if !out.is_empty() {
            out.push(Row::blank());
        }
        out.push(Row::head(title, Some(rows.len()).filter(|n| *n > 0)));
        if rows.is_empty() {
            out.push(Row::note(none));
        }
        out.extend(rows);
    }
    out
}

impl Overview {
    fn list(&mut self) -> &mut Rows {
        if self.beside && self.wide {
            &mut self.right
        } else {
            &mut self.left
        }
    }
    fn enter(&mut self, cx: &mut Cx) {
        let on = self.list().on.clone();
        // the same project can be there more than once: what comes after says where
        let on = on.as_deref().map(|k| k.split('#').next().unwrap_or(k));
        if let Some(to) = on.and_then(target) {
            cx.go(to);
        }
    }
}

impl Screen for Overview {
    fn title(&self) -> &'static str {
        "screen.overview"
    }

    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        if !cx.data.ready {
            return;
        }
        self.wide = area.width >= WIDE;
        let open = cx.data.here().filter(|p| p.status == "active").count();
        let alerts = cx
            .data
            .here()
            .filter(|p| p.status == "active" && p.signals.iter().any(is_warning))
            .count();
        let mut said = vec![
            span(day(cx.today(), cx.today()), theme::bold()),
            span(
                format!("   {}", count("overview.active.one", "overview.active.many", open)),
                theme::dim(),
            ),
        ];
        if alerts > 0 {
            let text = count("overview.alerts.one", "overview.alerts.many", alerts);
            said.push(span(format!(" · {text}"), theme::warn()));
        }
        f.render_widget(
            ratatui::text::Line::from(said),
            Rect::new(area.x + 1, area.y, area.width - 2, 1),
        );
        let area = Rect::new(area.x, area.y + 2, area.width, area.height - 2);
        if self.wide {
            let half = area.width * 52 / 100;
            let right = Rect::new(area.x + half + 2, area.y, area.width - half - 2, area.height);
            self.left
                .draw(f, Rect { width: half, ..area }, &projects(cx), !self.beside);
            self.right.draw(f, right, &now(cx), self.beside);
        } else {
            let mut rows = now(cx);
            rows.push(Row::blank());
            rows.extend(projects(cx).into_iter().map(|mut r| {
                // it can be above too: two rows with one key would be one
                r.key = r.key.map(|k| format!("{k}#list"));
                r
            }));
            self.left.draw(f, area, &rows, true);
        }
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        match key.code {
            KeyCode::Enter => self.enter(cx),
            KeyCode::Left | KeyCode::Char('h') if self.wide => self.beside = false,
            KeyCode::Right | KeyCode::Char('l') if self.wide => self.beside = true,
            KeyCode::Char('n') => {
                let scope = super::scope_for_new(cx, None);
                super::tasks::create(cx, &scope);
            }
            _ => return self.list().key(key),
        }
        true
    }

    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) {
        let (x, y) = (mouse.column, mouse.row);
        let beside = self.wide && self.right.holds(x, y);
        let list = if beside { &mut self.right } else { &mut self.left };
        match mouse.kind {
            MouseEventKind::ScrollDown => list.scroll(true, 3),
            MouseEventKind::ScrollUp => list.scroll(false, 3),
            _ => {
                if !matches!(list.click(x, y), Click::Nothing) {
                    self.beside = beside;
                    self.enter(cx);
                }
            }
        }
    }

    fn hints(&self, _cx: &Cx) -> Vec<Hint> {
        let mut out = vec![
            ("↑↓", "key.move"),
            ("Enter", "key.open"),
            ("n", "key.new-task"),
            ("a", "key.area"),
        ];
        if self.wide {
            out.insert(1, ("←→", "key.column"));
        }
        out
    }
}
