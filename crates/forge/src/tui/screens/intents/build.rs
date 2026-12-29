//! The construction, live: the work units in their order with the closing last, and what happens inside the chosen one.
//! Where each stands comes from the engine; who is doing what, and the steps, from its log.

use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

use crossterm::event::{KeyCode, KeyEvent, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, style::Style, text::Span};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    super::Two,
    Intents,
    closing::{self, closed, closing},
    decide::{Act, sure, with_text},
    flow::{CLOSING, Event, Summary, Trail, steady, summary, trails},
    graph::{key, strings},
    model::{Intent, duration, stage_key, text, via_name, when},
    sheet::Sheet,
};
use crate::{
    lang::{any, count, fill, t, tv},
    text::{clean, cut, line},
    tui::{
        Answer, Cx, Hint,
        form::{Field, Form},
        menu::{Choice, Menu, Reader},
        on,
        rows::{Click, Row, Rows, span},
        theme,
    },
};

/// What can be done in the construction.
#[derive(Debug, Clone)]
pub enum Do {
    Start,
    /// Goes on with what there is: after a stop, or to try again.
    Again,
    /// The same, with what the user says to who builds.
    Tell,
    /// Goes on as it is.
    Accept,
    /// The commands of a repo, kept until it starts.
    Commands(String),
    /// Those that wait for the user's word, as they are here.
    Allow,
    Mode,
    /// The user saw what goes in the first commit.
    Seen,
    Place(usize),
    Host(usize),
    Approve(String),
    Changes(String),
    /// The change of a work unit; none: of everything.
    Diff(Option<String>),
    Evaluate,
    How(String),
    Push,
    Merge,
    Refresh,
}

/// How long until it looks again, while something is at work.
const TICK: Duration = Duration::from_secs(1);
/// Of the looks at the log, those that look at the whole too.
const WHOLE: u32 = 3;
/// Lines of the log that show; the whole of it is `forge construction log`.
const LINES: usize = 400;
/// Tries that agents make by themselves before the user decides.
const ATTEMPTS: u32 = 3;
const STEPS: [&str; 6] = ["prepare", "tests", "code", "checks", "review", "merge"];
const CLOSE_STEPS: [&str; 4] = ["review", "checks", "evaluate", "merge"];

#[derive(Default)]
pub struct Build {
    of: String,
    pub view: Option<Value>,
    failed: Option<String>,
    events: Vec<Event>,
    trails: Vec<Trail>,
    took: Summary,
    /// The log came at least once.
    has_log: bool,
    asking: bool,
    asking_log: bool,
    stale: bool,
    stale_log: bool,
    tick: Option<Instant>,
    looks: u32,
    /// What the user has set and was not sent yet.
    mode: Option<String>,
    commands: BTreeMap<String, Value>,
    repos: Option<Vec<Value>>,
    seen: bool,
    looked: Option<Value>,
    wrong: Option<String>,
    pub modes: BTreeMap<String, String>,
    pub push: bool,
    list: Rows,
    one: Rows,
    two: Two,
    /// The user chose one: else it follows the one at work.
    picked: bool,
    acts: Vec<(String, Act)>,
}

/// A work unit, or the closing, as the list shows it.
struct Part<'a> {
    key: &'a str,
    title: String,
    layer: String,
    state: &'a str,
    trail: Option<&'a Trail>,
    steps: Vec<&'static str>,
    about: String,
    unit: Option<&'a Value>,
    /// What the engine keeps of it.
    record: &'a Value,
    fix: bool,
}

fn is_live(state: &str) -> bool {
    matches!(state, "running" | "waiting" | "changes" | "blocked")
}
fn style_of(state: &str) -> (&'static str, Style) {
    match state {
        "done" => ("✓ ", theme::good()),
        "running" => ("◐ ", theme::accent()),
        "waiting" | "changes" => ("● ", theme::warn()),
        "blocked" => ("! ", theme::bad()),
        "skipped" => ("– ", theme::dim()),
        _ => ("○ ", theme::dim()),
    }
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn word(prefix: &str, name: &str) -> String {
    any(&format!("{prefix}.{name}")).map_or_else(|| line(name), str::to_string)
}
/// The name of a stage in the texts that send the user to one.
pub fn spec_name(i: &Intent) -> &'static str {
    let key = stage_key(i.profile.as_deref(), "spec");
    any(&format!("in.stage.{key}")).unwrap_or_default()
}

/// The commands of a repo as the action takes them.
fn commands_of(v: &Value) -> Value {
    json!({ "prepare": text(v, "prepare"), "test": text(v, "test"), "checks": strings(&v["checks"]) })
}

impl Build {
    pub fn open(&mut self) {
        (self.stale, self.stale_log) = (true, true);
        self.picked = false;
        self.two.inside = false;
        self.one.restart();
    }
    pub fn changed(&mut self) {
        (self.stale, self.stale_log) = (true, true);
    }
    /// Something is at work in this intent's construction, as far as it was seen.
    pub fn is_running(&self, key: &str) -> bool {
        self.of == key && self.view.as_ref().is_some_and(|v| v["running"] == true)
    }
    pub fn wakes(&self) -> Option<Instant> {
        self.tick
    }

    pub fn care(&mut self, cx: &mut Cx, i: &Intent) {
        if self.of != i.key() {
            let two = std::mem::take(&mut self.two);
            *self = Self {
                of: i.key(),
                two,
                stale: true,
                stale_log: true,
                ..Self::default()
            };
        }
        // only while something is at work does it look again by itself
        if !self.is_running(&i.key()) {
            self.tick = None;
        } else if self.tick.is_none_or(|at| at <= Instant::now()) {
            self.stale_log |= self.tick.is_some();
            self.looks += 1;
            self.stale |= self.looks.is_multiple_of(WHOLE);
            self.tick = Some(Instant::now() + TICK);
        }
        if self.stale && !self.asking {
            (self.stale, self.asking) = (false, true);
            let of = self.of.clone();
            let then = on(move |s: &mut Intents, _: &mut Cx, answer: Answer| {
                if s.build.of != of {
                    return;
                }
                let b = &mut s.build;
                b.asking = false;
                match answer {
                    Ok(v) => {
                        let ran = b.view.as_ref().is_some_and(|v| v["running"] == true);
                        if ran && v["running"] != true {
                            // it stopped: where the intent stands is something else now
                            (s.stale, s.list_stale) = (true, true);
                            b.stale_log = true;
                        }
                        (b.view, b.failed) = (Some(v), None);
                    }
                    Err(e) => b.failed = Some(e.message),
                }
            });
            cx.ask("construction.get", i.with(&json!({})), then);
        }
        if self.stale_log && !self.asking_log {
            (self.stale_log, self.asking_log) = (false, true);
            let of = self.of.clone();
            let after = self.events.last().map_or(0, |e| e.n + 1);
            let then = on(move |s: &mut Intents, _: &mut Cx, answer: Answer| {
                let b = &mut s.build;
                if b.of != of {
                    return;
                }
                (b.asking_log, b.has_log) = (false, true);
                let more = answer.unwrap_or_default();
                let more: Vec<Event> = list(&more).iter().filter_map(|v| Event::deserialize(v).ok()).collect();
                if more.is_empty() {
                    return;
                }
                // a step or a check moves what the engine keeps of it too
                b.stale |= more.iter().any(|e| !matches!(e.kind.as_str(), "text" | "tool"));
                b.events.extend(more);
                steady(&mut b.events);
                b.trails = trails(&b.events);
                b.took = summary(&b.events);
            });
            cx.ask("construction.log", i.with(&json!({ "after": after })), then);
        }
    }

    // ---------- what the user does ----------

    /// The repos as the user wants them, or as the engine says.
    fn start_view(&self) -> Option<&Value> {
        self.looked.as_ref().or(self.view.as_ref())
    }
    fn commands_for(&self) -> Vec<String> {
        self.start_view()
            .map(|v| strings(&v["commandsFor"]))
            .unwrap_or_default()
    }
    fn commands_now(&self, name: &str) -> Value {
        let own = self
            .start_view()
            .and_then(|v| list(&v["repos"]).iter().find(|r| r["name"] == name));
        let own = own.map(|r| commands_of(&r["commands"]));
        self.commands
            .get(name)
            .cloned()
            .or(own)
            .unwrap_or_else(|| commands_of(&Value::Null))
    }
    fn commands_all(&self) -> Value {
        let all = self
            .commands_for()
            .into_iter()
            .map(|n| (n.clone(), self.commands_now(&n)));
        Value::Object(all.collect::<Map<_, _>>())
    }
    /// The repos that the plan creates, as `start` takes them.
    fn places(&self) -> Vec<Value> {
        if let Some(r) = &self.repos {
            return r.clone();
        }
        let all = self.view.as_ref().map(|v| list(&v["repos"])).unwrap_or_default();
        let made = all.iter().filter(|r| r["folder"].is_string());
        made.map(|r| {
            let mut one = json!({ "name": r["name"], "folder": r["folder"] });
            if r["host"].is_string() {
                one["host"] = r["host"].clone();
            }
            one
        })
        .collect()
    }

    /// How it would be with the repos in these places.
    fn place(&mut self, cx: &mut Cx, i: &Intent, repos: Vec<Value>) {
        self.repos = Some(repos.clone());
        self.seen = false;
        let then = on(move |s: &mut Intents, _: &mut Cx, answer: Answer| match answer {
            Ok(v) => (s.build.looked, s.build.wrong) = (Some(v), None),
            Err(e) => s.build.wrong = Some(e.message),
        });
        cx.ask("construction.look", i.with(&json!({ "repos": repos })), then);
    }

    fn start(&mut self, cx: &mut Cx, i: &Intent, more: Value) {
        let then = on(move |s: &mut Intents, cx: &mut Cx, answer: Answer| {
            match answer {
                Ok(_) => {
                    s.build.commands.clear();
                    (s.build.looked, s.build.repos) = (None, None);
                }
                Err(e) => cx.fail(&e),
            }
            s.build.changed();
        });
        cx.ask("construction.start", i.with(&more), then);
    }

    pub fn act(&mut self, cx: &mut Cx, i: &Intent, criteria: &[Value], what: Do) {
        let none = || json!({});
        let Some(view) = self.view.clone() else { return };
        let head = |k: &str| {
            let u = list(&view["units"]).iter().find(|u| key(&u["unit"]) == k);
            u.map(|u| u["record"]["head"].clone()).unwrap_or_default()
        };
        match what {
            Do::Start => {
                if self.start_view().is_some_and(|v| self.has_files(v)) && !self.seen {
                    return cx.warn(t("bd.seeFirst"));
                }
                if let Some(p) = self.start_view().map(|v| &v["problem"]).filter(|p| !p.is_null()) {
                    return cx.warn(problem(p));
                }
                let mut more = json!({ "mode": self.mode.as_deref().unwrap_or("auto") });
                if !self.commands_for().is_empty() {
                    more["commands"] = self.commands_all();
                }
                let repos = self.places();
                if !repos.is_empty() {
                    more["repos"] = repos.into();
                }
                if self.seen {
                    more["files"] = true.into();
                }
                self.start(cx, i, more);
            }
            Do::Again => self.start(cx, i, none()),
            Do::Allow => {
                let more = json!({ "commands": self.commands_all() });
                self.start(cx, i, more);
            }
            Do::Accept => {
                let i = i.clone();
                sure(cx, i.name(), t("cl.accept"), move |cx| {
                    let more = i.with(&json!({ "accept": true }));
                    cx.act("construction.start", more, t("bd.running"));
                });
            }
            Do::Tell => with_text(
                cx,
                t("bd.tell"),
                t("bd.tellPh"),
                "construction.start",
                i.with(&none()),
                "text",
                "bd.running",
            ),
            Do::Commands(name) => self.edit_commands(cx, i, name),
            Do::Mode if i.construction.is_none() => {
                let review = self.mode.as_deref() == Some("review");
                self.mode = Some(if review { "auto" } else { "review" }.into());
            }
            Do::Mode => {
                let now = i.construction.as_ref().map(|c| c.mode.clone()).unwrap_or_default();
                let choices = ["auto", "review"].map(|m| {
                    let of = |more: &str| any(&format!("bd.mode.{m}{more}")).unwrap_or_default();
                    Choice::new(of("")).note(of("Hint")).now(now == m)
                });
                let i = i.clone();
                cx.open(Menu::new(t("bd.mode"), choices.into(), move |app, n| {
                    let mode = if n == 0 { "auto" } else { "review" };
                    let input = i.with(&json!({ "mode": mode }));
                    app.cx.act("construction.mode", input, t("done"));
                }));
            }
            Do::Seen => self.seen = !self.seen,
            Do::Place(at) => {
                let mut repos = self.places();
                let Some(r) = repos.get(at) else { return };
                let title = tv("pl.repoFolder", &[("name", &line(text(r, "name")))]);
                let field = Field::line("folder", t("bd.folder"), text(r, "folder")).about(t("bd.whereHint"));
                let i = i.clone();
                let send = |f: &Form, _: bool| {
                    if f.value("folder").trim().is_empty() {
                        return Err(t("bd.repo.nowhere").to_string());
                    }
                    Ok(vec![])
                };
                let form = Form::new(cx, title, vec![field], send, move |app, f, _| {
                    repos[at]["folder"] = f.value("folder").trim().into();
                    on(move |s: &mut Intents, cx: &mut Cx, ()| s.build.place(cx, &i, repos))(app, ());
                });
                cx.open(form);
            }
            Do::Host(at) => {
                let mut repos = self.places();
                let Some(r) = repos.get(at) else { return };
                let now = r["host"].as_str().unwrap_or("here").to_string();
                let all = ["here", "github", "gitlab"];
                let choices = all.map(|h| Choice::new(word("pl.host", h)).now(now == h));
                let i = i.clone();
                let then = on(move |s: &mut Intents, cx: &mut Cx, n: usize| {
                    if let Some(r) = repos[at].as_object_mut() {
                        r.remove("host");
                        if n > 0 {
                            r.insert("host".into(), all[n].into());
                        }
                    }
                    s.build.place(cx, &i, repos);
                });
                cx.open(Menu::new(t("pl.host"), choices.into(), then));
            }
            Do::Approve(k) => {
                let input = i.with(&json!({ "unit": k, "head": head(&k), "verdict": "approved" }));
                sure(cx, i.name(), t("bd.approve"), move |cx| {
                    cx.act("construction.decide", input, t("fl.decision.approved"));
                });
            }
            Do::Changes(k) => {
                let input = i.with(&json!({ "unit": k, "head": head(&k), "verdict": "changes" }));
                let done = "fl.decision.changes";
                with_text(
                    cx,
                    t("bd.changes"),
                    t("bd.changesPh"),
                    "construction.decide",
                    input,
                    "comment",
                    done,
                );
            }
            Do::Diff(unit) => {
                let title = unit.as_deref().map_or(t("bd.allDiff"), |_| t("bd.diff"));
                let input = i.with(&unit.map_or(none(), |u| json!({ "unit": u })));
                cx.ask("construction.diff", input, move |app, answer| match answer {
                    Ok(v) => app.cx.open(Reader::new(title, diff(&v))),
                    Err(e) => app.cx.fail(&e),
                });
            }
            Do::Evaluate | Do::How(_) | Do::Push | Do::Merge | Do::Refresh => {
                closing::act(self, cx, i, &view, criteria, what);
            }
        }
    }

    fn edit_commands(&mut self, cx: &mut Cx, i: &Intent, name: String) {
        let now = self.commands_now(&name);
        let fields = vec![
            Field::line("prepare", t("bd.commands.prepare"), text(&now, "prepare")).about(t("bd.commands.prepareHint")),
            Field::line("test", t("bd.commands.test"), text(&now, "test")).about(t("bd.commands.testHint")),
            Field::long("checks", t("bd.commands.checks"), &strings(&now["checks"]).join("\n"))
                .about(t("bd.commands.checksHint")),
        ];
        let title = format!("{} · {}", t("bd.commands"), line(&name));
        // those that wait for the user go with what starts it; a repo already confirmed has nothing else to wait for
        let sends = !self.commands_for().contains(&name);
        let i = i.clone();
        let form = Form::new(
            cx,
            title,
            fields,
            |_, _| Ok(vec![]),
            move |app, f, _| {
                let checks = f.value("checks");
                let checks: Vec<&str> = checks.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
                let value =
                    json!({ "prepare": f.value("prepare").trim(), "test": f.value("test").trim(), "checks": checks });
                let then = on(move |s: &mut Intents, cx: &mut Cx, ()| {
                    if sends {
                        let all = Map::from_iter([(name, value)]);
                        s.build.start(cx, &i, json!({ "commands": all }));
                    } else {
                        s.build.commands.insert(name, value);
                    }
                });
                then(app, ());
            },
        );
        cx.open(form);
    }

    // ---------- what shows ----------

    fn trail(&self, k: &str) -> Option<&Trail> {
        self.trails.iter().find(|t| t.key == k)
    }

    fn parts<'a>(&'a self, i: &'a Intent, v: &'a Value, cx: &Cx) -> Vec<Part<'a>> {
        let units = list(&v["units"]);
        let running = v["running"] == true;
        let planned = units.iter().filter(|u| u["fix"] != true).count();
        let review = v["review"] == true;
        let mut n = 0;
        let mut out = Vec::new();
        let step_of = |t: Option<&Trail>, r: &Value| {
            let step = t.and_then(|t| t.step.clone());
            step.or_else(|| r["step"].as_str().map(str::to_string))
        };
        for u in units {
            let (unit, r) = (&u["unit"], &u["record"]);
            let trail = self.trail(key(unit));
            // the file says running, and nothing runs: Forge ended in the middle
            let state = match r["state"].as_str() {
                Some("running") if !running => "pending",
                Some(s) => s,
                None => "pending",
            };
            let live = is_live(state);
            let begun = trail.is_some() || !r.is_null();
            let mut about = vec![if begun {
                word("bd.state", state)
            } else {
                t("bd.notStarted").into()
            }];
            if live {
                about.extend(step_of(trail, r).map(|s| word("bd.step", &s)));
                let attempt = r["attempt"].as_u64().unwrap_or(1);
                if attempt > 1 {
                    about.push(tv("bd.attempt", &[("n", &attempt), ("of", &ATTEMPTS)]));
                }
            }
            let after = strings(&unit["depends_on"]);
            if !begun && !after.is_empty() {
                let title = |k: &String| {
                    let of = units.iter().find(|x| key(&x["unit"]) == k);
                    of.map_or(k.clone(), |x| line(text(&x["unit"], "title")))
                };
                let list: Vec<String> = after.iter().map(title).collect();
                about.push(tv("bd.after", &[("list", &list.join(", "))]));
            }
            let repos = strings(&unit["repos"]);
            if list(&v["repos"]).len() > 1 && !repos.is_empty() {
                about.push(line(&repos.join(", ")));
            }
            let size = &r["size"];
            if state == "done" && size.is_object() {
                let key = if size["files"] == 1 { "bd.sizeOne" } else { "bd.size" };
                let values = [
                    ("files", &size["files"]),
                    ("added", &size["added"]),
                    ("removed", &size["removed"]),
                ];
                let values = values.map(|(k, v)| (k, v as &dyn std::fmt::Display));
                about.push(fill(any(key).unwrap_or_default(), &values));
            }
            about.extend(r["ended"].as_str().map(|at| when(at, &cx.now)));
            let fix = u["fix"] == true;
            n += usize::from(!fix);
            let tested = i.profile.as_deref() != Some("refactor")
                && !strings(&unit["criteria"]).is_empty()
                && r["untested"] != true
                && r["founding"].is_null();
            let has = |s: &&str| {
                trail.is_some_and(|t| t.at(s).is_some()) || ((*s != "tests" || tested) && (*s != "review" || review))
            };
            out.push(Part {
                key: key(unit),
                title: line(text(unit, "title")),
                layer: if fix {
                    t("cl.fix").into()
                } else if planned > 1 {
                    tv("bd.unitOf", &[("n", &n), ("total", &planned)])
                } else {
                    t("bd.unit").into()
                },
                state,
                trail,
                steps: STEPS.into_iter().filter(has).collect(),
                about: about.join(" · "),
                unit: Some(unit),
                record: r,
                fix,
            });
        }
        let (trail, r) = (self.trail(CLOSING), &v["closing"]["record"]);
        let state = if i.stage.id == "closing" {
            i.stage.state.as_str()
        } else {
            "pending"
        };
        let mut about = vec![if trail.is_some() || !r.is_null() {
            word("bd.state", state)
        } else {
            t("bd.notStarted").into()
        }];
        if is_live(state) {
            about.extend(step_of(trail, r).map(|s| word("bd.step", &s)));
        } else if trail.is_none() {
            about.push(t("cl.after").into());
        }
        out.push(Part {
            key: CLOSING,
            title: t("in.stage.closing").into(),
            layer: t("bd.lastPart").into(),
            state,
            trail,
            steps: CLOSE_STEPS.into_iter().filter(|s| *s != "review" || review).collect(),
            about: about.join(" · "),
            unit: None,
            record: r,
            fix: false,
        });
        out
    }

    /// Where the work is: what shows until the user picks another one.
    fn active<'a>(parts: &'a [Part]) -> Option<&'a str> {
        let live = parts.iter().find(|p| is_live(p.state));
        let halfway = || parts.iter().find(|p| p.trail.is_some() && p.state == "pending");
        let next = || parts.iter().find(|p| p.state != "done").or(parts.last());
        live.or_else(halfway).or_else(next).map(|p| p.key)
    }

    pub fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx, i: &Intent) {
        let Some(v) = self.view.clone().filter(|_| self.of == i.key()) else {
            let said = self.failed.clone().unwrap_or(t("loading").into());
            f.render_widget(span(format!(" {said}"), theme::dim()), area);
            return;
        };
        if i.construction.is_none() {
            let size = Rect {
                width: area.width.min(110),
                ..area
            };
            let mut s = Sheet::new(size.width as usize - 3);
            self.before(&mut s, i);
            s.draw(f, size, &mut self.one, true);
            self.acts = s.acts;
            self.two.inside = true;
            return;
        }
        // the rest is only read while the rows, which keep where they are, change
        let mut list = std::mem::take(&mut self.list);
        let mut one = std::mem::take(&mut self.one);
        let mut two = std::mem::take(&mut self.two);
        let me = &*self;
        let parts = me.parts(i, &v, cx);
        let active = Self::active(&parts).map(str::to_string);
        let mut top = Sheet::new(area.width as usize - 3);
        me.status(&mut top, i, &v, &parts);
        if !me.picked
            && let Some(k) = active.filter(|k| list.on.as_ref() != Some(k))
        {
            list.choose(k);
            one.restart();
        }
        let h = top.rows.len() as u16;
        Rows::default().draw(f, Rect { height: h, ..area }, &top.rows, false);
        let below = Rect::new(area.x, area.y + h + 1, area.width, area.height.saturating_sub(h + 1));
        let (left, right) = two.split(below, 38);
        two.rule(f, right);
        if let Some(left) = left {
            let rows: Vec<Row> = parts
                .iter()
                .flat_map(|p| part_rows(p, left.width as usize - 3))
                .collect();
            list.draw(f, left, &rows, !two.inside);
        }
        let mut acts = Vec::new();
        if let Some(right) = right
            && let Some(p) = parts.iter().find(|p| list.on.as_deref() == Some(p.key))
        {
            let mut s = Sheet::new(right.width as usize - 3);
            me.part(&mut s, i, &v, p, cx);
            s.draw(f, right, &mut one, two.inside);
            acts = s.acts;
        }
        drop(parts);
        (self.list, self.one, self.two, self.acts) = (list, one, two, acts);
    }

    fn status(&self, s: &mut Sheet, i: &Intent, v: &Value, parts: &[Part]) {
        let c = i.construction.clone().unwrap_or_default();
        let waits = i.stage.state == "waiting"
            || !v["closing"]["record"]["block"].is_null()
            || parts
                .iter()
                .any(|p| p.unit.is_some() && matches!(p.state, "waiting" | "blocked"));
        let (title, style) = if i.is_closed() {
            (t("bd.over"), theme::good())
        } else if v["stopping"] == true {
            (t("bd.stopping"), theme::warn())
        } else if v["running"] == true {
            let closing = i.stage.id == "closing";
            (if closing { t("cl.running") } else { t("bd.running") }, theme::accent())
        } else if waits || i.stage.state == "blocked" {
            (t("bd.needsYou"), theme::warn())
        } else {
            (t("bd.paused"), theme::plain())
        };
        let mut said = vec![span(title, style.add_modifier(ratatui::style::Modifier::BOLD))];
        if c.total > 1 {
            let n = tv("bd.progress", &[("n", &c.done), ("total", &c.total)]);
            said.push(span(format!(" · {n}"), theme::dim()));
        }
        if !i.is_closed() && !i.is_short() {
            said.push(span(format!(" · {}", word("bd.mode", &c.mode)), theme::dim()));
        }
        s.spans(said, "");
        if !self.events.is_empty() {
            let took = &self.took;
            let mut all = vec![tv("fl.worked", &[("time", &duration(took.working))])];
            if took.waiting >= 60.0 {
                all.push(tv("fl.waited", &[("time", &duration(took.waiting))]));
            }
            if took.turns > 0 {
                all.push(count("fl.turn", "fl.turns", took.turns as usize));
            }
            if took.backs > 0 {
                all.push(count("fl.back", "fl.backs", took.backs));
            }
            if took.tokens > 0 {
                all.push(tv("fl.tokens", &[("n", &compact(took.tokens))]));
            }
            s.note(&all.join(" · "));
        }
        if !i.is_closed() && i.waits_for() != "merge" {
            s.note(&line(text(v, "branch")));
        }
        if i.stage.state == "blocked"
            && !waits
            && let Some(why) = &i.stage.reason
        {
            s.say(why, theme::bad());
        }
        if !v["problem"].is_null() && !i.is_closed() {
            s.say(&problem(&v["problem"]), theme::warn());
        }
    }

    fn has_files(&self, v: &Value) -> bool {
        list(&v["repos"]).iter().any(|r| r["state"] == "files")
    }

    /// Before it starts: what will happen, where, and with which commands.
    fn before(&self, s: &mut Sheet, i: &Intent) {
        let Some(v) = self.start_view() else { return };
        let review = v["review"] == true;
        let short = i.is_short();
        let profile = i.profile.as_deref().unwrap_or_default();
        let title = if short {
            word("bd.start", profile)
        } else {
            t("bd.start").into()
        };
        s.say(&title, theme::title());
        if short {
            let goes = if review { t("bd.goesReview") } else { t("bd.goesOn") };
            s.note(&format!("{} {goes}", word("bd.startHint", profile)));
        } else {
            s.note(if review {
                t("bd.startHint")
            } else {
                t("bd.startHintNoReview")
            });
        }
        if let Some(why) = &self.wrong {
            s.say(why, theme::bad());
        } else if !v["problem"].is_null() {
            s.blank();
            s.say(&problem(&v["problem"]), theme::warn());
        }
        let places = self.places();
        let repos = list(&v["repos"]);
        if !repos.is_empty() {
            s.head(t("pl.repos"));
        }
        for r in repos {
            let name = text(r, "name");
            let at = places.iter().position(|p| p["name"] == name);
            let left = vec![
                span(format!("{} ", line(name)), theme::bold()),
                span(line(text(r, "path")), theme::dim()),
            ];
            match at {
                Some(at) => {
                    s.item(&format!("place:{at}"), left, Act::Build(Do::Place(at)));
                    let host = places[at]["host"].as_str().unwrap_or("here");
                    let host = vec![span(format!("  {}", word("pl.host", host)), theme::plain())];
                    s.item(&format!("host:{at}"), host, Act::Build(Do::Host(at)));
                }
                None => s.spans(left, "  "),
            }
            let state = text(r, "state");
            let bad = matches!(state, "inside" | "nowhere" | "cannot" | "missing");
            s.say(
                &format!("  {}", word("bd.repo", state)),
                if bad { theme::warn() } else { theme::dim() },
            );
            if state == "files" {
                for (label, k) in [(t("bd.repo.goesIn"), "files"), (t("bd.repo.staysOut"), "out")] {
                    let all = strings(&r[k]);
                    if !all.is_empty() {
                        s.note(&format!("  {label} {}", some_of(&all)));
                    }
                }
            }
        }
        if repos.iter().any(|r| r["empty"] == true && r["confirmed"] != true) {
            s.note(t("bd.repo.commandsLater"));
        }
        self.commands_sheet(s);
        if !short {
            s.head(t("bd.mode"));
            let mode = self.mode.as_deref().unwrap_or("auto");
            let about = any(&format!("bd.mode.{mode}Hint")).unwrap_or_default();
            s.act("mode", word("bd.mode", mode), about, Act::Build(Do::Mode));
        }
        s.blank();
        if self.has_files(v) {
            let mark = if self.seen { "[x] " } else { "[ ] " };
            let left = vec![span(mark, theme::accent()), span(t("bd.repo.filesOk"), theme::plain())];
            s.item("seen", left, Act::Build(Do::Seen));
        }
        s.note(&format!("{} {}", t("bd.branchHint"), line(text(v, "branch"))));
        let makes = repos
            .iter()
            .filter(|r| matches!(text(r, "state"), "new" | "files"))
            .count();
        let name = match makes {
            0 if short => title,
            0 => t("bd.startButton").into(),
            1 => t("bd.startMakes").into(),
            _ => t("bd.startMakesMany").into(),
        };
        s.act("start", name, "", Act::Build(Do::Start));
    }

    /// The commands that wait for the user, each repo's with a way to change them.
    fn commands_sheet(&self, s: &mut Sheet) {
        let names = self.commands_for();
        if names.is_empty() {
            return;
        }
        s.head(t("bd.commands"));
        for name in names {
            let c = self.commands_now(&name);
            let left = vec![span("› ", theme::accent()), span(line(&name), theme::bold())];
            s.item(
                &format!("commands:{name}"),
                left,
                Act::Build(Do::Commands(name.clone())),
            );
            s.right(vec![span(t("bd.commands.edit"), theme::dim())]);
            let one = |s: &mut Sheet, label: &str, what: &str| {
                let what = if what.trim().is_empty() {
                    "—".into()
                } else {
                    line(what)
                };
                s.spans(
                    vec![span(format!("  {label}: "), theme::dim()), span(what, theme::plain())],
                    "    ",
                );
            };
            one(s, t("bd.commands.prepare"), text(&c, "prepare"));
            one(s, t("bd.commands.test"), text(&c, "test"));
            one(s, t("bd.commands.checks"), &strings(&c["checks"]).join(" · "));
        }
        s.note(t("bd.commands.warning"));
    }

    /// The chosen one: what it waits for, its steps, what was found and what happened.
    fn part(&self, s: &mut Sheet, i: &Intent, v: &Value, p: &Part, cx: &Cx) {
        s.note(&p.layer);
        s.say(&p.title, theme::title());
        match p.unit {
            Some(u) if !p.fix => s.note(text(u, "description")),
            Some(_) => {}
            None => s.note(t("bd.closingIs")),
        }
        let running = v["running"] == true;
        let r = p.record;
        s.blank();
        if !running && i.is_active() {
            self.waits(s, i, v, p);
        }
        if p.unit.is_none() && i.is_closed() {
            closed(s, r);
        }
        self.steps(s, p, running, cx);
        checks(s, v, r);
        let blocked = p.unit.is_none() && !r["block"].is_null();
        findings(s, if blocked { &Value::Null } else { &r["findings"] });
        let has_head = !r["head"].is_null() || (p.unit.is_none() && !r.is_null());
        if has_head {
            s.blank();
            let unit = p.unit.map(|u| key(u).to_string());
            let name = if unit.is_some() { t("bd.diff") } else { t("bd.allDiff") };
            s.act("diff", name, "", Act::Build(Do::Diff(unit)));
        }
        let events: Vec<&Event> = self.events.iter().filter(|e| e.unit == p.key).collect();
        if !events.is_empty() {
            s.head(t("bd.log"));
            log(s, &events[events.len().saturating_sub(LINES)..]);
        } else if self.has_log && p.trail.is_none() && !r.is_null() {
            s.blank();
            s.note(t("bd.noActs"));
        }
    }

    /// What the user has to decide here.
    fn waits(&self, s: &mut Sheet, i: &Intent, v: &Value, p: &Part) {
        let r = p.record;
        let Some(unit) = p.unit else {
            closing(s, self, i, v);
            return;
        };
        let k = key(unit).to_string();
        if p.state == "waiting" && i.waits_for() == "commands" {
            s.say(t("bd.founded"), theme::warn());
            s.note(t("bd.foundedHint"));
            self.commands_sheet(s);
            s.act("allow", t("bd.foundedGo"), "", Act::Build(Do::Allow));
        } else if p.state == "waiting" {
            s.say(t("bd.read"), theme::warn());
            let said = if let Some(risk) = r["risk"].as_str() {
                tv("bd.readRisk", &[("risk", &line(risk))])
            } else if r["untested"] == true {
                t("bd.readUntested").into()
            } else if !r["failing"].is_null() {
                t("bd.readFailing").into()
            } else if r["partly"] == true {
                t("bd.readPartly").into()
            } else {
                t("bd.readHint").into()
            };
            s.note(&said);
            s.act("read", t("bd.diff"), "", Act::Build(Do::Diff(Some(k.clone()))));
            s.act("approve", t("bd.approve"), "", Act::Build(Do::Approve(k.clone())));
            s.act("changes", t("bd.changes"), "", Act::Build(Do::Changes(k)));
        } else if p.state == "blocked" && !r["block"].is_null() {
            blocked(s, i, &r["block"]);
        } else if !self.commands_for().is_empty() && is_live_or_halfway(p) {
            // another machine confirmed them: this one has to
            self.commands_sheet(s);
            s.act("allow", t("bd.commands.save"), "", Act::Build(Do::Allow));
        } else if is_live_or_halfway(p) {
            s.act("go", t("bd.goOn"), "", Act::Build(Do::Again));
        }
    }

    fn steps(&self, s: &mut Sheet, p: &Part, running: bool, cx: &Cx) {
        s.head(t("fw.path"));
        let now = cx.now.timestamp().as_millisecond();
        let current = p.trail.and_then(|t| t.step.as_deref()).or(p.record["step"].as_str());
        let begun = p.trail.is_some() || !p.record.is_null();
        let at = if p.state == "done" {
            p.steps.len()
        } else if begun {
            p.steps.iter().position(|x| Some(*x) == current).unwrap_or(0)
        } else {
            0
        };
        for (n, name) in p.steps.iter().enumerate() {
            let x = p.trail.and_then(|t| t.at(name));
            let on = n == at && begun;
            let (mark, style) = if n < at {
                ("✓ ", theme::good())
            } else if on {
                style_of(p.state)
            } else if x.is_some_and(|x| x.failed) {
                ("! ", theme::bad())
            } else {
                ("○ ", theme::dim())
            };
            let plain = if on { theme::bold() } else { theme::plain() };
            let mut row = Row::text(vec![span(mark, style), span(word("bd.step", name), plain)]);
            // the clock runs only for what is at work
            let seconds = x.map_or(0.0, |x| x.seconds((on && running).then_some(now)));
            if seconds >= 1.0 {
                row = row.right(vec![span(duration(seconds), theme::dim())]);
            }
            s.rows.push(row);
            if !on || !running {
                continue;
            }
            for a in p.trail.iter().flat_map(|t| &t.actors).filter(|a| a.active) {
                let doing = if a.doing.trim().is_empty() {
                    if a.role == "forge" {
                        t("bd.working")
                    } else {
                        t("bd.thinking")
                    }
                    .to_string()
                } else {
                    line(&a.doing)
                };
                let left = format!("  {} · {doing}", word("bd.role", &a.role));
                let since = (now - a.since).max(0) as f64 / 1000.0;
                let row = Row::text(vec![span(cut(&left, s.room.saturating_sub(12)), theme::accent())]);
                s.rows.push(row.right(vec![span(duration(since), theme::accent())]));
            }
        }
        if let Some(n) = p.trail.map(|t| t.backs.len()).filter(|n| *n > 0) {
            s.say(&count("fl.back", "fl.backs", n), theme::warn());
        }
        let done: Vec<String> = p
            .trail
            .iter()
            .flat_map(|t| &t.actors)
            .filter(|a| a.role != "forge" && a.turns > 0)
            .map(|a| format!("{} {}", word("bd.role", &a.role), duration(a.seconds)))
            .collect();
        if !done.is_empty() {
            s.note(&done.join(" · "));
        }
    }

    // ---------- keys ----------

    pub fn key(&mut self, key: &KeyEvent, i: &Intent) -> Option<Act> {
        let started = i.construction.is_some();
        let open = started && i.is_active() && !i.is_closed();
        if started && self.two.key(key, self.list.on.is_some()) {
            return Some(Act::Nothing);
        }
        Some(match key.code {
            KeyCode::Enter if self.two.inside => {
                let on = self.one.on.as_ref().filter(|_| self.one.sees_choice());
                let act = on.and_then(|k| self.acts.iter().find(|(id, _)| id == k));
                act.map_or(Act::Nothing, |(_, a)| a.clone())
            }
            KeyCode::Char('g') if open && !self.is_running(&i.key()) => Act::Build(Do::Again),
            KeyCode::Char('m') if open && !i.is_short() => Act::Build(Do::Mode),
            KeyCode::Char('d') if started && key.modifiers.is_empty() => {
                let on = self.list.on.clone().filter(|k| k != CLOSING);
                Act::Build(Do::Diff(on))
            }
            KeyCode::Char('c') if open && !self.is_running(&i.key()) => {
                let repos = self
                    .view
                    .as_ref()
                    .map(|v| list(&v["repos"]).to_vec())
                    .unwrap_or_default();
                let set = repos.iter().find(|r| r["confirmed"] == true);
                set.map_or(Act::Nothing, |r| Act::Build(Do::Commands(text(r, "name").into())))
            }
            _ if self.two.inside => return self.one.key(key).then_some(Act::Nothing),
            _ => {
                let before = self.list.on.clone();
                let used = self.list.key(key);
                if before != self.list.on {
                    self.picked = true;
                    self.one.restart();
                }
                return used.then_some(Act::Nothing);
            }
        })
    }
    /// True: as Enter.
    pub fn mouse(&mut self, mouse: &MouseEvent) -> bool {
        let (x, y) = (mouse.column, mouse.row);
        let inside = if self.two.wide {
            self.one.holds(x, y)
        } else {
            self.two.inside
        };
        let rows = if inside { &mut self.one } else { &mut self.list };
        match mouse.kind {
            MouseEventKind::ScrollDown => rows.scroll(true, 3),
            MouseEventKind::ScrollUp => rows.scroll(false, 3),
            _ => match rows.click(x, y) {
                Click::Nothing => {}
                _ if inside => {
                    self.two.inside = true;
                    return true;
                }
                _ => {
                    self.picked = true;
                    self.one.restart();
                    self.two.inside = !self.two.wide;
                }
            },
        }
        false
    }
    pub fn hints(&self, i: Option<&Intent>) -> Vec<Hint> {
        let mut out = vec![("↑↓", "key.move"), ("Enter", "key.choose"), ("Esc", "key.back")];
        let Some(i) = i.filter(|i| i.construction.is_some()) else {
            return out;
        };
        let running = self.is_running(&i.key());
        let open = i.is_active() && !i.is_closed();
        if running {
            out.push(("s", "key.stop"));
        } else if open {
            out.push(("g", "key.go-on"));
        }
        out.push(("d", "key.diff"));
        if open && !i.is_short() {
            out.push(("m", "key.mode"));
        }
        if open && !running {
            out.push(("c", "key.commands"));
        }
        out
    }
}

fn is_live_or_halfway(p: &Part) -> bool {
    is_live(p.state) || p.state == "pending"
}

fn some_of(all: &[String]) -> String {
    const NAMES: usize = 12;
    let first = line(&all[..all.len().min(NAMES)].join(", "));
    match all.len().checked_sub(NAMES).filter(|n| *n > 0) {
        Some(n) => format!("{first} {}", tv("bd.repo.more", &[("n", &n)])),
        None => first,
    }
}

fn compact(n: u64) -> String {
    match n {
        0..1_000 => n.to_string(),
        1_000..1_000_000 => format!("{}k", n / 1_000),
        _ => format!("{:.1}M", n as f64 / 1e6),
    }
}

/// Why it cannot start here.
fn problem(p: &Value) -> String {
    any(&format!("bd.problem.{}", text(p, "code"))).map_or_else(|| line(text(p, "message")), str::to_string)
}

fn part_rows(p: &Part, room: usize) -> Vec<Row> {
    let (mark, style) = style_of(p.state);
    let plain = if p.state == "pending" {
        theme::plain()
    } else {
        theme::bold()
    };
    let mut out = vec![Row::item(p.key, vec![span(mark, style), span(p.title.clone(), plain)])];
    let said = if is_live(p.state) { style } else { theme::dim() };
    let mut lines = Vec::new();
    crate::tui::markdown::wrapped(vec![span(p.about.clone(), said)], room, "  ", "  ", &mut lines);
    out.extend(lines.into_iter().map(Row::from));
    out
}

/// Why a work unit stopped, and the ways on.
fn blocked(s: &mut Sheet, i: &Intent, block: &Value) {
    let (why, detail) = (text(block, "why"), text(block, "detail"));
    s.say(&word("bd.why", why), theme::bad());
    let hint = any(&format!("bd.whyHint.{why}")).unwrap_or_default();
    s.note(&fill(hint, &[("stage", &spec_name(i))]));
    let printed = matches!(why, "baseline" | "prepare" | "agent");
    let low = detail.to_lowercase();
    if why != "attempts" && !detail.trim().is_empty() {
        if detail == "not-signed-in" || low.contains("/login") || low.contains("not logged in") {
            s.say(
                &tv("rv.why.not-signed-in", &[("agent", &via_name("claude-code"))]),
                theme::warn(),
            );
        } else if printed {
            s.output(detail, 40);
        } else {
            s.say(detail, theme::plain());
        }
    }
    s.act("again", t("bd.again"), "", Act::Build(Do::Again));
    if !printed && why != "conflict" {
        s.act("tell", t("bd.tell"), "", Act::Build(Do::Tell));
    }
    if why == "nothing" {
        s.act("accept", t("bd.goOnSame"), "", Act::Build(Do::Accept));
    }
}

fn checks(s: &mut Sheet, v: &Value, r: &Value) {
    let all = list(&r["checks"]);
    if all.is_empty() {
        return;
    }
    s.head(t("bd.checks"));
    let repos = list(&v["repos"]);
    for c in all {
        let ok = c["ok"] == true;
        let name = match text(c, "name") {
            "locked" => if ok { t("bd.locked") } else { t("bd.unlocked") }.to_string(),
            "test" => {
                let repo = repos.iter().find(|r| r["name"] == c["repo"]).or(repos.first());
                let command = repo.map(|r| line(text(&r["commands"], "test"))).unwrap_or_default();
                if command.trim().is_empty() {
                    t("fl.tests").into()
                } else {
                    command
                }
            }
            name => line(name),
        };
        let repo = c["repo"]
            .as_str()
            .map(|r| format!(" · {}", line(r)))
            .unwrap_or_default();
        let (mark, style) = if ok {
            ("✓ ", theme::good())
        } else {
            ("✗ ", theme::bad())
        };
        let row = Row::text(vec![
            span(mark, style),
            span(name, theme::plain()),
            span(repo, theme::dim()),
        ]);
        let took = c["seconds"]
            .as_f64()
            .filter(|n| *n >= 1.0)
            .map(duration)
            .unwrap_or_default();
        s.rows.push(row.right(vec![span(took, theme::dim())]));
        if !ok && let Some(said) = c["output"].as_str() {
            s.output(said, 30);
        }
    }
}

pub fn findings(s: &mut Sheet, all: &Value) {
    let all = list(all);
    if all.is_empty() {
        return;
    }
    s.head(t("bd.findings"));
    for f in all {
        let mut about = vec![span(word("bd.lens", text(f, "lens")), theme::dim())];
        if f["serious"] == true {
            about.insert(0, span(format!("{} · ", t("rv.serious")), theme::warn()));
        }
        s.spans(about, "");
        s.say(text(f, "problem"), theme::plain());
        s.note(text(f, "evidence"));
    }
}

/// The kind of what a tool did, for the many of them to be one line.
fn kind_of(tool: Option<&str>) -> &'static str {
    match tool.unwrap_or_default() {
        "read" => "read",
        "search" => "search",
        "write" => "write",
        "run" => "run",
        _ => "other",
    }
}

/// What happened, in the order it did.
fn log(s: &mut Sheet, events: &[&Event]) {
    let mut n = 0;
    let mut role = "";
    while n < events.len() {
        let e = events[n];
        n += 1;
        let quiet = matches!(e.kind.as_str(), "end" | "state" | "begin" | "step" | "repo");
        if e.role != role && !quiet {
            role = &e.role;
            let at = crate::text::moment(&e.at).map(|at| at.strftime("%H:%M").to_string());
            s.blank();
            s.rows.push(
                Row::text(vec![span(word("bd.role", role), theme::bold())])
                    .right(vec![span(at.unwrap_or_default(), theme::dim())]),
            );
        }
        let line_of = |s: &mut Sheet, mark: &'static str, said: String, style: Style| {
            let spans: Vec<Span<'static>> = vec![span(mark, style), span(line(&said), style)];
            s.spans(spans, "  ");
        };
        let repo = e.repo.as_deref().map(|r| format!(" · {}", line(r))).unwrap_or_default();
        match e.kind.as_str() {
            "text" => s.markdown(&e.text),
            "tool" => {
                let kind = kind_of(e.tool.as_deref());
                let same = |x: &&&Event| x.kind == "tool" && x.role == e.role && kind_of(x.tool.as_deref()) == kind;
                let many = 1 + events[n..].iter().take_while(same).count();
                n += many - 1;
                let said = if many > 1 {
                    let key = any(&format!("bd.many.{kind}")).unwrap_or_default();
                    fill(key, &[("n", &many)])
                } else {
                    format!("{} {}", word("bd.act", kind), line(&e.text))
                };
                let said = cut(&format!("· {said}"), s.room);
                s.rows.push(Row::text(vec![span(said, theme::dim())]));
            }
            "step" => {
                let step = e.step.as_deref().map(|x| word("bd.step", x)).unwrap_or_default();
                let again = e.attempt.filter(|a| *a > 1);
                let again = again.map(|a| format!(" · {}", tv("bd.attempt", &[("n", &a), ("of", &ATTEMPTS)])));
                s.blank();
                s.rows
                    .push(Row::note(format!("── {step}{}", again.unwrap_or_default())));
                role = "";
            }
            "back" => {
                let why = e.text.split('\n').next().unwrap_or_default();
                let why = if why == "locked" { t("bd.unlockedShort") } else { why };
                line_of(s, "↩ ", format!("{} {why}", t("fl.wentBack")), theme::bad());
            }
            "check" => {
                let ok = e.ok != Some(false);
                let name = match e.text.as_str() {
                    "locked" if ok => t("bd.locked").into(),
                    "locked" => t("bd.unlocked").into(),
                    "test" => t("fl.tests").into(),
                    name => name.to_string(),
                };
                let (mark, style) = if ok {
                    ("✓ ", theme::good())
                } else {
                    ("✗ ", theme::bad())
                };
                line_of(s, mark, format!("{name}{repo}"), style);
            }
            "finding" => {
                let serious = e.ok == Some(false);
                let (word, style) = if serious {
                    (t("rv.serious"), theme::warn())
                } else {
                    (t("fl.remark"), theme::dim())
                };
                line_of(s, "", format!("{word} · {}", e.text), style);
            }
            "commit" | "merge" => {
                let hash = e.text.len() >= 12 && e.text.bytes().all(|b| b.is_ascii_hexdigit());
                let what = if hash { &e.text[..9] } else { e.text.as_str() };
                let key = if e.kind == "commit" {
                    t("fl.commit")
                } else {
                    t("fl.merge")
                };
                line_of(s, "", format!("{key} {what}{repo}"), theme::dim());
            }
            "decision" => line_of(s, "● ", word("fl.decision", &e.text), theme::warn()),
            "note" => line_of(s, "", word("bd.note", &e.text), theme::dim()),
            "repo" => line_of(s, "", format!("{}{repo}", word("fl.repo", &e.text)), theme::dim()),
            _ => {}
        }
    }
}

/// A change, file by file.
fn diff(v: &Value) -> Vec<Row> {
    let text = clean(text(v, "text"));
    let mut out: Vec<Row> = Vec::new();
    for l in text.lines() {
        let l = l.replace('\t', "    ");
        if let Some(name) = l.strip_prefix("diff --git ") {
            if !out.is_empty() {
                out.push(Row::blank());
            }
            let name = name.split_once(" b/").map_or(name, |(_, b)| b);
            out.push(Row::head(name.to_string(), None));
            continue;
        }
        let style = match l.as_bytes().first() {
            _ if l.starts_with("+++") || l.starts_with("---") || l.starts_with("index ") => continue,
            Some(b'+') => theme::good(),
            Some(b'-') => theme::bad(),
            Some(b'@') => theme::accent(),
            _ => theme::plain(),
        };
        out.push(Row::text(vec![span(l, style)]));
    }
    if out.is_empty() {
        out.push(Row::note(t("bd.noDiff")));
    }
    if v["cut"] == true {
        out.push(Row::note(t("bd.cut")));
    }
    out
}
