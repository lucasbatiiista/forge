//! A document of an intent: its requirements, its Spec or its work plan. It is read here, whole or with what changed,
//! and what is approved is the version that was read.

use crossterm::event::{KeyCode, KeyEvent, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, style::Modifier};
use serde_json::{Value, json};

use super::{
    Intents,
    decide::{Act, sure, with_text},
    editor::{plan_problem, repos_of},
    graph::{key, phase_of, strings},
    model::{Doc, Intent, text, via_name, when},
    page::missing,
    sheet::Sheet,
};
use crate::{
    lang::{any, fill, t, tv},
    text::{clean, line},
    tui::{
        Answer, Cx, Hint,
        form::{Field, Form},
        menu::{Choice, Menu},
        on,
        rows::{Click, Row, Rows, span},
        theme,
    },
};

#[derive(Default)]
pub struct Document {
    /// prd, spec or plan.
    kind: &'static str,
    of: String,
    /// The one that shows: it stays until the user picks another.
    version: u64,
    /// The latest when it was looked at.
    known: u64,
    read: Option<Value>,
    failed: Option<String>,
    asking: Option<u64>,
    stale: bool,
    /// The user saved a version that is not here yet.
    own: bool,
    changes: bool,
    findings: bool,
    rows: Rows,
    /// The project's repos and the criteria, for the plan.
    pub repos: Vec<String>,
    pub criteria: Vec<String>,
    /// The text as lines, for the width it was made for.
    drawn: Option<(usize, bool, Vec<Row>)>,
    acts: Vec<(String, Act)>,
}

/// What the user asked to change in a version.
fn asked_in(i: &Intent, kind: &str, version: u64) -> Option<String> {
    let of = |d: &&Value| d["what"] == kind && d["verdict"] == "changes" && d["version"] == version;
    i.decisions
        .iter()
        .rev()
        .find(of)
        .map(|d| text(d, "comment").to_string())
}

/// What an action calls a document.
fn named(kind: &str) -> &str {
    if kind == "prd" { "requirements" } else { kind }
}

fn settled(i: &Intent, kind: &str, approved: &Value) -> bool {
    !approved.is_null() || i.stages.iter().any(|s| s.id == kind && s.state == "done")
}

impl Document {
    pub fn kind(&self) -> &'static str {
        self.kind
    }
    pub fn open(&mut self, kind: &'static str, i: &Intent) {
        let latest = i.doc(kind).map_or(0, |d| d.version);
        *self = Self {
            kind,
            of: i.key(),
            known: latest,
            repos: std::mem::take(&mut self.repos),
            criteria: std::mem::take(&mut self.criteria),
            ..Self::default()
        };
        self.see(i, latest);
    }
    fn see(&mut self, i: &Intent, version: u64) {
        self.version = version;
        self.changes = version > 1 && asked_in(i, self.kind, version - 1).is_some();
        (self.read, self.failed, self.asking, self.drawn) = (None, None, None, None);
        self.rows.restart();
    }

    /// What answers the user's own request comes up by itself; any other new version only says it is there.
    pub fn changed(&mut self, i: &Intent) {
        if self.of != i.key() || self.kind.is_empty() || self.kind == "plan" {
            return;
        }
        self.stale = true;
        let latest = i.doc(self.kind).map_or(0, |d| d.version);
        if latest != self.known {
            let was = std::mem::replace(&mut self.known, latest);
            if self.version == was && (std::mem::take(&mut self.own) || asked_in(i, self.kind, was).is_some()) {
                self.see(i, latest);
            }
        }
    }

    pub fn care(&mut self, cx: &mut Cx, i: &Intent) {
        let here = i.doc(self.kind).is_some_and(|d| d.missing.is_null());
        let has = (self.read.is_some() || self.failed.is_some()) && !self.stale;
        if !here || has || self.asking.is_some() || self.version == 0 {
            return;
        }
        self.stale = false;
        let number = cx.number();
        self.asking = Some(number);
        let mut input = json!({ "document": named(self.kind), "version": self.version });
        if self.version > 1 {
            input["compare"] = (self.version - 1).into();
        }
        let then = on(move |s: &mut Intents, _: &mut Cx, answer: Answer| {
            let d = &mut s.document;
            if d.asking != Some(number) {
                return;
            }
            d.asking = None;
            match answer {
                Ok(v) if v.is_null() => d.failed = Some(t("rq.noVersion").into()),
                Ok(v) => {
                    if d.read.as_ref() != Some(&v) {
                        d.drawn = None;
                    }
                    (d.read, d.failed) = (Some(v), None);
                }
                Err(e) => (d.read, d.failed) = (None, Some(e.message)),
            }
        });
        cx.ask("intent.document", i.with(&input), then);
    }

    /// The user can decide on it: it is the latest, theirs to read now, and nothing was closed with it.
    fn can_act(&self, i: &Intent) -> bool {
        if !i.is_active() || i.is_closed() {
            return false;
        }
        if self.kind == "plan" {
            return i.waits_for() == "plan" || settled(i, "plan", &i.plan_approved);
        }
        i.doc(self.kind).is_some_and(|d| {
            let mine = i.waits_for() == self.kind || settled(i, self.kind, &d.approved);
            self.version == d.version && !d.in_review() && d.missing.is_null() && mine && self.read.is_some()
        })
    }
    /// What keeps it from being approved.
    fn problem(&self, i: &Intent) -> Option<String> {
        if self.kind == "plan" {
            let units = i.plan["units"].as_array().cloned().unwrap_or_default();
            return plan_problem(&units, &repos_of(&i.plan, &self.repos), &self.criteria);
        }
        let bad = self.read.as_ref()?["problems"].as_array()?;
        (!bad.is_empty()).then(|| t("rq.problemsOutside").to_string())
    }

    pub fn act(&mut self, cx: &mut Cx, i: &Intent, act: &Act) {
        let none = Value::Null;
        let read = self.read.as_ref().unwrap_or(&none);
        let about = if self.kind == "plan" {
            json!({ "what": "plan", "version": i.plan["version"] })
        } else {
            json!({ "what": self.kind, "version": read["version"], "hash": read["hash"] })
        };
        match act {
            Act::Approve if self.can_act(i) && i.waits_for() == self.kind => {
                if let Some(why) = self.problem(i) {
                    return cx.warn(why);
                }
                let n = about["version"].to_string();
                let (name, done) = if self.kind == "plan" {
                    (t("pl.approve").to_string(), t("pl.approvedToast"))
                } else {
                    let name = fill(i.say(self.kind, "approveN"), &[("n", &n)]);
                    (name, i.say(self.kind, "approvedToast"))
                };
                let mut input = i.with(&about);
                input["verdict"] = "approved".into();
                sure(cx, i.name(), name, move |cx| cx.act("intent.decide", input, done));
            }
            Act::Ask if self.can_act(i) => {
                let mut input = i.with(&about);
                input["verdict"] = "changes".into();
                let hint = if self.kind == "plan" {
                    t("pl.askPlaceholder")
                } else {
                    i.say(self.kind, "askPlaceholder")
                };
                with_text(
                    cx,
                    t("rq.askLabel"),
                    hint,
                    "intent.decide",
                    input,
                    "comment",
                    "rq.askedToast",
                );
            }
            Act::Edit if self.kind == "plan" && i.waits_for() == "plan" => {
                cx.later(|app| on(|s: &mut Intents, cx: &mut Cx, ()| s.act(cx, Act::Edit))(app, ()));
            }
            Act::Edit if self.kind != "plan" && self.can_act(i) => self.edit(cx, i),
            Act::Compare if self.version > 1 => {
                self.changes = !self.changes;
                self.drawn = None;
                self.rows.restart();
            }
            Act::Version => self.pick(cx, i),
            Act::Review if self.kind != "plan" => {
                let input = i.with(&json!({ "document": named(self.kind) }));
                cx.act("review.run", input, t("rv.asked"));
            }
            _ => {}
        }
    }

    /// The text in the user's own hands. The engine checks it, and says what is missing.
    fn edit(&self, cx: &mut Cx, i: &Intent) {
        let (Some(read), Some(d)) = (&self.read, i.doc(self.kind)) else {
            return;
        };
        let mut field = Field::long("text", t("rq.edit"), text(read, "text"));
        if !d.approved.is_null() {
            field = field.about(i.say(self.kind, "saveHint"));
        }
        let made = d.versions.iter().find(|v| v.version == self.version);
        let mut input = i.with(&json!({ "document": named(self.kind), "base": self.version }));
        if let Some(n) = made.and_then(|v| v.requirements) {
            input["requirements"] = n.into();
        }
        let (kind, name) = (self.kind, i.key());
        let send = move |f: &Form, _: bool| {
            if !f.is_changed("text") {
                return Ok(Vec::new());
            }
            let mut input = input.clone();
            input["text"] = f.value("text").into();
            Ok(vec![("intent.submit".to_string(), input)])
        };
        let form = Form::new(cx, t("rq.edit"), vec![field], send, move |app, f, _| {
            if !f.is_changed("text") {
                return;
            }
            app.cx.say(t("rq.savedToast"));
            // the user's own version shows as soon as it is known
            let mine = on(move |s: &mut Intents, _: &mut Cx, ()| {
                if s.document.of == name && s.document.kind == kind {
                    s.document.own = true;
                }
            });
            mine(app, ());
        });
        cx.open(form.firm());
    }

    fn pick(&self, cx: &mut Cx, i: &Intent) {
        let Some(d) = i.doc(self.kind) else { return };
        let all: Vec<u64> = d.versions.iter().rev().map(|v| v.version).collect();
        let choices = d.versions.iter().rev().map(|v| {
            Choice::new(tv("rq.version", &[("n", &v.version)]))
                .note(format!("{} · {}", via_name(&v.via), when(&v.at, &cx.now)))
                .now(v.version == self.version)
        });
        let choices = choices.collect();
        let i = i.clone();
        let then = on(move |s: &mut Intents, _: &mut Cx, n: usize| s.document.see(&i, all[n]));
        cx.open(Menu::new(t("rq.versions"), choices, then));
    }

    // ---------- what shows ----------

    fn top(&self, s: &mut Sheet, i: &Intent, d: &Doc, cx: &Cx) {
        let waits = i.waits_for() == self.kind;
        let latest = self.version == d.version;
        if waits && !d.in_review() && d.missing.is_null() {
            s.note(i.say(self.kind, "hint"));
        }
        if latest && !d.approved.is_null() {
            approved(s, &d.approved, cx);
        }
        let made = d.versions.iter().find(|v| v.version == self.version);
        if let Some(v) = made {
            let mut said = format!(
                "{} · {} · {}",
                tv("rq.version", &[("n", &v.version)]),
                via_name(&v.via),
                when(&v.at, &cx.now)
            );
            if let Some(n) = v.requirements {
                said = format!("{said} · {}", tv("sc.from", &[("n", &n)]));
            }
            s.note(&said);
        }
        if !latest {
            let said = tv("rq.older", &[("n", &self.version), ("latest", &d.version)]);
            s.say(&said, theme::warn());
        }
        let told = |s: &mut Sheet, label: &str, said: Option<String>| {
            if let Some(said) = said.filter(|x| !x.trim().is_empty()) {
                s.blank();
                s.note(label);
                s.say(&said, theme::plain());
            }
        };
        let before = self.version.checked_sub(1).filter(|n| *n > 0);
        told(s, t("rq.youAsked"), before.and_then(|n| asked_in(i, self.kind, n)));
        told(s, t("rq.whatChanged"), made.and_then(|v| v.note.clone()));
        told(s, t("rq.askedHere"), asked_in(i, self.kind, self.version));
        // the short documents go to the user straight away
        if d.missing.is_null() && !(self.kind == "spec" && i.is_short()) {
            self.review(s, i, d, cx);
        }
        if !d.missing.is_null() {
            s.blank();
            s.say(t("rq.missing"), theme::warn());
            s.note(&missing(d));
        }
    }

    fn review(&self, s: &mut Sheet, i: &Intent, d: &Doc, cx: &Cx) {
        let r = &d.review;
        let state = text(r, "state");
        let going = d.in_review();
        let waits = i.is_active() && i.waits_for() == self.kind;
        let last = &r["last"];
        if last.is_null() && !waits && !going {
            return;
        }
        let found = last["findings"].as_array().cloned().unwrap_or_default();
        let agent = via_name(text(r, "agent"));
        s.blank();
        let (title, about, style) = if going {
            let (a, b) = if state == "running" {
                (tv("rv.running", &[("agent", &agent)]), t("rv.runningHint"))
            } else {
                (tv("rv.answering", &[("agent", &agent)]), t("rv.answeringHint"))
            };
            (a, b.to_string(), theme::accent())
        } else if state == "stopped" {
            (t("rv.stopped").into(), t("rv.stoppedHint").into(), theme::warn())
        } else if state == "failed" {
            let why = r["failure"].as_str().unwrap_or_default();
            let said = any(&format!("rv.why.{why}")).map(|w| fill(w, &[("agent", &agent)]));
            (t("rv.failed").into(), said.unwrap_or(line(why)), theme::warn())
        } else if last.is_null() {
            (t("rv.none").into(), t("rv.noneHint").into(), theme::plain())
        } else {
            let title = match found.len() {
                0 => t("rv.clean").to_string(),
                n => crate::lang::count("rv.foundOne", "rv.found", n),
            };
            let about = format!(
                "{} · {} · {}",
                via_name(text(last, "agent")),
                tv("rq.version", &[("n", &last["version"])]),
                when(text(last, "at"), &cx.now)
            );
            (title, about, theme::plain())
        };
        s.say(&title, style);
        s.note(&about);
        if going {
            return;
        }
        let settled = r["open"].as_u64().unwrap_or(0) == 0;
        if self.findings {
            for f in &found {
                finding(s, f, settled);
            }
        }
    }

    /// The plan, unit by unit in the order they are built.
    fn plan(&self, s: &mut Sheet, i: &Intent, cx: &Cx) {
        let p = &i.plan;
        if i.waits_for() == "plan" {
            s.note(t("pl.hint"));
        }
        if !i.plan_approved.is_null() {
            approved(s, &i.plan_approved, cx);
        }
        s.note(&format!(
            "{} · {} · {} · {}",
            tv("rq.version", &[("n", &p["version"])]),
            via_name(text(p, "via")),
            when(text(p, "at"), &cx.now),
            tv("pl.fromSpec", &[("n", &p["spec"])])
        ));
        for (label, said) in [
            ("rq.whatChanged", text(p, "note")),
            ("rq.askedHere", text(&i.plan_request, "comment")),
        ] {
            if !said.trim().is_empty() && i.plan_approved.is_null() {
                s.blank();
                s.note(any(label).unwrap_or_default());
                s.say(said, theme::plain());
            }
        }
        if let Some(why) = self.problem(i).filter(|_| i.waits_for() == "plan") {
            s.blank();
            s.say(&why, theme::warn());
        }
        let makes = p["repos"].as_array().into_iter().flatten();
        let makes = makes.filter(|r| !self.repos.iter().any(|x| x == text(r, "name")));
        let makes: Vec<String> = makes
            .map(|r| format!("{} ({})", line(text(r, "name")), line(text(r, "folder"))))
            .collect();
        if !makes.is_empty() {
            s.head(t("pl.repos"));
            s.note(t("pl.reposHint"));
            for r in makes {
                s.say(&format!("· {r}"), theme::plain());
            }
        }
        let units = p["units"].as_array().cloned().unwrap_or_default();
        let title = |k: &str| {
            units
                .iter()
                .find(|u| key(u) == k)
                .map_or(k.into(), |u| line(text(u, "title")))
        };
        for (n, u) in units.iter().enumerate() {
            s.blank();
            let phase = phase_of(&units, key(u)).unwrap_or(1);
            s.spans(
                vec![
                    span(format!("{}. ", n + 1), theme::accent()),
                    span(line(text(u, "title")), theme::bold()),
                    span(format!("  {}", tv("sp.phase", &[("n", &phase)])), theme::dim()),
                ],
                "   ",
            );
            s.say(text(u, "description"), theme::plain());
            let covers = strings(&u["criteria"]);
            let mut more = vec![if covers.is_empty() {
                t("pl.prepares").to_string()
            } else {
                format!("{} {}", t("pl.covers"), covers.join(" "))
            }];
            let repos = strings(&u["repos"]);
            if !repos.is_empty() {
                more.push(line(&repos.join(", ")));
            }
            let after: Vec<String> = strings(&u["depends_on"]).iter().map(|k| title(k)).collect();
            if !after.is_empty() {
                more.push(tv("sp.after", &[("list", &after.join(", "))]));
            }
            s.note(&more.join(" · "));
        }
    }

    /// Its text, or what changed in it. Made once for each width.
    fn body(&mut self, room: usize) -> Vec<Row> {
        let Some(read) = &self.read else {
            return vec![Row::note(self.failed.clone().unwrap_or(t("loading").into()))];
        };
        if let Some((w, changes, rows)) = &self.drawn
            && (*w, *changes) == (room, self.changes)
        {
            return rows.clone();
        }
        let mut s = Sheet::new(room);
        match read["changes"].as_array().filter(|_| self.changes) {
            Some(lines) => changes(&mut s, lines),
            None => {
                // the page already has the intent's title
                let all = text(read, "text").trim_start();
                let rest = all.strip_prefix("# ").and_then(|r| r.split_once('\n'));
                s.markdown(rest.map_or(all, |(_, rest)| rest));
            }
        }
        self.drawn = Some((room, self.changes, s.rows.clone()));
        s.rows
    }

    pub fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx, i: &Intent) {
        let size = Rect {
            width: area.width.min(110),
            ..area
        };
        let mut s = Sheet::new(size.width as usize - 3);
        if self.kind == "plan" {
            self.plan(&mut s, i, cx);
        } else if let Some(d) = i.doc(self.kind) {
            self.top(&mut s, i, d, cx);
            for p in self
                .read
                .iter()
                .flat_map(|r| r["problems"].as_array().into_iter().flatten())
            {
                let said = any(&format!("rq.problem.{}", text(p, "what"))).unwrap_or_default();
                s.say(&format!("· {}", fill(said, &[("at", &text(p, "at"))])), theme::warn());
            }
            if d.missing.is_null() {
                s.blank();
                s.rows.push(Row::note("─".repeat(s.room)));
                let body = self.body(s.room);
                s.rows.extend(body);
            }
        }
        if self.can_act(i) {
            s.blank();
            s.rows.push(Row::note("─".repeat(s.room)));
            if i.waits_for() == self.kind {
                let name = if self.kind == "plan" {
                    t("pl.approve")
                } else {
                    i.say(self.kind, "approve")
                };
                s.act("approve", name, "", Act::Approve);
            }
            s.act("ask", t("rq.ask"), "", Act::Ask);
            if self.kind != "plan" {
                s.act("edit", t("rq.edit"), "", Act::Edit);
            }
            if self.kind == "plan" && i.waits_for() == "plan" {
                s.act("edit", t("in.adjust"), "", Act::Edit);
            }
        }
        s.draw(f, size, &mut self.rows, true);
        self.acts = s.acts;
    }

    pub fn chosen(&self) -> Option<Act> {
        let on = self.rows.on.as_ref().filter(|_| self.rows.sees_choice())?;
        self.acts.iter().find(|(k, _)| k == on).map(|(_, a)| a.clone())
    }
    pub fn key(&mut self, key: &KeyEvent) -> Option<Act> {
        Some(match key.code {
            KeyCode::Enter => self.chosen().unwrap_or(Act::Nothing),
            KeyCode::Char('a') => Act::Approve,
            KeyCode::Char('c') => Act::Ask,
            KeyCode::Char('e') => Act::Edit,
            KeyCode::Char('d') if key.modifiers.is_empty() => Act::Compare,
            KeyCode::Char('v') => Act::Version,
            KeyCode::Char('R') => Act::Review,
            KeyCode::Char('f') if key.modifiers.is_empty() => {
                self.findings = !self.findings;
                Act::Nothing
            }
            _ => return self.rows.key(key).then_some(Act::Nothing),
        })
    }
    /// True: as Enter.
    pub fn mouse(&mut self, mouse: &MouseEvent) -> bool {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => return !matches!(self.rows.click(mouse.column, mouse.row), Click::Nothing),
        }
        false
    }
    pub fn hints(&self, i: Option<&Intent>) -> Vec<Hint> {
        let mut out = vec![("↑↓", "key.scroll"), ("Esc", "key.back")];
        let Some(i) = i else { return out };
        if self.can_act(i) {
            if i.waits_for() == self.kind {
                out.push(("a", "key.approve"));
            }
            out.push(("c", "key.ask"));
            if self.kind != "plan" || i.waits_for() == "plan" {
                out.push(("e", "key.edit"));
            }
        }
        let Some(d) = i.doc(self.kind).filter(|_| self.kind != "plan") else {
            return out;
        };
        if self.version > 1 {
            out.push(("d", "key.changes"));
        }
        if d.versions.len() > 1 {
            out.push(("v", "key.version"));
        }
        if d.review["last"]["findings"].as_array().is_some_and(|f| !f.is_empty()) {
            out.push(("f", "key.findings"));
        }
        if self.can_act(i) && !(self.kind == "spec" && i.is_short()) {
            out.push(("R", "key.review"));
        }
        out
    }
}

fn approved(s: &mut Sheet, d: &Value, cx: &Cx) {
    let via = via_name(text(d, "via"));
    let who = Some(line(text(d, "who")))
        .filter(|w| !w.is_empty())
        .unwrap_or(via.clone());
    let at = when(text(d, "at"), &cx.now);
    let said = tv("rq.approved", &[("who", &who), ("when", &at), ("via", &via)]);
    s.say(&format!("✓ {said}"), theme::good());
}

fn finding(s: &mut Sheet, f: &Value, settled: bool) {
    s.blank();
    let mut about = Vec::new();
    if f["serious"] == true {
        about.push(span(format!("{} ", t("rv.serious")), theme::warn()));
    }
    if let Some(n) = f["section"].as_u64().filter(|n| *n > 0) {
        about.push(span(tv("rv.section", &[("n", &n)]), theme::dim()));
    }
    if !about.is_empty() {
        s.spans(about, "");
    }
    s.say(text(f, "problem"), theme::plain());
    s.note(text(f, "evidence"));
    let o = &f["outcome"];
    let (label, said) = match o["state"].as_str() {
        Some("fixed") => (tv("rv.fixedIn", &[("n", &o["version"])]), text(o, "note")),
        Some(_) => (t("rv.keptAs").into(), text(o, "note")),
        None if settled => (t("rv.unanswered").into(), text(f, "suggestion")),
        None => (t("rv.suggestion").into(), text(f, "suggestion")),
    };
    s.say(&format!("→ {label} {said}"), theme::accent());
}

/// Lines with no change around a change; a longer stretch is told by its size.
const AROUND: usize = 2;

/// A part of a line: the space at its ends counts.
fn piece(s: &str) -> String {
    clean(s).replace(['\n', '\t'], " ")
}

fn changes(s: &mut Sheet, lines: &[Value]) {
    let same = |l: &Value| l["kind"] == "same";
    if lines.iter().all(same) {
        s.note(t("rq.nothingChanged"));
        return;
    }
    let near = |n: usize| {
        let around = &lines[n.saturating_sub(AROUND)..(n + AROUND + 1).min(lines.len())];
        around.iter().any(|l| !same(l))
    };
    let mut n = 0;
    while n < lines.len() {
        let far = (n..lines.len()).take_while(|k| !near(*k)).count();
        if far > 0 {
            s.note(&format!("⋯ {}", crate::lang::count("rq.foldedOne", "rq.folded", far)));
            n += far;
            continue;
        }
        let l = &lines[n];
        let (mark, style) = match text(l, "kind") {
            "gone" => ("- ", theme::bad()),
            "new" => ("+ ", theme::good()),
            _ => ("  ", theme::dim()),
        };
        let mut out = vec![span(mark, style)];
        match l["parts"].as_array().filter(|p| !p.is_empty()) {
            Some(parts) => out.extend(parts.iter().map(|p| {
                let more = if p["changed"] == true {
                    Modifier::BOLD | Modifier::UNDERLINED
                } else {
                    Modifier::empty()
                };
                span(piece(text(p, "text")), style.add_modifier(more))
            })),
            None => out.push(span(line(text(l, "text")), style)),
        }
        s.spans(out, "  ");
        n += 1;
    }
}
