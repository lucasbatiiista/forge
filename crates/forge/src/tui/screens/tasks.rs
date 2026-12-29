//! The tasks of everything or of one project, by status, and one of them with its comments.

use std::{cell::RefCell, rc::Rc};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, text::Line};
use serde_json::{Map, Value, json};

use super::{Two, category_span, due_span, priority_span, scope_for_new, scopes, task_row};
use crate::{
    lang::{any, t, tv},
    text::{ago, date, days_to, line, moment, pad, typed_date},
    tui::{
        Answer, Cx, Hint, Screen, Target,
        data::{Board, Comment, Task},
        form::{Field, Form},
        markdown,
        menu::{Checks, Choice, Mark, Menu},
        on,
        rows::{Click, Row, Rows, fit, span},
        theme, trash,
        writing::Writing,
    },
};

const CATEGORIES: [&str; 4] = ["doing", "todo", "none", "done"];
const PRIORITIES: [&str; 4] = ["high", "medium", "low", "none"];
const DUES: [&str; 3] = ["late", "week", "none"];

/// What is left out. An empty list lets everything pass.
#[derive(Debug, Default)]
struct Filter {
    categories: Vec<String>,
    priorities: Vec<String>,
    dues: Vec<String>,
    labels: Vec<String>,
}

impl Filter {
    fn is_empty(&self) -> bool {
        [&self.categories, &self.priorities, &self.dues, &self.labels]
            .iter()
            .all(|l| l.is_empty())
    }
    fn holds(&self, cx: &Cx, category: &str, task: &Task) -> bool {
        let one = |list: &[String], v: &str| list.is_empty() || list.iter().any(|x| x == v);
        let left = task.due.as_deref().and_then(date).map(|d| days_to(d, cx.today()));
        let due = |x: &String| match x.as_str() {
            "late" => left.is_some_and(|n| n < 0) && category != "done",
            "week" => left.is_some_and(|n| (0..=7).contains(&n)),
            _ => task.due.is_none(),
        };
        one(&self.categories, category)
            && one(&self.priorities, task.priority.as_deref().unwrap_or("none"))
            && (self.dues.is_empty() || self.dues.iter().any(due))
            && (self.labels.is_empty() || self.labels.iter().any(|l| task.labels.contains(l)))
    }
}

/// The comments of a task, or why they did not come.
type Said = Option<(String, Vec<Comment>)>;

pub struct Tasks {
    /// One project's; none: everything's.
    scope: Option<String>,
    list: Rows,
    one: Rows,
    two: Two,
    filter: Filter,
    text: Writing,
    typing: bool,
    /// The done ones are many, and are hidden until asked for.
    all: bool,
    said: Said,
    stale: bool,
    asking: Option<String>,
    head: Rect,
}

impl Default for Tasks {
    fn default() -> Self {
        Self {
            scope: None,
            list: Rows::default(),
            one: Rows::default(),
            two: Two::default(),
            filter: Filter::default(),
            text: Writing::new("", true),
            typing: false,
            all: false,
            said: None,
            stale: false,
            asking: None,
            head: Rect::default(),
        }
    }
}

/// The scope and the task of a row.
fn of_key(key: &str) -> Option<(&str, &str)> {
    key.split_once('/')
}

impl Tasks {
    fn chosen<'a>(&self, cx: &'a Cx) -> Option<(String, &'a Board, &'a Task)> {
        let (scope, id) = of_key(self.list.on.as_deref()?)?;
        let board = cx.data.board(scope)?;
        Some((scope.into(), board, board.tasks.iter().find(|t| t.id == id)?))
    }

    fn rows(&self, cx: &Cx) -> Vec<Row> {
        let words: Vec<String> = self
            .text
            .text()
            .to_lowercase()
            .split_whitespace()
            .map(Into::into)
            .collect();
        let fits = |category: &str, task: &Task| {
            let text = format!("{} {} {}", task.title, task.body, task.labels.join(" ")).to_lowercase();
            words.iter().all(|w| text.contains(w)) && self.filter.holds(cx, category, task)
        };
        // the same status of every project is one group: by what it counts as, and by its name
        let mut groups: Vec<(String, String, Vec<Row>)> = Vec::new();
        let within = match &self.scope {
            Some(s) => vec![s.clone()],
            None => cx.data.scopes(),
        };
        for scope in &within {
            let Some(board) = cx.data.board(scope) else { continue };
            if self.scope.is_some() {
                // the empty ones too: they are where a task can go
                for c in &board.columns {
                    groups.push((c.category.clone(), c.name(), Vec::new()));
                }
            }
            for task in &board.tasks {
                let category = board.category(task);
                if !fits(category, task) {
                    continue;
                }
                let name = board
                    .column(task)
                    .map_or_else(|| t("category.none").to_string(), |c| c.name());
                let row = task_row(cx, scope, task, self.scope.is_none());
                match groups.iter_mut().find(|(c, n, _)| c == category && *n == name) {
                    Some((_, _, rows)) => rows.push(row),
                    None => groups.push((category.into(), name, vec![row])),
                }
            }
        }
        groups.sort_by_key(|(c, _, _)| CATEGORIES.iter().position(|x| x == c));
        let narrowed = !words.is_empty() || !self.filter.is_empty();
        groups.retain(|(_, _, rows)| !rows.is_empty() || (self.scope.is_some() && !narrowed));
        let show_done = self.all || !words.is_empty() || self.filter.categories.iter().any(|c| c == "done");
        let mut out = Vec::new();
        for (category, name, rows) in groups {
            if !out.is_empty() {
                out.push(Row::blank());
            }
            let head = Row::head(name, Some(rows.len()));
            if category == "done" && !show_done {
                let hint = vec![span(t("task.done-hidden"), theme::dim())];
                out.push(if rows.is_empty() { head } else { head.right(hint) });
                continue;
            }
            out.push(head);
            out.extend(rows);
        }
        if out.is_empty() {
            out.push(Row::note(if narrowed { t("task.no-match") } else { t("task.first") }));
        }
        out
    }

    fn page(&self, cx: &Cx, scope: &str, board: &Board, task: &Task, room: usize) -> Vec<Row> {
        let mut title = Vec::new();
        markdown::wrapped(vec![span(task.name(), theme::title())], room, "", "", &mut title);
        let mut out: Vec<Row> = title.into_iter().map(Row::from).collect();
        out.push(Row::blank());
        let fact = |name: &str, value| Row::text(vec![span(pad(name, 12), theme::dim()), value]);
        let category = board.category(task);
        let name = board
            .column(task)
            .map_or_else(|| t("category.none").to_string(), |c| c.name());
        let mut state = fact(t("field.status"), category_span(category));
        state.left.push(span(name, theme::plain()));
        out.push(state);
        out.push(fact(
            t("field.project"),
            span(cx.data.scope_name(scope), theme::plain()),
        ));
        if let Some(p) = &task.priority {
            out.push(fact(t("field.priority"), priority_span(p)));
        }
        if let Some(d) = &task.due {
            let mut row = fact(t("field.due"), due_span(d, cx, category == "done"));
            if let Some(d) = date(d).filter(|_| category != "done") {
                row.left
                    .push(span(format!(" · {}", crate::text::due(d, cx.today())), theme::dim()));
            }
            out.push(row);
        }
        if !task.labels.is_empty() {
            let all: Vec<String> = task.labels.iter().map(|l| format!("#{}", line(l))).collect();
            out.push(fact(t("field.labels"), span(all.join(" "), theme::plain())));
        }
        if let Some(at) = moment(&task.updated) {
            let by = task
                .made_by
                .as_deref()
                .map(|b| format!(" · {}", line(b)))
                .unwrap_or_default();
            out.push(fact(
                t("field.updated"),
                span(format!("{}{by}", ago(&at, &cx.now)), theme::dim()),
            ));
        }
        if !task.body.trim().is_empty() {
            out.push(Row::blank());
            out.extend(markdown::lines(&task.body, room).into_iter().map(Row::from));
        }
        let key = format!("{scope}/{}", task.id);
        if let Some((_, said)) = self.said.as_ref().filter(|(k, s)| *k == key && !s.is_empty()) {
            out.push(Row::blank());
            out.push(Row::head(t("task.comments"), Some(said.len())));
            for c in said {
                out.push(Row::blank());
                let at = moment(&c.created).map(|at| ago(&at, &cx.now)).unwrap_or_default();
                let edited = if c.edited.is_some() {
                    format!(" · {}", t("comment.edited"))
                } else {
                    String::new()
                };
                let who = vec![
                    span(line(&c.author), theme::bold()),
                    span(format!("  {}{edited}", line(&c.machine)), theme::dim()),
                ];
                out.push(Row::item(format!("comment:{}", c.id), who).right(vec![span(at, theme::dim())]));
                out.extend(markdown::lines(&c.body, room).into_iter().map(Row::from));
            }
        }
        out
    }

    /// The comment the cursor is on.
    fn comment(&self) -> Option<&Comment> {
        let id = self
            .one
            .on
            .as_deref()
            .filter(|_| self.two.inside)?
            .strip_prefix("comment:")?;
        self.said.as_ref()?.1.iter().find(|c| c.id == id)
    }

    fn choose_scope(&mut self, cx: &mut Cx) {
        let mut all = vec![(None, t("task.everything").to_string())];
        let now = self.scope.clone().unwrap_or_default();
        all.extend(scopes(cx, &now).into_iter().map(|(id, name)| (Some(id), name)));
        let choices = all
            .iter()
            .map(|(id, name)| Choice::new(name.clone()).now(*id == self.scope))
            .collect();
        let then = on(move |s: &mut Self, _: &mut Cx, i: usize| {
            s.scope = all[i].0.clone();
            s.list.restart();
            s.two.inside = false;
        });
        cx.open(Menu::new(t("task.where"), choices, then));
    }

    fn choose_filter(&mut self, cx: &mut Cx) {
        let mut labels: Vec<String> = Vec::new();
        for scope in cx.data.scopes() {
            for l in cx
                .data
                .board(&scope)
                .into_iter()
                .flat_map(|b| &b.tasks)
                .flat_map(|t| &t.labels)
            {
                if !labels.contains(l) {
                    labels.push(l.clone());
                }
            }
        }
        labels.sort_by_key(|l| l.to_lowercase());
        // which list each mark is of, and what it puts there
        let mut of: Vec<(usize, String)> = Vec::new();
        let mut marks = Vec::new();
        let mut add = |i: usize, group: &'static str, value: &str, name: String, now: &[String]| {
            marks.push(Mark {
                group,
                name,
                on: now.iter().any(|x| x == value),
            });
            of.push((i, value.to_string()));
        };
        let name = |kind: &str, v: &str| any(&format!("{kind}.{v}")).unwrap_or_default().to_string();
        for c in CATEGORIES {
            add(0, t("field.status"), c, name("category", c), &self.filter.categories);
        }
        for p in PRIORITIES {
            add(1, t("field.priority"), p, name("priority", p), &self.filter.priorities);
        }
        for d in DUES {
            add(2, t("field.due"), d, name("due.filter", d), &self.filter.dues);
        }
        for l in &labels {
            add(3, t("field.labels"), l, line(l), &self.filter.labels);
        }
        let checks = Checks::new(cx, t("task.filter"), marks, move |app, now| {
            let mut lists: [Vec<String>; 4] = Default::default();
            for ((i, value), _) in of.iter().zip(now).filter(|(_, on)| **on) {
                lists[*i].push(value.clone());
            }
            let set = on(
                |s: &mut Self, _: &mut Cx, [categories, priorities, dues, labels]: [Vec<String>; 4]| {
                    s.filter = Filter {
                        categories,
                        priorities,
                        dues,
                        labels,
                    };
                },
            );
            set(app, lists);
        });
        cx.open(checks);
    }

    /// Up or down in its status.
    fn shift(&mut self, cx: &mut Cx, down: bool) {
        if self.scope.is_none() {
            return cx.warn(t("task.order-one"));
        }
        let Some((scope, board, task)) = self.chosen(cx) else {
            return;
        };
        let same: Vec<&Task> = board.tasks.iter().filter(|x| x.column == task.column).collect();
        let Some(i) = same.iter().position(|x| x.id == task.id) else {
            return;
        };
        let at = |i: Option<usize>| i.and_then(|i| same.get(i)).map(|x| x.order);
        let order = if down {
            match (at(Some(i + 1)), at(Some(i + 2))) {
                (None, _) => return,
                (Some(a), Some(b)) => (a + b) / 2.0,
                (Some(a), None) => a + 1.0,
            }
        } else {
            match (at(i.checked_sub(1)), at(i.checked_sub(2))) {
                (None, _) => return,
                (Some(a), Some(b)) => (a + b) / 2.0,
                (Some(a), None) => a - 1.0,
            }
        };
        let id = task.id.clone();
        if let Some((_, b)) = cx.data.boards.iter_mut().find(|(s, _)| *s == scope) {
            for x in b.tasks.iter_mut().filter(|x| x.id == id) {
                x.order = order; // seen at once
            }
            b.tasks.sort_by(|a, b| a.order.total_cmp(&b.order));
        }
        cx.ask(
            "task.update",
            json!({ "project": scope, "task": id, "order": order }),
            |app, answer| {
                if let Err(e) = answer {
                    app.cx.fail(&e);
                }
            },
        );
    }

    fn search_key(&mut self, key: &KeyEvent) {
        match key.code {
            KeyCode::Esc => {
                self.text.put("");
                self.typing = false;
            }
            KeyCode::Enter | KeyCode::Down | KeyCode::Tab => self.typing = false,
            _ => {
                let before = self.text.text();
                self.text.key(key);
                if self.text.text() != before {
                    self.list.restart();
                }
            }
        }
    }

    fn draw_head(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        let name = match &self.scope {
            Some(s) => cx.data.scope_name(s),
            None => t("task.everything").into(),
        };
        let mut said = vec![span(name, theme::bold()), span(" ▾", theme::dim())];
        let count = [
            &self.filter.categories,
            &self.filter.priorities,
            &self.filter.dues,
            &self.filter.labels,
        ];
        let count: usize = count.iter().map(|l| l.len()).sum();
        if count > 0 {
            said.push(span(
                format!("   {}", tv("task.filtered", &[("n", &count)])),
                theme::accent(),
            ));
        }
        let room = area.width as usize / 2;
        let said = fit(&said, room);
        let w = said.iter().map(|s| crate::text::width(&s.content)).sum::<usize>() as u16;
        self.head = Rect::new(area.x, area.y, w, 1);
        f.render_widget(Line::from(said), self.head);
        if self.typing || !self.text.is_empty() {
            let x = area.x + w + 3;
            f.render_widget(span("/ ", theme::accent()), Rect::new(x, area.y, 2, 1));
            let field = Rect::new(x + 2, area.y, area.right().saturating_sub(x + 2).min(40), 1);
            self.text.draw(f, field, theme::plain(), self.typing);
        }
    }
}

// ---------- changes ----------

fn set_status(cx: &mut Cx, scope: &str, task: &Task, column: &str, name: &str) {
    if task.column == column {
        return;
    }
    cx.undo_with(
        "task.update",
        json!({ "project": scope, "task": task.id, "column": task.column, "order": task.order }),
    );
    let said = tv("toast.status", &[("name", &task.name()), ("status", &name)]);
    if let Some((_, b)) = cx.data.boards.iter_mut().find(|(s, _)| s == scope) {
        for x in b.tasks.iter_mut().filter(|x| x.id == task.id) {
            x.column = column.into(); // seen at once
        }
    }
    cx.act(
        "task.update",
        json!({ "project": scope, "task": task.id, "column": column }),
        said,
    );
}

fn choose_status(cx: &mut Cx, scope: String, board: &Board, task: &Task) {
    let now = board.column(task).map(|c| c.id.clone()).unwrap_or_default();
    let mut all: Vec<(String, String)> = board.columns.iter().map(|c| (c.id.clone(), c.name())).collect();
    all.push((String::new(), t("category.none").into()));
    let choices = all
        .iter()
        .map(|(id, name)| Choice::new(name.clone()).now(*id == now))
        .collect();
    let task = task.clone();
    cx.open(Menu::new(task.name(), choices, move |app, i| {
        let (id, name) = &all[i];
        set_status(&mut app.cx, &scope, &task, id, name);
    }));
}

/// Done, or not any more.
fn complete(cx: &mut Cx, scope: &str, board: &Board, task: &Task) {
    let to = if board.category(task) == "done" { "todo" } else { "done" };
    match board.first(to) {
        Some(c) => set_status(cx, scope, task, &c.id, &c.name()),
        None => cx.warn(t("task.no-done")),
    }
}

fn choose_priority(cx: &mut Cx, scope: String, task: &Task) {
    let now = task.priority.clone().unwrap_or_else(|| "none".into());
    let name = |p: &str| any(&format!("priority.{p}")).unwrap_or_default();
    let choices = PRIORITIES.iter().map(|p| Choice::new(name(p)).now(*p == now)).collect();
    let task = task.clone();
    cx.open(Menu::new(t("field.priority"), choices, move |app, i| {
        let v = |p: &str| if p == "none" { Value::Null } else { json!(p) };
        let input = |p: &str| json!({ "project": scope, "task": task.id, "priority": v(p) });
        app.cx.undo_with("task.update", input(&now));
        app.cx.act("task.update", input(PRIORITIES[i]), t("toast.done"));
    }));
}

fn delete(cx: &mut Cx, scope: &str, task: &Task) {
    cx.delete(
        "task.delete",
        json!({ "project": scope, "task": task.id }),
        &task.name(),
    );
}

fn labels_of(text: &str) -> Vec<String> {
    let all = text.split(',').map(|l| l.trim().trim_start_matches('#').to_string());
    all.filter(|l| !l.is_empty()).collect()
}

fn fields_of(board: Option<&Board>, task: &Task) -> Vec<Field> {
    let mut columns = vec![(String::new(), t("category.none").to_string())];
    columns.extend(
        board
            .into_iter()
            .flat_map(|b| &b.columns)
            .map(|c| (c.id.clone(), c.name())),
    );
    let now = board
        .and_then(|b| b.column(task))
        .map(|c| c.id.clone())
        .unwrap_or_default();
    let name = |p: &str| any(&format!("priority.{p}")).unwrap_or_default().to_string();
    let mut priorities = vec![(String::new(), name("none"))];
    priorities.extend(PRIORITIES[..3].iter().map(|p| (p.to_string(), name(p))));
    vec![
        Field::line("title", t("field.title"), &task.title).about(t("task.title.about")),
        Field::choice("column", t("field.status"), columns, &now),
        Field::choice(
            "priority",
            t("field.priority"),
            priorities,
            task.priority.as_deref().unwrap_or_default(),
        ),
        Field::line("due", t("field.due"), task.due.as_deref().unwrap_or_default()).about(t("date.about")),
        Field::line("labels", t("field.labels"), &task.labels.join(", ")).about(t("task.labels.about")),
        Field::long("body", t("field.body"), &task.body).about(t("task.body.about")),
    ]
}

/// A field as the engine takes it; an empty one is none.
fn sent(f: &Form, name: &str, today: jiff::civil::Date) -> Value {
    let v = f.value(name);
    match name {
        "due" => Some(typed_date(&v, today)).filter(|d| !d.is_empty()).into(),
        "priority" => Some(v).filter(|p| !p.is_empty()).into(),
        "labels" => json!(labels_of(&v)),
        _ => json!(v),
    }
}

const FIELDS: [&str; 6] = ["title", "column", "priority", "due", "labels", "body"];

pub fn create(cx: &mut Cx, scope: &str) {
    let mut fields = fields_of(cx.data.board(scope), &Task::default());
    fields.insert(
        1,
        Field::choice("project", t("field.project"), scopes(cx, scope), scope),
    );
    let boards: Vec<_> = cx
        .data
        .boards
        .iter()
        .map(|(s, b)| (s.clone(), b.columns.clone()))
        .collect();
    let (today, first) = (cx.today(), scope.to_string());
    let send = move |f: &Form, _: bool| {
        if f.value("title").trim().is_empty() && f.value("body").trim().is_empty() {
            return Err(t("task.empty").to_string());
        }
        let project = f.value("project");
        let mut input = json!({ "project": project });
        for name in FIELDS {
            input[name] = sent(f, name, today);
        }
        // the statuses shown are the ones of the first project: in another one, the same or what counts the same
        let of = |s: &str| {
            boards
                .iter()
                .find(|(id, _)| id == s)
                .map(|(_, c)| c.as_slice())
                .unwrap_or_default()
        };
        let column = f.value("column");
        if project != first && !of(&project).iter().any(|c| c.id == column) {
            let category = of(&first).iter().find(|c| c.id == column).map(|c| &c.category);
            let same = of(&project).iter().find(|c| Some(&c.category) == category);
            input["column"] = json!(same.map(|c| c.id.clone()).unwrap_or_default());
        }
        Ok(vec![("task.create".to_string(), input)])
    };
    let form = Form::new(cx, t("task.new"), fields, send, |app, f, v| {
        let scope = f.value("project");
        app.cx.data.put_task(&scope, &v);
        let id = v["id"].as_str().unwrap_or_default().to_string();
        app.cx.say(tv(
            "toast.created",
            &[(
                "name",
                &app.cx.data.task(&scope, &id).map(Task::name).unwrap_or_default(),
            )],
        ));
        app.cx.go(Target::Task(scope, id));
    });
    cx.open(form);
}

fn edit(cx: &mut Cx, scope: String, board: &Board, task: &Task) {
    let fields = fields_of(Some(board), task);
    // the description this one is written on
    let base = Rc::new(RefCell::new(task.body.clone()));
    let (today, id, project, written) = (cx.today(), task.id.clone(), scope.clone(), base.clone());
    let send = move |f: &Form, force: bool| {
        let mut input = json!({ "project": project, "task": id });
        for name in FIELDS.iter().filter(|n| f.is_changed(n)) {
            input[*name] = sent(f, name, today);
        }
        if f.is_changed("body") && !force {
            input["base_body"] = json!(*written.borrow());
        }
        let any = input.as_object().is_some_and(|o| o.len() > 2);
        Ok(if any {
            vec![("task.update".to_string(), input)]
        } else {
            Vec::new()
        })
    };
    let (input, id) = (json!({ "project": scope }), task.id.clone());
    let title = tv("form.edit", &[("name", &task.name())]);
    let form = Form::new(cx, title, fields, send, move |app, _, v| {
        if !v.is_null() {
            app.cx.data.put_task(&scope, &v);
            app.cx.say(t("toast.done"));
        }
    });
    let form = form.theirs(move |cx, number| {
        let base = base.clone();
        let id = id.clone();
        cx.ask("task.list", input.clone(), move |app, answer| match answer {
            Ok(v) => {
                let mut all = v["tasks"].as_array().into_iter().flatten();
                let Some(task) = all.find(|t| t["id"] == *id) else {
                    return app.cx.warn(t("task.gone"));
                };
                let body = task["body"].as_str().unwrap_or_default();
                if let Some(f) = app.layer::<Form>(number) {
                    f.put("body", body);
                    *base.borrow_mut() = body.into();
                    app.cx.say(t("stale.loaded"));
                }
            }
            Err(e) => app.cx.fail(&e),
        });
    });
    cx.open(form);
}

/// A new comment, or another text for one that is there.
fn write_comment(cx: &mut Cx, scope: &str, task: &str, old: Option<&Comment>) {
    let text = old.map(|c| c.body.as_str()).unwrap_or_default();
    let fields = vec![Field::long("body", t("field.comment"), text).about(t("task.body.about"))];
    let mut input = json!({ "project": scope, "task": task });
    if let Some(c) = old {
        input["comment"] = json!(c.id);
    }
    let (action, title) = match old {
        Some(_) => ("comment.edit", t("comment.edit")),
        None => ("comment.add", t("comment.new")),
    };
    let send = move |f: &Form, _: bool| {
        let body = f.value("body");
        if body.trim().is_empty() {
            return Err(t("comment.empty").to_string());
        }
        let mut input = input.clone();
        input["body"] = json!(body);
        Ok(vec![(action.to_string(), input)])
    };
    let form = Form::new(cx, title, fields, send, |app, _, _| app.cx.say(t("comment.done")));
    cx.open(form);
}

impl Screen for Tasks {
    fn title(&self) -> &'static str {
        "screen.tasks"
    }

    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        if !cx.data.ready {
            return;
        }
        let gone = self.scope.as_deref().is_some_and(|s| cx.data.board(s).is_none());
        if gone {
            self.scope = None;
        }
        self.draw_head(f, Rect::new(area.x + 1, area.y, area.width - 2, 1), cx);
        let area = Rect::new(area.x, area.y + 2, area.width, area.height - 2);
        let (left, right) = self.two.split(area, 50);
        self.two.rule(f, right);
        if let Some(left) = left {
            let before = self.list.on.clone();
            let rows = self.rows(cx);
            self.list.draw(f, left, &rows, !self.two.inside && !self.typing);
            if before != self.list.on {
                self.one.restart(); // it went away: another is shown
                self.two.inside = false;
            }
        }
        match (right, self.chosen(cx)) {
            (Some(right), Some((scope, board, task))) => {
                let size = Rect {
                    width: right.width.min(100),
                    ..right
                };
                let page = self.page(cx, &scope, board, task, size.width as usize - 3);
                self.one.draw(f, size, &page, self.two.inside);
            }
            _ if left.is_none() => self.two.inside = false,
            _ => {}
        }
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        if self.typing {
            self.search_key(key);
            return true;
        }
        if key.modifiers.contains(KeyModifiers::CONTROL) {
            return if self.two.inside {
                self.one.key(key)
            } else {
                self.list.key(key)
            };
        }
        let shift = key.modifiers.contains(KeyModifiers::SHIFT);
        let found = self.chosen(cx).map(|(s, b, t)| (s, b.clone(), t.clone()));
        if self.two.key(key, found.is_some()) {
            return true;
        }
        match (key.code, found) {
            (KeyCode::Char('n'), _) => {
                let scope = self.scope.clone();
                create(cx, &scope_for_new(cx, scope.as_deref()));
            }
            (KeyCode::Char('/'), _) => {
                self.typing = true;
                self.two.inside = false;
            }
            (KeyCode::Char('f'), _) => self.choose_filter(cx),
            (KeyCode::Char('b'), _) => self.choose_scope(cx),
            (KeyCode::Char('v'), _) => self.all = !self.all,
            (KeyCode::Char('r'), _) => {
                let scopes = self.scope.clone().map_or_else(|| cx.data.scopes(), |s| vec![s]);
                trash::open(cx, scopes, &["tasks", "comments"]);
            }
            (KeyCode::Esc, _) if !self.text.is_empty() => self.text.put(""),
            (KeyCode::Esc, _) if !self.filter.is_empty() => self.filter = Filter::default(),
            (KeyCode::Down, _) if shift => self.shift(cx, true),
            (KeyCode::Up, _) if shift => self.shift(cx, false),
            (KeyCode::Char('J'), _) => self.shift(cx, true),
            (KeyCode::Char('K'), _) => self.shift(cx, false),
            (KeyCode::Char('s'), Some((s, b, t))) => choose_status(cx, s, &b, &t),
            (KeyCode::Char('x' | ' '), Some((s, b, t))) => complete(cx, &s, &b, &t),
            (KeyCode::Char('p'), Some((s, _, t))) => choose_priority(cx, s, &t),
            (KeyCode::Char('c'), Some((s, _, t))) => write_comment(cx, &s, &t.id, None),
            (KeyCode::Char('i'), Some((s, _, _))) if crate::tui::data::is_loose(&s) => {
                cx.warn(crate::lang::t("in.looseTask"));
            }
            (KeyCode::Char('i'), Some((s, _, t))) => super::intents::from_task(cx, &s, &t.id, &t.name()),
            (KeyCode::Char('e'), Some((s, b, t))) => match self.comment() {
                Some(c) => write_comment(cx, &s, &t.id, Some(c)),
                None => edit(cx, s, &b, &t),
            },
            (KeyCode::Char('D') | KeyCode::Delete, Some((s, _, task))) => match self.comment() {
                Some(c) => {
                    let input = json!({ "project": s, "task": task.id, "comment": c.id });
                    cx.delete("comment.delete", input, t("field.comment"));
                }
                None => delete(cx, &s, &task),
            },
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

    fn paste(&mut self, _cx: &mut Cx, text: &str) {
        if self.typing {
            self.text.insert(text);
        }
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
            _ if self.head.contains((x, y).into()) => self.choose_scope(cx),
            _ => {
                self.typing = false;
                match list.click(x, y) {
                    Click::Nothing => {}
                    Click::Chose if !inside => {
                        self.one.restart();
                        self.two.inside = !self.two.wide;
                    }
                    _ => self.two.inside = true,
                }
            }
        }
    }

    fn hints(&self, _cx: &Cx) -> Vec<Hint> {
        if self.typing {
            return vec![("Enter", "key.keep"), ("Esc", "key.clear")];
        }
        let mut out = vec![("↑↓", "key.move")];
        if self.two.inside {
            out.push(("Esc", "key.back"));
        } else {
            out.push(("Enter", "key.open"));
        }
        out.extend([
            ("n", "key.new"),
            ("x", "key.done"),
            ("s", "key.status"),
            ("e", "key.edit"),
            ("/", "key.search"),
            ("c", "key.comment"),
            ("i", "key.intent"),
            ("f", "key.filter"),
            ("b", "key.project"),
            ("p", "key.priority"),
            ("D", "key.delete"),
            ("r", "key.restore"),
            ("v", "key.done-ones"),
            ("Shift+↑↓", "key.order"),
        ]);
        out
    }

    fn open(&mut self, cx: &mut Cx, to: &Target) -> bool {
        match to {
            Target::Tasks(scope) => {
                if self.scope.as_ref() != Some(scope) {
                    self.scope = Some(scope.clone());
                    self.list.restart();
                }
                self.two.inside = false;
            }
            Target::Task(scope, id) => {
                if self.scope.as_ref().is_some_and(|s| s != scope) || !cx.data.scopes().contains(scope) {
                    self.scope = Some(scope.clone());
                }
                // nothing hides what is asked for
                self.text.put("");
                self.typing = false;
                self.filter = Filter::default();
                let done = cx
                    .data
                    .board(scope)
                    .zip(cx.data.task(scope, id))
                    .is_some_and(|(b, t)| b.category(t) == "done");
                self.all |= done;
                self.list.choose(format!("{scope}/{id}"));
                self.one.restart();
                self.two.inside = true;
            }
            _ => return false,
        }
        true
    }

    fn care(&mut self, cx: &mut Cx) {
        let shows = self.two.wide || self.two.inside;
        let Some(key) = self.list.on.clone().filter(|_| shows) else {
            return;
        };
        let same = self.said.as_ref().is_some_and(|(k, _)| *k == key);
        if (same && !self.stale) || self.asking.as_ref() == Some(&key) {
            return;
        }
        let Some((scope, _, task)) = self.chosen(cx) else {
            return;
        };
        self.stale = false;
        if task.comments.unwrap_or(0) == 0 {
            self.said = Some((key, Vec::new()));
            return;
        }
        let input = json!({ "project": scope, "task": task.id });
        self.asking = Some(key.clone());
        cx.ask(
            "comment.list",
            input,
            on(move |s: &mut Self, _: &mut Cx, answer: Answer| {
                if s.asking.as_ref() != Some(&key) {
                    return; // another one is chosen by now
                }
                s.asking = None;
                let list = answer
                    .ok()
                    .map(|v| if v.is_array() { v } else { v["comments"].clone() });
                let list = list.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
                s.said = Some((key, list));
            }),
        );
    }

    fn changed(&mut self, _cx: &mut Cx) {
        self.stale = true;
    }

    fn context(&self, cx: &Cx) -> Map<String, Value> {
        let mut out = Map::new();
        if let Some(s) = &self.scope {
            out.insert("project".into(), json!(s));
        }
        if let Some((scope, _, task)) = self.chosen(cx) {
            out.insert("project".into(), json!(scope));
            out.insert("task".into(), json!(task.id));
        }
        if let Some(c) = self.comment() {
            out.insert("comment".into(), json!(c.id));
        }
        out
    }
}
