//! The projects, and one of them: what it is, its tasks and what happened in it.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, text::Line};
use serde_json::{Map, Value, json};

use super::{Two, choose_project_status, due_span, group_name, signals, status_name, status_span, task_row};
use crate::{
    lang::{t, tv},
    text::{ago, line, moment, typed_date},
    tui::{
        Cx, Hint, Screen, Target,
        data::{Data, Project, STATUSES},
        form::{Field, Form},
        markdown,
        menu::{Choice, Menu},
        on,
        rows::{Click, Row, Rows, span},
        story, theme,
    },
};

#[derive(Default)]
pub struct Projects {
    list: Rows,
    one: Rows,
    two: Two,
    /// What happened in a project, and which one.
    events: (String, Vec<Value>),
    stale: bool,
    asking: Option<String>,
}

fn rows(cx: &Cx) -> Vec<Row> {
    let mut out = Vec::new();
    for status in STATUSES {
        let all: Vec<_> = cx.data.here().filter(|p| p.status == status).collect();
        if all.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(Row::blank());
        }
        out.push(Row::head(group_name(status), Some(all.len())));
        for p in all {
            let style = if status == "archived" {
                theme::dim()
            } else {
                theme::plain()
            };
            let mut left = vec![status_span(status), span(line(&p.name), style)];
            if let Some(who) = p.waiting_on.as_ref().filter(|_| status == "waiting") {
                left.push(span(format!("  {}", line(who)), theme::dim()));
            }
            left.extend(p.signals.first().map(|_| span("  ", theme::plain())));
            left.extend(signals(p));
            let tasks = p.tasks_open + p.tasks_done;
            let count = if tasks > 0 {
                format!("{}/{tasks}", p.tasks_done)
            } else {
                String::new()
            };
            out.push(Row::item(p.id.clone(), left).right(vec![span(count, theme::dim())]));
        }
    }
    if out.is_empty() {
        out.push(Row::note(t("project.none")));
    }
    out
}

fn fact(name: &str, value: Vec<ratatui::text::Span<'static>>) -> Row {
    let mut left = vec![span(crate::text::pad(name, 14), theme::dim())];
    left.extend(value);
    Row::text(left)
}

fn bar(done: usize, all: usize) -> Vec<ratatui::text::Span<'static>> {
    let size = 16;
    let full = (done * size).checked_div(all).unwrap_or(0);
    vec![
        span("━".repeat(full), theme::good()),
        span("━".repeat(size - full), theme::dim()),
        span(format!(" {done}/{all}"), theme::plain()),
    ]
}

impl Projects {
    fn chosen<'a>(&self, data: &'a Data) -> Option<&'a Project> {
        data.project(self.list.on.as_deref()?)
    }

    fn page(&self, cx: &Cx, p: &Project, room: usize) -> Vec<Row> {
        let mut out: Vec<Line> = Vec::new();
        markdown::wrapped(vec![span(line(&p.name), theme::title())], room, "", "", &mut out);
        if !p.description.is_empty() {
            markdown::wrapped(vec![span(line(&p.description), theme::plain())], room, "", "", &mut out);
        }
        let mut out: Vec<Row> = out.into_iter().map(Row::from).collect();
        out.push(Row::blank());
        let mut state = vec![status_span(&p.status), span(status_name(&p.status), theme::plain())];
        if let Some(who) = p.waiting_on.as_ref().filter(|_| p.status == "waiting") {
            state.push(span(format!(" · {}", line(who)), theme::warn()));
        }
        out.push(fact(t("field.status"), state));
        if !p.signals.is_empty() {
            out.push(fact(t("project.signals"), signals(p)));
        }
        if let Some(d) = &p.deadline {
            out.push(fact(t("field.deadline"), vec![due_span(d, cx, p.status == "archived")]));
        }
        if cx.data.all.len() > 1 {
            out.push(fact(
                t("field.area"),
                vec![span(cx.data.area_name(&p.area), theme::plain())],
            ));
        }
        if p.repo_count > 0 {
            out.push(fact(
                t("field.repos"),
                vec![span(p.repo_count.to_string(), theme::plain())],
            ));
        }
        if let Some(at) = p.updated.as_deref().and_then(moment) {
            let on = p
                .machine
                .as_deref()
                .map(|m| format!(" · {}", line(m)))
                .unwrap_or_default();
            out.push(fact(
                t("project.updated"),
                vec![span(format!("{}{on}", ago(&at, &cx.now)), theme::plain())],
            ));
        }
        let all = p.tasks_open + p.tasks_done;
        if all > 0 {
            out.push(fact(t("project.progress"), bar(p.tasks_done, all)));
        }
        if !p.headline.is_empty() || !p.summary.is_empty() {
            out.push(Row::blank());
            let when = p.summary_at.as_deref().and_then(moment);
            let when = when.map(|at| ago(&at, &cx.now)).unwrap_or_default();
            out.push(Row::head(t("project.summary"), None).right(vec![span(when, theme::dim())]));
            let mut text = Vec::new();
            markdown::wrapped(vec![span(line(&p.headline), theme::plain())], room, "", "", &mut text);
            if !p.summary.trim().is_empty() {
                text.push(Line::default());
                text.extend(markdown::lines(&p.summary, room));
            }
            out.extend(text.into_iter().map(Row::from));
        }
        out.push(Row::blank());
        let open: Vec<Row> = cx.data.board(&p.id).map_or_else(Vec::new, |b| {
            let mut open: Vec<_> = b.tasks.iter().filter(|t| b.category(t) != "done").collect();
            open.sort_by_key(|t| b.category(t) != "doing");
            open.into_iter().map(|t| task_row(cx, &p.id, t, false)).collect()
        });
        out.push(Row::head(t("project.tasks"), Some(open.len())));
        if open.is_empty() {
            out.push(Row::note(t("task.none")));
        }
        out.extend(open);
        if self.events.0 == p.id && !self.events.1.is_empty() {
            out.push(Row::blank());
            out.push(Row::head(t("project.activity"), None));
            for e in &self.events.1 {
                let at = e["at"].as_str().and_then(moment);
                let at = at.map(|at| ago(&at, &cx.now)).unwrap_or_default();
                let said = story::tell(&cx.data, &p.id, e, cx.today());
                out.push(Row::text(said).right(vec![span(at, theme::dim())]));
            }
        }
        out
    }

    /// Up or down among the ones of its status.
    fn shift(&mut self, cx: &mut Cx, down: bool) {
        let Some(p) = self.chosen(&cx.data) else { return };
        let same: Vec<&Project> = cx.data.here().filter(|x| x.status == p.status).collect();
        let Some(i) = same.iter().position(|x| x.id == p.id) else {
            return;
        };
        let other = if down {
            same.get(i + 1)
        } else {
            i.checked_sub(1).and_then(|i| same.get(i))
        };
        let Some(other) = other.map(|x| x.id.clone()) else {
            return;
        };
        let mut order: Vec<String> = cx.data.projects.iter().map(|x| x.id.clone()).collect();
        let at = |id: &str| cx.data.projects.iter().position(|x| x.id == id);
        if let (Some(a), Some(b)) = (at(&p.id), at(&other)) {
            order.swap(a, b);
            cx.data.projects.swap(a, b); // seen at once
            cx.ask("project.order", json!({ "order": order }), |app, answer| {
                if let Err(e) = answer {
                    app.cx.fail(&e);
                }
            });
        }
    }
}

fn create(cx: &mut Cx) {
    let needed = |name: &str| format!("{name} *");
    let areas: Vec<(String, String)> = cx
        .data
        .all
        .iter()
        .map(|a| (a.id.clone(), cx.data.area_name(&a.id)))
        .collect();
    let mut fields = vec![
        Field::line("name", &needed(t("field.name")), ""),
        Field::line("description", &needed(t("field.description")), "").about(t("project.description.about")),
        Field::choice(
            "status",
            t("field.status"),
            vec![
                ("active".into(), t("project.start-now").into()),
                ("planned".into(), status_name("planned")),
            ],
            "active",
        ),
        Field::line("deadline", t("field.deadline"), "").about(t("date.about")),
    ];
    if areas.len() > 1 {
        fields.push(Field::choice("area", t("field.area"), areas, &cx.data.current));
    }
    let today = cx.today();
    let send = move |f: &Form, _: bool| {
        let mut input = json!({
            "name": f.value("name"), "description": f.value("description"), "status": f.value("status"),
        });
        for (key, v) in [
            ("deadline", typed_date(&f.value("deadline"), today)),
            ("area", f.value("area")),
        ] {
            if !v.is_empty() {
                input[key] = json!(v);
            }
        }
        Ok(vec![("project.create".to_string(), input)])
    };
    let form = Form::new(cx, t("project.new"), fields, send, |app, f, v| {
        app.cx.say(tv("toast.created", &[("name", &line(&f.value("name")))]));
        app.cx.go(Target::Project(v["id"].as_str().unwrap_or_default().into()));
    });
    cx.open(form);
}

fn edit(cx: &mut Cx, p: &Project) {
    let fields = vec![
        Field::line("name", t("field.name"), &p.name),
        Field::line("description", t("field.description"), &p.description).about(t("project.description.about")),
        Field::line(
            "deadline",
            t("field.deadline"),
            p.deadline.as_deref().unwrap_or_default(),
        )
        .about(t("date.about")),
    ];
    let (id, mtime, today) = (p.id.clone(), p.mtime.clone(), cx.today());
    let send = move |f: &Form, force: bool| {
        let mut calls = Vec::new();
        if f.is_changed("description") {
            let input = json!({ "project": id, "description": f.value("description") });
            calls.push(("project.save-settings".to_string(), input));
        }
        let mut input = json!({ "project": id });
        if f.is_changed("name") {
            input["name"] = json!(f.value("name"));
        }
        if f.is_changed("deadline") {
            let day = typed_date(&f.value("deadline"), today);
            input["deadline"] = if day.is_empty() { Value::Null } else { json!(day) };
        }
        if input.as_object().is_some_and(|o| o.len() > 1) {
            if !force {
                input["mtime"] = mtime.clone();
            }
            calls.push(("project.update".into(), input));
        }
        Ok(calls)
    };
    let title = tv("form.edit", &[("name", &line(&p.name))]);
    let form = Form::new(cx, title, fields, send, |app, _, _| app.cx.say(t("toast.done")));
    cx.open(form);
}

fn move_to_area(cx: &mut Cx, p: &Project) {
    let all = cx.data.all.clone();
    let choices = all
        .iter()
        .map(|a| Choice::new(cx.data.area_name(&a.id)).now(a.id == p.area))
        .collect();
    let (id, name, before) = (p.id.clone(), line(&p.name), p.area.clone());
    cx.open(Menu::new(t("field.area"), choices, move |app, i| {
        let to = &all[i].id;
        let said = tv("toast.area", &[("name", &name), ("area", &app.cx.data.area_name(to))]);
        app.cx
            .undo_with("project.set-area", json!({ "project": id, "area": before }));
        app.cx
            .act("project.set-area", json!({ "project": id, "area": to }), said);
    }));
}

impl Screen for Projects {
    fn title(&self) -> &'static str {
        "screen.projects"
    }

    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        if !cx.data.ready {
            return;
        }
        let (left, right) = self.two.split(area, 42);
        self.two.rule(f, right);
        if let Some(left) = left {
            self.list.draw(f, left, &rows(cx), !self.two.inside);
        }
        match (right, self.chosen(&cx.data)) {
            (Some(right), Some(p)) => {
                let size = Rect {
                    width: right.width.min(100),
                    ..right
                };
                let page = self.page(cx, p, size.width as usize - 3);
                self.one.draw(f, size, &page, self.two.inside);
            }
            _ if left.is_none() => self.two.inside = false,
            _ => {}
        }
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        let shift = key.modifiers.contains(KeyModifiers::SHIFT);
        let p = self.chosen(&cx.data).cloned();
        if self.two.inside && key.code == KeyCode::Enter {
            if let Some((scope, task)) = self.one.on.as_deref().and_then(|k| k.split_once('/')) {
                cx.go(Target::Task(scope.into(), task.into()));
            }
            return true;
        }
        if self.two.key(key, p.is_some()) {
            return true;
        }
        match (key.code, &p) {
            (KeyCode::Char('n'), _) => create(cx),
            (KeyCode::Down, _) if shift => self.shift(cx, true),
            (KeyCode::Up, _) if shift => self.shift(cx, false),
            (KeyCode::Char('J'), _) => self.shift(cx, true),
            (KeyCode::Char('K'), _) => self.shift(cx, false),
            (KeyCode::Char('s'), Some(p)) => choose_project_status(cx, p),
            (KeyCode::Char('e'), Some(p)) => edit(cx, p),
            (KeyCode::Char('m'), Some(p)) if cx.data.all.len() > 1 => move_to_area(cx, p),
            (KeyCode::Char('t'), Some(p)) => cx.go(Target::Tasks(p.id.clone())),
            (KeyCode::Char('o'), Some(p)) => cx.go(Target::Notes(p.id.clone())),
            _ if self.two.inside => return self.one.key(key),
            _ => {
                let before = self.list.on.clone();
                let used = self.list.key(key);
                if before != self.list.on {
                    self.one.restart();
                }
                return used;
            }
        }
        true
    }

    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) {
        let (x, y) = (mouse.column, mouse.row);
        let inside = if self.two.wide {
            self.one.holds(x, y)
        } else {
            self.two.inside
        };
        let list = if inside { &mut self.one } else { &mut self.list };
        match mouse.kind {
            MouseEventKind::ScrollDown => list.scroll(true, 3),
            MouseEventKind::ScrollUp => list.scroll(false, 3),
            _ => {
                let click = list.click(x, y);
                if matches!(click, Click::Nothing) {
                    return;
                }
                self.two.inside = inside || !self.two.wide;
                if inside {
                    self.key(cx, &KeyEvent::from(KeyCode::Enter));
                } else if matches!(click, Click::Chose) {
                    self.one.restart();
                }
            }
        }
    }

    fn hints(&self, cx: &Cx) -> Vec<Hint> {
        let mut out = vec![("↑↓", "key.move"), ("Enter", "key.open")];
        if self.two.inside {
            out.push(("Esc", "key.back"));
        }
        out.extend([
            ("n", "key.new"),
            ("s", "key.status"),
            ("e", "key.edit"),
            ("t", "key.tasks"),
            ("o", "key.notes"),
        ]);
        if cx.data.all.len() > 1 {
            out.push(("m", "key.move-area"));
        }
        out.push(("Shift+↑↓", "key.order"));
        out
    }

    fn open(&mut self, _cx: &mut Cx, to: &Target) -> bool {
        let Target::Project(id) = to else { return false };
        self.list.choose(id.clone());
        self.one.restart();
        self.two.inside = true;
        true
    }

    fn care(&mut self, cx: &mut Cx) {
        let Some(p) = self.chosen(&cx.data) else { return };
        let shows = self.two.wide || self.two.inside;
        if !shows || (self.events.0 == p.id && !self.stale) || self.asking.as_ref() == Some(&p.id) {
            return;
        }
        let id = p.id.clone();
        self.asking = Some(id.clone());
        self.stale = false;
        let input = json!({ "project": id, "limit": 15 });
        cx.ask(
            "project.activity",
            input,
            on(move |s: &mut Self, _: &mut Cx, answer: crate::tui::Answer| {
                if s.asking.as_ref() == Some(&id) {
                    s.asking = None;
                    let events = answer.ok().and_then(|v| v["events"].as_array().cloned());
                    s.events = (id, events.unwrap_or_default());
                }
            }),
        );
    }

    fn changed(&mut self, _cx: &mut Cx) {
        self.stale = true;
    }

    fn context(&self, _cx: &Cx) -> Map<String, Value> {
        let mut out = Map::new();
        if let Some(id) = &self.list.on {
            out.insert("project".into(), json!(id));
        }
        out
    }
}
