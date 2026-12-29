//! The user's own copy of a list the agent proposed, changed here and sent whole: the intents of a split, and the work
//! units of a plan.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect};
use serde_json::{Value, json};

use super::{
    decide::Act,
    graph::{free_key, has_circle, key, merge, phase_of, remove, split, strings},
    model::{Intent, PROFILES, TYPES, profile_name, text, type_for},
    sheet::Sheet,
};
use crate::{
    lang::{t, tv},
    text::line,
    tui::{
        App, Cx, Flow, Hint, Layer,
        form::{Field, Form},
        frame,
        menu::{Checks, Choice, Mark, Menu},
        rows::{Click, Rows, span},
        theme,
    },
};

pub struct Editor {
    intent: Intent,
    /// A plan's work units; else the intents of a split.
    plan: bool,
    version: Value,
    first: Vec<Value>,
    items: Vec<Value>,
    /// Those the plan can use, by name.
    repos: Vec<String>,
    /// What the work units have to cover.
    criteria: Vec<String>,
    /// Those before each change, the last one last.
    before: Vec<Vec<Value>>,
    rows: Rows,
    busy: bool,
    wrong: Option<String>,
    number: u64,
}

/// The criteria that no work unit covers.
pub fn uncovered(units: &[Value], criteria: &[String]) -> Vec<String> {
    let covered: Vec<String> = units.iter().flat_map(|u| strings(&u["criteria"])).collect();
    criteria.iter().filter(|c| !covered.contains(c)).cloned().collect()
}

/// Why a plan cannot be approved as it is.
pub fn plan_problem(units: &[Value], repos: &[String], criteria: &[String]) -> Option<String> {
    let empty = |u: &Value, k| text(u, k).trim().is_empty();
    if units.is_empty() || units.iter().any(|u| empty(u, "title") || empty(u, "description")) {
        return Some(t("pl.unwritten").into());
    }
    if !repos.is_empty() && units.iter().any(|u| strings(&u["repos"]).is_empty()) {
        return Some(t("pl.noRepo").into());
    }
    let left = uncovered(units, criteria);
    (!left.is_empty()).then(|| format!("{} {}", t("pl.uncovered"), left.join(", ")))
}

/// What the plan's work units can be built in: the project's repos and those the plan creates.
pub fn repos_of(plan: &Value, own: &[String]) -> Vec<String> {
    let mut all = own.to_vec();
    for r in plan["repos"].as_array().into_iter().flatten() {
        let name = text(r, "name").to_string();
        if !name.is_empty() && !all.contains(&name) {
            all.push(name);
        }
    }
    all
}

/// The words of a list typed in one line.
fn words(s: &str) -> Vec<String> {
    let all = s.split([',', ' ', ';', '\n']).map(str::trim);
    all.filter(|w| !w.is_empty()).map(str::to_string).collect()
}

impl Editor {
    pub fn new(cx: &mut Cx, intent: &Intent, plan: bool, repos: Vec<String>, criteria: Vec<String>) -> Self {
        let list = if plan { &intent.plan } else { &intent.split };
        let items = list[if plan { "units" } else { "items" }].as_array();
        let items = items.cloned().unwrap_or_default();
        Self {
            intent: intent.clone(),
            plan,
            version: list["version"].clone(),
            first: items.clone(),
            items,
            repos,
            criteria,
            before: Vec::new(),
            rows: Rows::default(),
            busy: false,
            wrong: None,
            number: cx.number(),
        }
    }

    fn at(&self) -> Option<usize> {
        let on = self.rows.on.as_deref()?;
        self.items.iter().position(|x| key(x) == on)
    }
    fn title(&self, k: &str) -> String {
        let item = self.items.iter().find(|x| key(x) == k);
        let title = item.map(|x| line(text(x, "title"))).unwrap_or_default();
        if title.trim().is_empty() {
            t("sp.untitled").into()
        } else {
            title
        }
    }
    fn put(&mut self, items: Vec<Value>) {
        let old = std::mem::replace(&mut self.items, items);
        self.before.push(old);
        self.wrong = None;
    }

    fn problem(&self) -> Option<String> {
        if has_circle(&self.items) {
            return Some(t("sp.circle").into());
        }
        if self.plan {
            return plan_problem(&self.items, &self.repos, &self.criteria);
        }
        let empty = |x: &Value, k| text(x, k).trim().is_empty();
        let bad = self.items.is_empty() || self.items.iter().any(|x| empty(x, "title") || empty(x, "description"));
        bad.then(|| t("in.unwritten").into())
    }

    fn send(&mut self, cx: &mut Cx) {
        if self.busy {
            return;
        }
        self.wrong = self.problem();
        if self.wrong.is_some() {
            return;
        }
        let mut more = json!({ "version": self.version });
        let done = if self.plan {
            more["what"] = "plan".into();
            more["verdict"] = "approved".into();
            if self.items != self.first {
                more["units"] = json!(self.items);
                more["repos"] = self.intent.plan["repos"].as_array().cloned().unwrap_or_default().into();
            }
            t("pl.approvedToast").to_string()
        } else {
            more["what"] = "split".into();
            more["items"] = json!(self.items);
            tv("sp.createdToast", &[("n", &self.items.len())])
        };
        self.busy = true;
        let number = self.number;
        cx.ask(
            "intent.decide",
            self.intent.with(&more),
            move |app, answer| match answer {
                Ok(_) => {
                    app.close(number);
                    app.cx.say(done);
                }
                Err(e) => match app.layer::<Self>(number) {
                    Some(l) => {
                        l.busy = false;
                        l.wrong = Some(line(&e.message));
                    }
                    None => app.cx.fail(&e),
                },
            },
        );
    }

    fn edit(&mut self, cx: &mut Cx, k: String) {
        let Some(x) = self.items.iter().find(|x| key(x) == k) else {
            return;
        };
        let mut fields = vec![Field::line("title", t("in.titleLabel"), text(x, "title"))];
        if self.plan {
            let covers = strings(&x["criteria"]).join(", ");
            fields.push(Field::line("criteria", t("pl.covers"), &covers).about(t("pl.criteria")));
            if self.repos.len() > 1 {
                let repos = strings(&x["repos"]).join(", ");
                fields.push(Field::line("repos", t("pl.repos"), &repos).about(self.repos.join(", ")));
            }
            fields.push(Field::long("description", t("sp.description"), text(x, "description")).about(t("pl.shows")));
        } else {
            let profiles = PROFILES.iter().map(|p| (p.to_string(), profile_name(p).to_string()));
            let types = TYPES.iter().map(|p| (p.to_string(), p.to_string())).collect();
            fields.extend([
                Field::choice("profile", t("in.profileLabel"), profiles.collect(), text(x, "profile")),
                Field::choice("type", t("in.typeLabel"), types, text(x, "type")).about(t("in.typeHelp")),
                Field::long("description", t("sp.description"), text(x, "description")),
            ]);
        }
        let title = self.title(&k);
        let number = self.number;
        let (known, repos) = (self.criteria.clone(), self.repos.clone());
        let send = move |f: &Form, _: bool| {
            let unknown = |name: &str, all: &[String]| words(&f.value(name)).into_iter().find(|w| !all.contains(w));
            match unknown("criteria", &known).or_else(|| unknown("repos", &repos)) {
                Some(w) => Err(tv("in.unknown", &[("what", &w)])),
                None => Ok(vec![]),
            }
        };
        let form = Form::new(cx, title, fields, send, move |app, f, _| {
            let Some(l) = app.layer::<Self>(number) else { return };
            let mut items = l.items.clone();
            let Some(x) = items.iter_mut().find(|x| key(x) == k) else {
                return;
            };
            for name in ["title", "description", "profile", "type"] {
                if f.is_changed(name) {
                    x[name] = f.value(name).trim().into();
                }
            }
            if f.is_changed("profile") && !f.is_changed("type") {
                x["type"] = type_for(text(x, "profile"), "", text(x, "type")).into();
            }
            for name in ["criteria", "repos"] {
                if f.is_changed(name) {
                    x[name] = json!(words(&f.value(name)));
                }
            }
            l.put(items);
        });
        cx.open(form);
    }

    fn add(&mut self, cx: &mut Cx) {
        let made = free_key(&self.items, "new");
        let mut item = json!({ "key": made, "title": "", "description": "", "depends_on": [] });
        let more = if self.plan {
            json!({ "criteria": [], "repos": if self.repos.len() == 1 { self.repos.clone() } else { vec![] } })
        } else {
            json!({ "profile": "feature", "type": "feat", "reason": "", "created": null })
        };
        for (k, v) in more.as_object().into_iter().flatten() {
            item[k] = v.clone();
        }
        let mut items = self.items.clone();
        items.push(item);
        self.put(items);
        self.rows.choose(made.clone());
        self.edit(cx, made);
    }

    fn others(&self, me: &str) -> Vec<String> {
        let all = self.items.iter().map(|x| key(x).to_string());
        all.filter(|k| k != me).collect()
    }

    fn needs(&mut self, cx: &mut Cx, at: usize) {
        let me = key(&self.items[at]).to_string();
        let now = strings(&self.items[at]["depends_on"]);
        let others = self.others(&me);
        if others.is_empty() {
            return;
        }
        let one = |k: &String| Mark {
            group: "",
            name: self.title(k),
            on: now.contains(k),
        };
        let marks = others.iter().map(one).collect();
        let number = self.number;
        let checks = Checks::new(cx, t("sp.dependsOn"), marks, move |app: &mut App, on: &[bool]| {
            let Some(l) = app.layer::<Self>(number) else { return };
            let mut items = l.items.clone();
            let picked: Vec<&String> = others.iter().zip(on).filter(|(_, on)| **on).map(|(k, _)| k).collect();
            if let Some(x) = items.iter_mut().find(|x| key(x) == me) {
                x["depends_on"] = json!(picked);
            }
            l.put(items);
        });
        cx.open(checks);
    }

    fn merge(&mut self, cx: &mut Cx, at: usize) {
        let from = key(&self.items[at]).to_string();
        let others = self.others(&from);
        let choices = others.iter().map(|k| Choice::new(self.title(k))).collect();
        let number = self.number;
        cx.open(Menu::new(t("sp.merge"), choices, move |app, i| {
            let Some(l) = app.layer::<Self>(number) else { return };
            match merge(&l.items, &from, &others[i]) {
                Some(items) => {
                    l.put(items);
                    l.rows.choose(others[i].clone());
                }
                None => l.wrong = Some(t("sp.mergeCircle").into()),
            }
        }));
    }

    fn shift(&mut self, at: usize, down: bool) {
        let to = if down { at + 1 } else { at.wrapping_sub(1) };
        if to < self.items.len() {
            let mut items = self.items.clone();
            items.swap(at, to);
            self.put(items);
        }
    }

    fn sheet(&self, room: usize) -> Sheet {
        let mut s = Sheet::new(room);
        for x in &self.items {
            let k = key(x);
            let phase = phase_of(&self.items, k).map_or("! ".into(), |n| format!("{n} "));
            let left = vec![span(phase, theme::accent()), span(self.title(k), theme::bold())];
            s.item(k, left, Act::Nothing);
            let said = if self.plan {
                let mut said = strings(&x["criteria"]).join(" ");
                if said.is_empty() {
                    said = t("pl.prepares").into();
                }
                if self.repos.len() > 1 {
                    said = format!("{said} · {}", strings(&x["repos"]).join(", "));
                }
                said
            } else {
                profile_name(text(x, "profile")).into()
            };
            s.note(&format!("  {}", line(&said)));
            let needs: Vec<String> = strings(&x["depends_on"]).iter().map(|k| self.title(k)).collect();
            if !needs.is_empty() {
                s.note(&format!("  {}", tv("sp.needs", &[("list", &needs.join(", "))])));
            }
            let about = line(text(x, "description"));
            if !about.trim().is_empty() {
                s.note(&format!("  {}", crate::text::cut(&about, room.saturating_sub(3))));
            }
        }
        s
    }
}

impl Layer for Editor {
    fn draw(&mut self, f: &mut Frame, area: Rect, _cx: &Cx) {
        let title = if self.plan { t("in.stage.plan") } else { t("sp.list") };
        let w = area.width.min(104);
        let s = self.sheet(w.saturating_sub(6) as usize);
        let mut inside = frame(f, area, (w, (s.rows.len() as u16 + 4).max(12)), title);
        let last = Rect::new(inside.x + 1, inside.bottom() - 1, inside.width - 1, 1);
        let said = match self.wrong.clone().or_else(|| self.problem()) {
            Some(wrong) => span(crate::text::cut(&wrong, last.width as usize), theme::warn()),
            None if self.plan => span(t("pl.sideBySide"), theme::dim()),
            None => span(t("sp.createHint"), theme::dim()),
        };
        f.render_widget(said, last);
        inside.height = inside.height.saturating_sub(2);
        self.rows.draw(f, inside, &s.rows, true);
    }

    fn key(&mut self, cx: &mut Cx, k: &KeyEvent) -> Flow {
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        match (k.code, self.at()) {
            (KeyCode::Esc, _) if self.is_dirty() => {
                let number = self.number;
                let choices = vec![Choice::new(t("lose.stay")), Choice::new(t("lose.close"))];
                cx.open(Menu::new(t("lose.title"), choices, move |app, i| {
                    if i == 1 {
                        app.close(number);
                    }
                }));
            }
            (KeyCode::Esc, _) => return Flow::Close,
            (KeyCode::Char('s'), _) if ctrl => self.send(cx),
            (KeyCode::Char('u'), _) if !ctrl => {
                if let Some(items) = self.before.pop() {
                    // what comes back is the one chosen
                    let back = items.iter().find(|x| !self.items.iter().any(|y| key(y) == key(x)));
                    if let Some(x) = back {
                        self.rows.choose(key(x));
                    }
                    self.items = items;
                    self.wrong = None;
                }
            }
            (KeyCode::Char('n'), _) => self.add(cx),
            (KeyCode::Enter | KeyCode::Char('e'), Some(at)) => self.edit(cx, key(&self.items[at]).to_string()),
            (KeyCode::Char('d'), Some(at)) if !ctrl => self.needs(cx, at),
            (KeyCode::Char('m'), Some(at)) if self.items.len() > 1 => self.merge(cx, at),
            (KeyCode::Char('x'), Some(at)) if self.plan => {
                if let Some((items, made)) = split(&self.items, key(&self.items[at])) {
                    self.put(items);
                    self.rows.choose(made.clone());
                    self.edit(cx, made);
                }
            }
            (KeyCode::Char('D') | KeyCode::Delete, Some(at)) => {
                let items = remove(&self.items, key(&self.items[at]));
                self.put(items);
            }
            (KeyCode::Char('J'), Some(at)) => self.shift(at, true),
            (KeyCode::Char('K'), Some(at)) => self.shift(at, false),
            _ => {
                self.rows.key(k);
            }
        }
        Flow::Stay
    }
    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => {
                if let Click::Again = self.rows.click(mouse.column, mouse.row) {
                    return self.key(cx, &KeyEvent::from(KeyCode::Enter));
                }
            }
        }
        Flow::Stay
    }
    fn hints(&self) -> Vec<Hint> {
        let send = if self.plan { "key.approve" } else { "key.create" };
        let mut out = vec![
            ("Ctrl+S", send),
            ("Enter", "key.edit"),
            ("n", "key.new"),
            ("D", "key.remove"),
            ("d", "key.depends"),
            ("m", "key.merge"),
        ];
        if self.plan {
            out.push(("x", "key.split"));
        }
        out.extend([("J K", "key.order"), ("u", "key.undo"), ("Esc", "key.cancel")]);
        out
    }
    fn is_dirty(&self) -> bool {
        self.items != self.first
    }
    fn number(&self) -> u64 {
        self.number
    }
}
