//! The intents: what is being developed, from the idea to the code built. The list by project and the page of one, with
//! what it waits for first. Its conversation, a document of it and its construction take the whole screen.

mod build;
mod closing;
mod decide;
mod document;
mod editor;
mod flow;
mod graph;
mod model;
mod new;
mod page;
mod quiz;
mod sheet;
mod talk;

use std::time::Instant;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, text::Line};
use serde_json::{Map, Value, json};

use self::{
    build::Build,
    decide::Act,
    document::Document,
    model::{Intent, Standing, grouped, text},
    talk::Talk,
};
use super::Two;
use crate::{
    lang::{count, t, tv},
    text::{cut, width},
    tui::{
        Answer, Cx, Hint, Screen, Target,
        menu::{Choice, Menu},
        on,
        rows::{Click, Row, Rows, span},
        theme, trash,
    },
};
pub use model::via_name;
pub use new::from_task;

/// Everything of one intent.
struct Page {
    key: String,
    intent: Intent,
    history: Vec<Value>,
    rounds: Vec<Value>,
    facts: Vec<Value>,
    children: Vec<Intent>,
    issue: Option<String>,
    criteria: Vec<Value>,
}

/// What shows of the chosen intent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum View {
    #[default]
    Page,
    Talk,
    Document,
    Build,
}

#[derive(Default)]
pub struct Intents {
    /// One project's; none: those of the area.
    scope: Option<String>,
    all: Option<Vec<Intent>>,
    asking_list: bool,
    list_stale: bool,
    canceled: bool,
    /// The one to go to, until the list has it.
    wanted: Option<String>,
    list: Rows,
    one: Rows,
    two: Two,
    view: View,
    page: Option<Page>,
    /// Why the chosen one cannot be shown.
    failed: Option<(String, String)>,
    asking: Option<String>,
    stale: bool,
    /// The agents there are for the project of the page.
    agents: Option<(String, Value)>,
    asking_agents: bool,
    /// Of that project: its repos.
    settings: Value,
    /// What each row of the page does.
    acts: Vec<(String, Act)>,
    talk: Talk,
    document: Document,
    build: Build,
    head: Rect,
}

impl Intents {
    /// What is chosen, once it came.
    fn page(&self) -> Option<&Page> {
        self.page.as_ref().filter(|p| self.list.on.as_deref() == Some(&p.key))
    }
    /// The page is on the screen, whole or beside the list.
    fn shows(&self) -> bool {
        self.two.wide || self.two.inside
    }

    fn row(&self, i: &Intent, under: bool) -> Row {
        let standing = i.standing();
        let over = i.is_canceled() || standing == Standing::Done;
        let (mark, style) = if i.invalid.is_some() {
            ("! ", theme::bad())
        } else if i.is_canceled() {
            ("× ", theme::dim())
        } else {
            match standing {
                Standing::Done => ("✓ ", theme::good()),
                Standing::Waiting => ("● ", theme::warn()),
                Standing::Running => ("◐ ", theme::accent()),
                Standing::Ready => ("○ ", theme::plain()),
                Standing::Later => ("◌ ", theme::dim()),
            }
        };
        let plain = if over { theme::dim() } else { theme::plain() };
        let mut left = vec![
            span(if under { "  " } else { "" }, theme::plain()),
            span(mark, style),
            span(format!("{} ", i.id), theme::dim()),
            span(i.name(), plain),
            span(format!("  {}", i.profile_name()), theme::dim()),
        ];
        if i.construction.is_some() && i.is_built() && !over {
            let c = i.construction.as_ref().map(|c| format!("  {}/{}", c.done, c.total));
            left.push(span(c.unwrap_or_default(), theme::dim()));
        }
        let style = match standing {
            Standing::Waiting if !over => theme::warn(),
            Standing::Running if !over => theme::accent(),
            _ => theme::dim(),
        };
        Row::item(i.key(), left).right(vec![span(i.state_name(), style)])
    }

    fn rows(&self, cx: &Cx) -> Vec<Row> {
        let Some(all) = &self.all else { return Vec::new() };
        let shown: Vec<Intent> = all
            .iter()
            .filter(|i| self.canceled || !i.is_canceled() || self.list.on.as_deref() == Some(&i.key()))
            .cloned()
            .collect();
        let groups = grouped(&shown);
        // the projects in the user's order, those with something that waits for them first
        let mut projects: Vec<&str> = Vec::new();
        for (i, _) in &groups {
            if !projects.contains(&i.project.as_str()) {
                projects.push(&i.project);
            }
        }
        let place = |p: &str| cx.data.projects.iter().position(|x| x.id == p).unwrap_or(usize::MAX);
        projects.sort_by_key(|p| {
            let waits = shown.iter().any(|i| i.project == *p && i.needs_you && i.is_active());
            (!waits, place(p))
        });
        let mut out = Vec::new();
        for p in projects {
            if !out.is_empty() {
                out.push(Row::blank());
            }
            let mine: Vec<_> = groups.iter().filter(|(i, _)| i.project == p).collect();
            let n = mine.iter().map(|(_, under)| 1 + under.len()).sum();
            out.push(Row::head(cx.data.scope_name(p), Some(n)));
            for (i, under) in mine {
                out.push(self.row(i, false));
                out.extend(under.iter().map(|c| self.row(c, true)));
            }
        }
        if out.is_empty() {
            out.push(Row::note(t("in.empty")));
        }
        let hidden = all.len() - shown.len();
        if hidden > 0 {
            out.push(Row::blank());
            out.push(Row::note(tv("in.hidden", &[("n", &hidden)])));
        }
        out
    }

    fn choose_scope(&mut self, cx: &mut Cx) {
        let mut all = vec![(None, t("task.everything").to_string())];
        let here = cx.data.here().filter(|p| p.status != "archived");
        all.extend(here.map(|p| (Some(p.id.clone()), cx.data.scope_name(&p.id))));
        let choices = all
            .iter()
            .map(|(id, name)| Choice::new(name.clone()).now(*id == self.scope));
        let choices = choices.collect();
        let then = on(move |s: &mut Self, _: &mut Cx, i: usize| {
            s.scope.clone_from(&all[i].0);
            s.leave();
            (s.all, s.asking_list) = (None, false);
            s.list.restart();
        });
        cx.open(Menu::new(t("in.where"), choices, then));
    }

    /// Back to the list.
    fn leave(&mut self) {
        self.view = View::Page;
        self.two.inside = false;
    }
    fn show(&mut self, view: View) {
        self.view = view;
        self.two.inside = true;
        match view {
            View::Talk => self.talk.open(),
            View::Build => self.build.open(),
            _ => {}
        }
    }
    /// Another one is chosen: from the start of its page.
    fn restart(&mut self) {
        self.one.restart();
        self.view = View::Page;
        self.acts.clear();
    }

    fn draw_head(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        let name = match &self.scope {
            Some(s) => cx.data.scope_name(s),
            None => t("task.everything").into(),
        };
        let waits = self
            .all
            .iter()
            .flatten()
            .filter(|i| i.needs_you && i.is_active())
            .count();
        let room = area.width as usize;
        let name = cut(&name, room / 2);
        self.head = Rect::new(area.x, area.y, width(&name) as u16 + 2, 1);
        let mut said = vec![span(name, theme::bold()), span(" ▾", theme::dim())];
        if waits > 0 {
            let text = count("in.waitOne", "in.waitMany", waits);
            said.push(span(format!("   {text}"), theme::warn()));
        }
        f.render_widget(Line::from(said), area);
    }

    /// The title of what fills the screen, with the way back.
    fn draw_over(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        let Some(p) = self.page() else {
            self.view = View::Page;
            return;
        };
        let what = match self.view {
            View::Talk => t("ag.title"),
            View::Document => p.intent.stage_name(self.document.kind()),
            _ => p.intent.stage_name("construction"),
        };
        let name = cut(&p.intent.name(), (area.width as usize).saturating_sub(width(what) + 14));
        let head = vec![
            span("‹ ", theme::accent()),
            span(format!("{} ", p.intent.id), theme::dim()),
            span(name, theme::bold()),
            span(format!("  {what}"), theme::accent()),
        ];
        let line = Rect::new(area.x + 1, area.y, area.width - 2, 1);
        self.head = Rect { width: 2, ..line };
        f.render_widget(Line::from(head), line);
        let below = Rect::new(area.x, area.y + 2, area.width, area.height - 2);
        let Some(p) = self.page.as_ref() else { return };
        match self.view {
            View::Talk => self
                .talk
                .draw(f, below, cx, &p.intent, self.agents.as_ref().map(|a| &a.1)),
            View::Document => self.document.draw(f, below, cx, &p.intent),
            View::Build => self.build.draw(f, below, cx, &p.intent),
            View::Page => {}
        }
    }

    // ---------- what it asks for ----------

    fn care_list(&mut self, cx: &mut Cx) {
        if self.asking_list || (self.all.is_some() && !self.list_stale) || !cx.data.ready {
            return;
        }
        (self.asking_list, self.list_stale) = (true, false);
        let scope = self.scope.clone();
        let input = scope.as_ref().map_or(json!({}), |s| json!({ "project": s }));
        cx.ask(
            "intent.list",
            input,
            on(move |s: &mut Self, cx: &mut Cx, answer: Answer| {
                if s.scope != scope {
                    return; // of another project by now
                }
                s.asking_list = false;
                match answer {
                    Ok(v) => s.all = Some(v.as_array().into_iter().flatten().map(Intent::read).collect()),
                    Err(e) => {
                        s.all.get_or_insert_default(); // not again and again
                        cx.fail(&e);
                    }
                }
            }),
        );
    }

    fn care_page(&mut self, cx: &mut Cx) {
        let Some(key) = self.list.on.clone().filter(|_| self.shows()) else {
            return;
        };
        let has = self.page().is_some() || self.failed.as_ref().is_some_and(|(k, _)| *k == key);
        if (has && !self.stale) || self.asking.as_ref() == Some(&key) {
            return;
        }
        let Some((project, name)) = key.split_once('/') else {
            return;
        };
        self.stale = false;
        self.asking = Some(key.clone());
        let input = json!({ "project": project, "intent": name });
        cx.ask(
            "intent.get",
            input,
            on(move |s: &mut Self, _: &mut Cx, answer: Answer| {
                if s.asking.as_ref() != Some(&key) {
                    return; // another one is chosen by now
                }
                s.asking = None;
                match answer {
                    Ok(v) => {
                        let list = |k: &str| v[k].as_array().cloned().unwrap_or_default();
                        s.failed = None;
                        let page = Page {
                            intent: Intent::read(&v["intent"]),
                            history: list("history"),
                            rounds: list("rounds"),
                            facts: list("facts"),
                            children: list("children").iter().map(Intent::read).collect(),
                            issue: v["issue"].as_str().map(str::to_string),
                            criteria: list("criteria"),
                            key,
                        };
                        s.document.criteria = page.criteria.iter().map(|c| text(c, "id").to_string()).collect();
                        s.document.changed(&page.intent);
                        s.build.changed();
                        s.page = Some(page);
                    }
                    Err(e) => {
                        s.page = None;
                        s.failed = Some((key, e.message));
                    }
                }
            }),
        );
    }

    fn care_agents(&mut self, cx: &mut Cx) {
        let Some(project) = self.page().map(|p| p.intent.project.clone()) else {
            return;
        };
        if self.asking_agents || self.agents.as_ref().is_some_and(|(p, _)| *p == project) {
            return;
        }
        self.asking_agents = true;
        let input = json!({ "project": project });
        let then = on(|s: &mut Self, _: &mut Cx, answer: Answer| {
            s.settings = answer.unwrap_or_default();
            s.document.repos = s.repos();
        });
        cx.ask("project.settings", input.clone(), then);
        cx.ask(
            "agent.choices",
            input,
            on(move |s: &mut Self, _: &mut Cx, answer: Answer| {
                s.asking_agents = false;
                s.agents = Some((project, answer.unwrap_or_default()));
            }),
        );
    }

    fn draw_page(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        if let Some((_, why)) = self.failed.as_ref().filter(|(k, _)| self.list.on.as_ref() == Some(k)) {
            f.render_widget(span(why.clone(), theme::dim()), area);
            return;
        }
        let Some(p) = self.page() else { return };
        let size = Rect {
            width: area.width.min(100),
            ..area
        };
        let s = page::rows(cx, p, self.talk.live(&p.key), self.agents.as_ref().map(|a| &a.1), {
            size.width as usize - 3
        });
        s.draw(f, size, &mut self.one, self.two.inside);
        self.acts = s.acts;
    }

    /// The keys of what fills the screen.
    fn key_over(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        let Some(i) = self.page().map(|p| p.intent.clone()) else {
            return false;
        };
        if key.code == KeyCode::Char('s') && key.modifiers.is_empty() {
            self.stop(cx, &i);
            return true;
        }
        let act = match self.view {
            View::Talk => return self.talk.key(cx, &i, self.agents.as_ref().map(|a| &a.1), key),
            View::Document => self.document.key(key),
            _ => self.build.key(key, &i),
        };
        let used = act.is_some();
        if let Some(act) = act {
            self.act(cx, act);
        }
        used
    }

    fn enter(&mut self, cx: &mut Cx) {
        let act = self.one.on.as_ref().filter(|_| self.one.sees_choice());
        let act = act.and_then(|k| self.acts.iter().find(|(id, _)| id == k));
        if let Some(act) = act.map(|(_, a)| a.clone()) {
            self.act(cx, act);
        }
    }
}

impl Screen for Intents {
    fn title(&self) -> &'static str {
        "screen.intents"
    }

    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        if self.view != View::Page {
            self.draw_over(f, area, cx);
            if self.view != View::Page {
                return;
            }
        }
        if let Some(k) = self.wanted.clone() {
            if self.all.iter().flatten().any(|i| i.key() == k) {
                self.list.choose(k);
                self.wanted = None;
            } else if self.all.is_some() && !self.asking_list && !self.list_stale {
                self.wanted = None; // it is not there any more
            }
        }
        self.draw_head(f, Rect::new(area.x + 1, area.y, area.width - 2, 1), cx);
        let area = Rect::new(area.x, area.y + 2, area.width, area.height - 2);
        let (left, right) = self.two.split(area, 46);
        self.two.rule(f, right);
        if let Some(left) = left {
            let before = self.list.on.clone();
            let rows = self.rows(cx);
            self.list.draw(f, left, &rows, !self.two.inside);
            if before != self.list.on && self.all.is_some() && self.wanted.is_none() {
                self.restart();
                self.two.inside = false;
            }
        }
        if let Some(right) = right {
            self.draw_page(f, right, cx);
        }
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        if self.view != View::Page {
            let used = self.key_over(cx, key);
            if !used && matches!(key.code, KeyCode::Esc | KeyCode::Left | KeyCode::Char('h')) {
                self.view = View::Page;
                return true;
            }
            return used;
        }
        if key.modifiers.contains(KeyModifiers::CONTROL) {
            let rows = if self.two.inside { &mut self.one } else { &mut self.list };
            return rows.key(key);
        }
        let inside = self.two.inside;
        if self.two.key(key, self.list.on.is_some()) {
            return true;
        }
        let page = self.page().map(|p| p.intent.clone());
        match (key.code, page) {
            (KeyCode::Enter, _) if inside => self.enter(cx),
            (KeyCode::Char('n'), _) => new::start(cx, self.scope.clone()),
            (KeyCode::Char('b'), _) => self.choose_scope(cx),
            (KeyCode::Char('v'), _) => self.canceled = !self.canceled,
            (KeyCode::Char('r'), _) => {
                let here = || cx.data.here().map(|p| p.id.clone()).collect();
                let scopes = self.scope.clone().map_or_else(here, |s| vec![s]);
                trash::open(cx, scopes, &["intents"]);
            }
            (KeyCode::Char('t'), Some(i)) if i.is_active() && i.children.is_none() => self.show(View::Talk),
            (KeyCode::Char('w'), Some(i)) if i.is_built() || i.construction.is_some() => self.show(View::Build),
            (KeyCode::Char('s'), Some(i)) => self.stop(cx, &i),
            (KeyCode::Char('x'), Some(i)) => self.act(cx, if i.is_canceled() { Act::Reopen } else { Act::Cancel }),
            (KeyCode::Char('D') | KeyCode::Delete, Some(_)) => self.act(cx, Act::Delete),
            _ if inside => return self.one.key(key),
            _ => {
                let before = self.list.on.clone();
                let used = self.list.key(key);
                if before != self.list.on {
                    self.restart();
                }
                return used;
            }
        }
        true
    }

    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) {
        let (x, y) = (mouse.column, mouse.row);
        let on_head = self.head.contains((x, y).into());
        if self.view != View::Page {
            if on_head && matches!(mouse.kind, MouseEventKind::Down(_)) {
                self.view = View::Page;
                return;
            }
            let enter = match self.view {
                View::Talk => self.talk.mouse(mouse),
                View::Document => self.document.mouse(mouse),
                _ => self.build.mouse(mouse),
            };
            if enter {
                self.key_over(cx, &KeyEvent::from(KeyCode::Enter));
            }
            return;
        }
        let inside = if self.two.wide {
            self.one.holds(x, y)
        } else {
            self.two.inside
        };
        let rows = if inside { &mut self.one } else { &mut self.list };
        match mouse.kind {
            MouseEventKind::ScrollDown => rows.scroll(true, 3),
            MouseEventKind::ScrollUp => rows.scroll(false, 3),
            _ if on_head => self.choose_scope(cx),
            _ => match rows.click(x, y) {
                Click::Nothing => {}
                Click::Chose if !inside => {
                    self.restart();
                    self.two.inside = !self.two.wide;
                }
                Click::Again if !inside => self.two.inside = true,
                _ => {
                    self.two.inside = true;
                    self.enter(cx);
                }
            },
        }
    }

    fn hints(&self, _cx: &Cx) -> Vec<Hint> {
        let page = self.page().map(|p| &p.intent);
        match self.view {
            View::Talk => return self.talk.hints(page),
            View::Document => return self.document.hints(page),
            View::Build => return self.build.hints(page),
            View::Page => {}
        }
        let mut out = vec![("↑↓", "key.move")];
        if self.two.inside {
            out.extend([("Enter", "key.choose"), ("Esc", "key.back")]);
        } else {
            out.push(("Enter", "key.open"));
        }
        let runs = self
            .page()
            .and_then(|p| self.talk.live(&p.key))
            .is_some_and(|l| l.is_running());
        if runs {
            out.push(("s", "key.stop"));
        }
        out.push(("n", "key.new"));
        if page.is_some_and(|i| i.is_active() && i.children.is_none()) {
            out.push(("t", "key.talk"));
        }
        if page.is_some_and(|i| i.is_built() || i.construction.is_some()) {
            out.push(("w", "key.build"));
        }
        out.push(("b", "key.project"));
        if let Some(i) = page {
            out.push(("x", if i.is_canceled() { "key.reopen" } else { "key.cancel-it" }));
        }
        out.extend([("v", "key.canceled-ones"), ("D", "key.delete"), ("r", "key.restore")]);
        out
    }

    fn open(&mut self, cx: &mut Cx, to: &Target) -> bool {
        let Target::Intent(project, name) = to else {
            return false;
        };
        let here = cx.data.here().any(|p| p.id == *project);
        if self.scope.as_ref().is_some_and(|s| s != project) || !here {
            self.scope = Some(project.clone());
            (self.all, self.asking_list) = (None, false);
        }
        let key = format!("{project}/{name}");
        self.list.choose(key.clone());
        self.wanted = Some(key);
        self.restart();
        self.two.inside = true;
        self.list_stale = true;
        true
    }

    fn care(&mut self, cx: &mut Cx) {
        self.care_list(cx);
        self.care_page(cx);
        self.care_agents(cx);
        if let Some(p) = self.page.as_ref() {
            match self.view {
                View::Document => self.document.care(cx, &p.intent),
                View::Build => self.build.care(cx, &p.intent),
                _ => {}
            }
        }
    }

    fn changed(&mut self, _cx: &mut Cx) {
        (self.list_stale, self.stale) = (true, true);
    }

    fn follows(&self) -> Option<(String, Value)> {
        let i = &self.page().filter(|_| self.shows())?.intent;
        let quiet = i.invalid.is_some() || i.children.is_some() || i.is_built();
        (!quiet || self.view == View::Talk).then(|| ("conversation.watch".into(), i.with(&json!({}))))
    }
    fn told(&mut self, _cx: &mut Cx, event: Answer) {
        if let (Some(key), Ok(event)) = (self.list.on.clone(), event) {
            self.talk.told(&key, &event);
        }
    }
    fn wakes(&self) -> Option<Instant> {
        self.build.wakes().filter(|_| self.view == View::Build)
    }

    fn context(&self, _cx: &Cx) -> Map<String, Value> {
        let mut out = Map::new();
        if let Some(s) = &self.scope {
            out.insert("project".into(), json!(s));
        }
        if let Some((project, name)) = self.list.on.as_deref().and_then(|k| k.split_once('/')) {
            out.insert("project".into(), json!(project));
            out.insert("intent".into(), json!(name));
        }
        out
    }
}
