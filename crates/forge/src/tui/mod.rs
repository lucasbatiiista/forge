//! Forge's own screen in the terminal.
//!
//! `App` only holds what is shown: keys and answers go in, and what it wants done (`Wish`) comes out, for `run.rs` to do.
//! A part of Forge is a `Screen` in `screens/`, one line of `screens::all`: it knows nothing of the others. What opens
//! over them (a menu, a form, the writer of a note) is a `Layer`.

mod data;
mod form;
mod markdown;
mod menu;
mod palette;
mod rows;
mod run;
mod screens;
mod story;
mod terminal;
#[cfg(test)]
mod tests;
mod theme;
mod trash;
mod writer;
mod writing;

use std::{
    any::Any,
    path::PathBuf,
    time::{Duration, Instant},
};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};
use forge_protocol::{machines, wire::Failure};
use jiff::{ZonedDateTime, civil::Date};
use ratatui::{
    Frame,
    layout::Rect,
    text::{Line, Span},
    widgets::{Block, BorderType, Clear},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use self::{
    data::{ALL, Area, Board, Data, Project},
    menu::{Choice, Menu, Reader},
    rows::{fit, span},
};
use crate::{
    catalogue::{Catalogue, Effect},
    commands::generic::restoring,
    engine,
    lang::{t, tv},
    text::{self, line, width},
};
pub use run::run;

pub type Answer = Result<Value, Failure>;
/// Something to do with the whole of it, once.
type Once = Box<dyn FnOnce(&mut App)>;
/// What goes on when an answer or a choice comes.
pub type Then<T> = Box<dyn FnOnce(&mut App, T)>;

pub enum Wish {
    Ask {
        action: String,
        input: Value,
        /// Where the bytes it gives go.
        out: Option<PathBuf>,
        then: Then<Answer>,
    },
    /// A call that tells what happens until it is left: its number, the action and the input. None: nothing any more.
    Follow(Option<(u64, String, Value)>),
    /// The user's own editor, for a long text.
    Edit {
        text: String,
        then: Then<String>,
    },
    /// Goes on with the Forge of another computer.
    Machine(String),
    Suspend,
    Redraw,
    Quit,
}

/// Something to go to, whichever screen shows it.
#[derive(Debug, Clone)]
pub enum Target {
    Project(String),
    Tasks(String),
    Task(String, String),
    Notes(String),
    Note(String, String),
    Intent(String, String),
}

/// A key, as it is written, and the text that says what it does.
pub type Hint = (&'static str, &'static str);

pub trait Screen: Any {
    /// The key of its name.
    fn title(&self) -> &'static str;
    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx);
    /// False: it was not for it.
    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool;
    fn mouse(&mut self, _cx: &mut Cx, _mouse: &MouseEvent) {}
    fn paste(&mut self, _cx: &mut Cx, _text: &str) {}
    /// The first ones show in the footer, all of them in the help.
    fn hints(&self, cx: &Cx) -> Vec<Hint>;
    /// Goes to it, when it is one of its own.
    fn open(&mut self, _cx: &mut Cx, _to: &Target) -> bool {
        false
    }
    /// It shows now, and another one did before.
    fn entered(&mut self) {}
    /// Another one shows now.
    fn left(&mut self) {}
    /// After every key and answer while it shows: asks for what it needs and does not have.
    fn care(&mut self, _cx: &mut Cx) {}
    /// Something changed in the home.
    fn changed(&mut self, _cx: &mut Cx) {}
    /// The action to follow while it shows; what it tells comes to `told`.
    fn follows(&self) -> Option<(String, Value)> {
        None
    }
    fn told(&mut self, _cx: &mut Cx, _event: Answer) {}
    /// When to look again though nothing happens; `care` is called then, and has to put it later.
    fn wakes(&self) -> Option<Instant> {
        None
    }
    /// What an action started from here is about.
    fn context(&self, _cx: &Cx) -> Map<String, Value> {
        Map::new()
    }
}

pub enum Flow {
    Stay,
    Close,
}

pub trait Layer: Any {
    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx);
    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> Flow;
    fn mouse(&mut self, _cx: &mut Cx, _mouse: &MouseEvent) -> Flow {
        Flow::Stay
    }
    fn paste(&mut self, _cx: &mut Cx, _text: &str) {}
    fn hints(&self) -> Vec<Hint>;
    /// There is something typed that would be lost.
    fn is_dirty(&self) -> bool {
        false
    }
    /// Which one it is, for an answer that comes later.
    fn number(&self) -> u64 {
        0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Good,
    Bad,
}

struct Toast {
    text: String,
    tone: Tone,
    until: Instant,
    /// It tells of what `u` takes back.
    undo: bool,
}

/// The last change that can be taken back.
struct Undo {
    action: String,
    input: Value,
}

/// What every part shares: the data, and the way to ask for things.
pub struct Cx {
    pub catalogue: Catalogue,
    pub data: Data,
    pub now: ZonedDateTime,
    /// Why there is no engine now.
    pub lost: Option<String>,
    /// What the computer is called when it is not this one.
    pub away: Option<String>,
    wishes: Vec<Wish>,
    layers: Vec<Box<dyn Layer>>,
    later: Vec<Once>,
    goto: Option<Target>,
    toast: Option<Toast>,
    undo: Option<Undo>,
    /// The next thing said is of a change that can be taken back.
    undoes: bool,
    /// Answers to an older question say nothing any more.
    asked: u64,
    /// Actions that take long and still run.
    working: usize,
    next: u64,
}

impl Cx {
    fn new(catalogue: Catalogue) -> Self {
        Self {
            catalogue,
            data: Data::default(),
            now: text::now(),
            lost: None,
            away: away_name(),
            wishes: Vec::new(),
            layers: Vec::new(),
            later: Vec::new(),
            goto: None,
            toast: None,
            undo: None,
            undoes: false,
            asked: 0,
            working: 0,
            next: 1,
        }
    }

    pub fn today(&self) -> Date {
        self.now.date()
    }
    pub fn number(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    pub fn ask(&mut self, action: &str, input: Value, then: impl FnOnce(&mut App, Answer) + 'static) {
        self.ask_out(action, input, None, then);
    }

    pub fn ask_out(
        &mut self,
        action: &str,
        input: Value,
        out: Option<PathBuf>,
        then: impl FnOnce(&mut App, Answer) + 'static,
    ) {
        let effect = self.catalogue.find(action).map(|a| a.effect);
        let changes = matches!(effect, Some(Effect::Write | Effect::Delete));
        let works = effect == Some(Effect::Work) && !looks(action);
        self.working += usize::from(works);
        self.wishes.push(Wish::Ask {
            action: action.into(),
            input,
            out,
            then: Box::new(move |app, answer| {
                app.cx.working -= usize::from(works);
                then(app, answer);
                if changes || works {
                    app.cx.reload(); // without waiting to be told; refused, what was shown at once goes back
                }
            }),
        });
    }

    /// For what is only told: it was done, or why not.
    pub fn act(&mut self, action: &str, input: Value, done: impl Into<String>) {
        let done = done.into();
        let undoes = std::mem::take(&mut self.undoes);
        self.ask(action, input, move |app, answer| match answer {
            Ok(_) => {
                app.cx.undoes = undoes;
                app.cx.say(done);
            }
            Err(e) => {
                if undoes {
                    app.cx.undo = None; // it did not happen
                }
                app.cx.fail(&e);
            }
        });
    }

    /// Deletes, and keeps how to bring it back.
    pub fn delete(&mut self, action: &str, input: Value, name: &str) {
        let (name, id, given) = (line(name), action.to_string(), input.clone());
        self.ask(action, input, move |app, answer| match answer {
            Ok(answer) => app.cx.deleted(&id, &given, &answer, &name),
            Err(e) => app.cx.fail(&e),
        });
    }
    pub fn deleted(&mut self, action: &str, input: &Value, answer: &Value, name: &str) {
        let back = self
            .catalogue
            .find(action)
            .and_then(|a| restoring(&self.catalogue, a, input.as_object()?, answer));
        self.undoes = back.is_some();
        self.undo = back.map(|(action, input)| Undo { action, input });
        self.say(tv("toast.deleted", &[("name", &name)]));
    }

    /// A change that `u` takes back with another one.
    pub fn undo_with(&mut self, action: &str, input: Value) {
        self.undo = Some(Undo {
            action: action.into(),
            input,
        });
        self.undoes = true;
    }
    fn take_back(&mut self) {
        if let Some(u) = self.undo.take() {
            self.act(&u.action, u.input, t("toast.undone"));
        }
    }

    pub fn say(&mut self, text: impl Into<String>) {
        self.toast(text.into(), Tone::Good, 5);
    }
    pub fn warn(&mut self, text: impl Into<String>) {
        self.toast(text.into(), Tone::Bad, 10);
    }
    pub fn fail(&mut self, e: &Failure) {
        let hint = e.hint.as_deref().map(|h| format!(" · {h}")).unwrap_or_default();
        self.warn(format!("{}{hint}", e.message));
    }
    fn toast(&mut self, text: String, tone: Tone, seconds: u64) {
        self.toast = Some(Toast {
            text: line(&text),
            tone,
            until: Instant::now() + Duration::from_secs(seconds),
            undo: std::mem::take(&mut self.undoes),
        });
    }

    pub fn open(&mut self, layer: impl Layer) {
        self.layers.push(Box::new(layer));
    }
    pub fn go(&mut self, to: Target) {
        self.goto = Some(to);
    }
    pub fn later(&mut self, f: impl FnOnce(&mut App) + 'static) {
        self.later.push(Box::new(f));
    }
    pub fn edit(&mut self, text: String, then: impl FnOnce(&mut App, String) + 'static) {
        self.wishes.push(Wish::Edit {
            text,
            then: Box::new(then),
        });
    }

    /// Reads again everything the screens share.
    fn reload(&mut self) {
        self.asked += 1;
        let asked = self.asked;
        let mut read = |action: &str, keep: fn(&mut Data, &Value)| {
            let last = action == "home.tasks"; // the screens are told once
            self.ask(action, json!({}), move |app, answer| {
                if app.cx.asked != asked {
                    return;
                }
                match answer {
                    Ok(v) => {
                        keep(&mut app.cx.data, &v);
                        if last {
                            app.each(|s, cx| s.changed(cx));
                        }
                    }
                    Err(e) if e.code == "gone" => {} // the connection says it
                    Err(e) => app.cx.fail(&e),
                }
            });
        };
        read("area.list", |d, v| {
            d.areas = v["areas"].clone();
            d.all = Vec::<Area>::deserialize(&v["areas"]).unwrap_or_default();
            d.current = v["current"].as_str().unwrap_or(ALL).into();
        });
        read("home.get", |d, v| d.limits = v["limits"].clone());
        read("project.list", |d, v| {
            d.projects = Vec::<Project>::deserialize(&v["projects"]).unwrap_or_default();
            let order: Vec<String> = Vec::deserialize(&v["order"]).unwrap_or_default();
            d.projects
                .sort_by_key(|p| order.iter().position(|id| *id == p.id).unwrap_or(usize::MAX));
        });
        read("home.tasks", |d, v| {
            let boards = v["boards"].as_object().into_iter().flatten();
            d.boards = boards
                .filter_map(|(id, b)| Some((id.clone(), Board::deserialize(b).ok()?)))
                .collect();
            d.ready = true;
        });
    }

    pub fn read_sync(&mut self) {
        self.ask("sync.status", json!({}), |app, answer| {
            if let Ok(v) = answer {
                app.cx.data.sync = v;
            }
        });
    }
}

pub struct App {
    pub cx: Cx,
    screens: Vec<Box<dyn Screen>>,
    at: usize,
    /// The one that was told it shows.
    entered: usize,
    /// Where each came from, for Esc.
    before: Vec<usize>,
    layers: Vec<Box<dyn Layer>>,
    /// The call the screen follows, by its number.
    following: Option<(u64, (String, Value))>,
    /// What a click on the bars does.
    spots: Vec<(Rect, KeyEvent)>,
}

fn away_name() -> Option<String> {
    let id = engine::is_away().then(engine::machine)?;
    let all = machines::read().ok()?.machines;
    Some(all.into_iter().find(|m| m.id == id).map_or(id, |m| m.name))
}

/// Where Forge can work on this computer: Windows (empty) and each distro of WSL. None when there is nothing to choose.
pub fn systems_of(here: &Value) -> Vec<String> {
    let given = here["distros"].as_array().into_iter().flatten().chain([&here["wsl"]]);
    let mut all: Vec<String> = Vec::new();
    for distro in given.filter_map(Value::as_str) {
        if !all.iter().any(|d| d == distro) {
            all.push(distro.into());
        }
    }
    if here["system"] != "windows" || all.is_empty() {
        return Vec::new();
    }
    all.insert(0, String::new());
    all
}

/// What this computer is set to, in the settings: its Forge works in Windows or in WSL.
pub fn choose_system(cx: &mut Cx, here: &Value) {
    let systems = systems_of(here);
    let works = here["wsl"].as_str().unwrap_or_default().to_string();
    let name = |s: &String| {
        if s.is_empty() {
            "Windows".into()
        } else {
            format!("{} (WSL)", line(s))
        }
    };
    let choices = systems.iter().map(|s| Choice::new(name(s)).now(*s == works)).collect();
    cx.open(Menu::new(t("settings.system"), choices, move |app, i| {
        if systems[i] == works {
            return;
        }
        let input = if systems[i].is_empty() {
            json!({})
        } else {
            json!({ "wsl": systems[i] })
        };
        app.cx.ask("machines.here", input, |app, answer| match answer {
            Ok(_) => app.cx.wishes.push(Wish::Machine(machines::HERE.into())), // other data: opened again
            Err(e) => app.cx.fail(&e),
        });
    }));
}

/// The computers of the user, to go on with another one.
fn choose_machine(cx: &mut Cx) {
    cx.ask("machines.list", json!({}), |app, answer| match answer {
        Ok(v) => {
            let mut ids = vec![(
                machines::HERE.to_string(),
                crate::commands::machines::name_here(&v["here"]),
                t("machines.this.title").to_string(),
            )];
            for m in v["machines"].as_array().into_iter().flatten() {
                let text = |k: &str| line(m[k].as_str().unwrap_or_default());
                ids.push((text("id"), text("name"), text("target")));
            }
            let now = engine::machine();
            let choices = ids
                .iter()
                .map(|(id, name, note)| Choice::new(name.clone()).note(note.clone()).now(*id == now))
                .chain([Choice::new(t("machines.add"))])
                .collect();
            app.cx.open(Menu::new(t("machines.title"), choices, move |app, i| {
                match ids.get(i) {
                    Some((id, _, _)) if *id != now => app.cx.wishes.push(Wish::Machine(id.clone())),
                    Some(_) => {}
                    None => add_machine(&mut app.cx),
                }
            }));
        }
        Err(e) => app.cx.fail(&e),
    });
}

fn add_machine(cx: &mut Cx) {
    let fields = vec![
        form::Field::line("target", t("machines.target"), "").about(t("machines.target.about")),
        form::Field::line("name", t("field.name"), "").about(t("machines.name.about")),
    ];
    let send = |f: &form::Form, _: bool| {
        let input = json!({ "target": f.value("target"), "name": f.value("name") });
        Ok(vec![("machines.add".to_string(), input)])
    };
    let form = form::Form::new(cx, t("machines.add"), fields, send, |app, _, answer| {
        let name = line(answer["name"].as_str().unwrap_or_default());
        app.cx.say(tv("machines.added", &[("name", &name)]));
    });
    cx.open(form);
}

/// Goes on in a screen: it is found again by its type, wherever the answer comes.
pub fn on<S: Screen, T>(f: impl FnOnce(&mut S, &mut Cx, T) + 'static) -> impl FnOnce(&mut App, T) + 'static {
    move |app, value| {
        let found = app.screens.iter_mut().find_map(|s| {
            let s: &mut dyn Any = &mut **s;
            s.downcast_mut::<S>()
        });
        if let Some(s) = found {
            f(s, &mut app.cx, value);
        }
    }
}

/// The ones that only look are quick, though the engine does not call them `read`.
fn looks(action: &str) -> bool {
    [".status", ".get", ".look", ".diff", ".list"]
        .iter()
        .any(|end| action.ends_with(end))
}

const HEIGHT_MIN: u16 = 10;
const WIDTH_MIN: u16 = 40;

impl App {
    pub fn new(catalogue: Catalogue) -> Self {
        let mut app = Self {
            cx: Cx::new(catalogue),
            screens: screens::all(),
            at: 0,
            entered: 0,
            before: Vec::new(),
            layers: Vec::new(),
            following: None,
            spots: Vec::new(),
        };
        app.cx.reload();
        app.cx.read_sync();
        app
    }

    fn each(&mut self, mut f: impl FnMut(&mut dyn Screen, &mut Cx)) {
        for s in &mut self.screens {
            f(&mut **s, &mut self.cx);
        }
    }

    /// The layer an answer is for, when it is still open.
    pub fn layer<L: Layer>(&mut self, number: u64) -> Option<&mut L> {
        let all = self.layers.iter_mut().chain(&mut self.cx.layers);
        all.filter(|l| l.number() == number).find_map(|l| {
            let l: &mut dyn Any = &mut **l;
            l.downcast_mut::<L>()
        })
    }
    pub fn close(&mut self, number: u64) {
        self.layers.retain(|l| l.number() != number);
    }

    /// What was asked for while a key or an answer was looked at.
    fn settle(&mut self) {
        loop {
            self.layers.append(&mut self.cx.layers);
            if !self.cx.later.is_empty() {
                for f in std::mem::take(&mut self.cx.later) {
                    f(self);
                }
                continue;
            }
            if let Some(to) = self.cx.goto.take() {
                let cx = &mut self.cx;
                if let Some(i) = self.screens.iter_mut().position(|s| s.open(cx, &to)) {
                    if i != self.at {
                        self.before.push(self.at);
                    }
                    self.at = i;
                }
                continue;
            }
            if self.cx.layers.is_empty() {
                break;
            }
        }
        // however it was reached
        if self.entered != self.at {
            self.screens[self.entered].left();
            self.entered = self.at;
            self.screens[self.at].entered();
        }
        self.screens[self.at].care(&mut self.cx);
        self.follow();
    }

    /// The call that the screen follows now, and no other: leaving it is enough to end it.
    fn follow(&mut self) {
        let want = self.screens[self.at].follows().filter(|_| self.cx.lost.is_none());
        if want.as_ref() == self.following.as_ref().map(|(_, what)| what) {
            return;
        }
        self.following = want.map(|what| (self.cx.number(), what));
        let what = self.following.clone().map(|(n, (action, input))| (n, action, input));
        self.cx.wishes.push(Wish::Follow(what));
    }

    // ---------- what comes in ----------

    pub fn answered(&mut self, then: Then<Answer>, answer: Answer) {
        then(self, answer);
        self.settle();
    }
    pub fn edited(&mut self, then: Then<String>, text: String) {
        then(self, text);
        self.settle();
    }
    /// What `home.watch` tells.
    pub fn heard(&mut self, v: &Value) {
        match v["kind"].as_str() {
            Some("home") => {
                self.cx.now = text::now();
                self.cx.reload();
            }
            Some("sync") => self.cx.read_sync(),
            _ => {}
        }
        self.settle();
    }
    pub fn told(&mut self, event: &Value) {
        self.cx.say(crate::commands::generic::progress(event));
    }
    pub fn followed(&mut self, number: u64, event: Answer) {
        // what comes late is of one already left
        if self.following.as_ref().is_some_and(|(n, _)| *n == number) {
            self.screens[self.at].told(&mut self.cx, event);
            self.settle();
        }
    }
    pub fn lost(&mut self, why: String) {
        self.cx.lost = Some(why);
        self.following = None; // it ended too
    }
    pub fn found(&mut self) {
        if self.cx.lost.take().is_some() {
            self.cx.reload(); // what changed meanwhile was not told
            self.cx.read_sync();
        }
    }
    /// Time passed: what it hides, and when to look again.
    pub fn next_look(&self) -> Option<Instant> {
        let toast = self.cx.toast.as_ref().map(|t| t.until);
        let wakes = self.screens[self.at].wakes().filter(|_| self.cx.lost.is_none());
        toast.into_iter().chain(wakes).min()
    }
    pub fn look(&mut self) {
        if self.cx.toast.as_ref().is_some_and(|t| t.until <= Instant::now()) {
            self.cx.toast = None;
        }
        self.cx.now = text::now();
        self.settle();
    }

    fn quit(&mut self) {
        if !self.layers.iter().any(|l| l.is_dirty()) {
            self.cx.wishes.push(Wish::Quit);
            return;
        }
        let choices = vec![Choice::new(t("lose.stay")), Choice::new(t("lose.quit"))];
        let menu = Menu::new(t("lose.title"), choices, |app, i| {
            if i == 1 {
                app.cx.wishes.push(Wish::Quit);
            }
        });
        self.cx.open(menu.last_word());
    }

    pub fn key(&mut self, key: &KeyEvent) {
        self.cx.now = text::now();
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Char('c') if ctrl => {
                // twice: they mean it
                if self.layers.last().is_some_and(|l| l.number() == menu::LAST_WORD) {
                    self.cx.wishes.push(Wish::Quit);
                } else {
                    self.quit();
                }
            }
            KeyCode::Char('z') if ctrl => self.cx.wishes.push(Wish::Suspend),
            KeyCode::Char('l') if ctrl => self.cx.wishes.push(Wish::Redraw),
            _ => match self.layers.pop() {
                Some(mut layer) => {
                    if let Flow::Stay = layer.key(&mut self.cx, key) {
                        self.layers.push(layer);
                    }
                }
                None => {
                    if !self.screens[self.at].key(&mut self.cx, key) {
                        self.common(key);
                    }
                }
            },
        }
        self.settle();
    }

    /// The keys of every screen.
    fn common(&mut self, key: &KeyEvent) {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Char('k') if ctrl => palette::open(self),
            KeyCode::Char(_) if ctrl => {}
            KeyCode::Char(':') => palette::open(self),
            KeyCode::Char('?') | KeyCode::F(1) => self.help(),
            KeyCode::Char('q') => self.quit(),
            KeyCode::Char('u') => self.cx.take_back(),
            KeyCode::Char('a') => screens::settings::choose_area(&mut self.cx),
            KeyCode::Char('@') => choose_machine(&mut self.cx),
            KeyCode::Char(c) => {
                let i = c.to_digit(10).map(|n| n as usize);
                if let Some(i) = i.filter(|i| (1..=self.screens.len()).contains(i)) {
                    self.show(i - 1);
                }
            }
            KeyCode::Tab => self.show((self.at + 1) % self.screens.len()),
            KeyCode::BackTab => self.show((self.at + self.screens.len() - 1) % self.screens.len()),
            KeyCode::Esc => {
                if let Some(i) = self.before.pop() {
                    self.at = i;
                }
            }
            _ => {}
        }
    }

    fn show(&mut self, i: usize) {
        self.before.clear();
        self.at = i;
    }

    fn help(&mut self) {
        let mut rows = vec![rows::Row::head(t(self.screens[self.at].title()), None)];
        let one = |(key, what): &Hint| {
            let mark = span(format!("{key:<14}"), theme::accent());
            rows::Row::text(vec![span("  ", theme::plain()), mark, span(t_of(what), theme::plain())])
        };
        rows.extend(self.screens[self.at].hints(&self.cx).iter().map(one));
        rows.push(rows::Row::blank());
        rows.push(rows::Row::head(t("help.everywhere"), None));
        rows.extend(COMMON.iter().map(one));
        rows.push(rows::Row::blank());
        rows.push(rows::Row::head(t("help.writing"), None));
        rows.extend(writer::KEYS.iter().map(one));
        rows.push(rows::Row::blank());
        rows.push(rows::Row::note(t("help.mouse")));
        self.cx.open(Reader::new(t("help.title"), rows));
    }

    pub fn paste(&mut self, text: &str) {
        match self.layers.pop() {
            Some(mut layer) => {
                layer.paste(&mut self.cx, text);
                self.layers.push(layer);
            }
            None => self.screens[self.at].paste(&mut self.cx, text),
        }
        self.settle();
    }

    /// False: nothing to do with it, nor to draw.
    pub fn mouse(&mut self, mouse: &MouseEvent) -> bool {
        let counts = matches!(
            mouse.kind,
            MouseEventKind::Down(MouseButton::Left) | MouseEventKind::ScrollDown | MouseEventKind::ScrollUp
        );
        if !counts {
            return false;
        }
        if let MouseEventKind::Down(_) = mouse.kind {
            let at = (mouse.column, mouse.row).into();
            let spot = self.spots.iter().find(|(r, _)| r.contains(at)).map(|(_, k)| *k);
            if let Some(key) = spot {
                self.key(&key);
                return true;
            }
        }
        match self.layers.pop() {
            Some(mut layer) => {
                if let Flow::Stay = layer.mouse(&mut self.cx, mouse) {
                    self.layers.push(layer);
                }
            }
            None => self.screens[self.at].mouse(&mut self.cx, mouse),
        }
        self.settle();
        true
    }

    pub fn wishes(&mut self) -> Vec<Wish> {
        std::mem::take(&mut self.cx.wishes)
    }

    // ---------- what is shown ----------

    pub fn draw(&mut self, f: &mut Frame) {
        let all = f.area();
        self.spots.clear();
        if all.height < HEIGHT_MIN || all.width < WIDTH_MIN {
            f.render_widget(Line::from(t("small")), all);
            return;
        }
        self.draw_top(f, Rect::new(all.x, all.y, all.width, 1));
        let body = Rect::new(all.x, all.y + 2, all.width, all.height - 4);
        self.screens[self.at].draw(f, body, &self.cx);
        for layer in &mut self.layers {
            layer.draw(f, body, &self.cx);
        }
        self.draw_foot(f, Rect::new(all.x, all.bottom() - 1, all.width, 1));
        // what a layer covers is asked for only when it shows
        self.screens[self.at].care(&mut self.cx);
        self.settle();
    }

    fn draw_top(&mut self, f: &mut Frame, area: Rect) {
        let mut x = area.x + 1;
        let titles: Vec<&str> = self.screens.iter().map(|s| t(s.title())).collect();
        let names = titles.iter().map(|n| width(n) + 5).sum::<usize>() + 14;
        let whole = names <= area.width as usize;
        let mut put = |f: &mut Frame, s: Span<'static>| {
            let w = (width(&s.content) as u16).min(area.right().saturating_sub(x));
            let place = Rect::new(x, area.y, w, 1);
            f.render_widget(s, place);
            x += w;
            place
        };
        if names + 8 <= area.width as usize {
            put(f, span("forge", theme::title()));
            put(f, span("  ", theme::plain()));
        }
        for (i, name) in titles.iter().enumerate() {
            let on = i == self.at;
            // in a narrow terminal only the one that shows has its name
            let text = if whole || on {
                format!(" {} {name} ", i + 1)
            } else {
                format!(" {} ", i + 1)
            };
            let place = put(f, span(text, if on { theme::selected() } else { theme::dim() }));
            let key = KeyEvent::from(KeyCode::Char(char::from(b'1' + i as u8)));
            // with something open, a click there would leave it behind
            if self.layers.is_empty() {
                self.spots.push((place, key));
            }
        }
        let left = area.right().saturating_sub(x + 2) as usize;
        let mut right = Vec::new();
        // on another computer it is said first, and it does not look like the rest
        if let Some(name) = &self.cx.away {
            right.push(span(format!(" {name} "), theme::selected()));
            right.push(span("  ", theme::plain()));
        }
        let sync = &self.cx.data.sync;
        if sync["enabled"] == true {
            let failed = sync["last"]["ok"] == false;
            let text = if sync["running"] == true {
                t("sync.short.running")
            } else if failed {
                t("sync.short.failed")
            } else {
                t("sync.short.on")
            };
            right.push(span(text, if failed { theme::warn() } else { theme::dim() }));
            right.push(span("  ", theme::plain()));
        }
        if !self.cx.data.current.is_empty() {
            right.push(span(self.cx.data.area_name(&self.cx.data.current), theme::plain()));
            right.push(span(" ▾", theme::dim()));
        }
        let right = fit(&right, left);
        let w = right.iter().map(|s| width(&s.content)).sum::<usize>() as u16;
        let place = Rect::new(area.right() - w - 1, area.y, w, 1);
        f.render_widget(Line::from(right), place);
        if self.layers.is_empty() {
            self.spots.push((place, KeyEvent::from(KeyCode::Char('a'))));
        }
    }

    fn draw_foot(&mut self, f: &mut Frame, area: Rect) {
        let room = area.width as usize - 2;
        let place = Rect::new(area.x + 1, area.y, area.width - 2, 1);
        if let Some(why) = &self.cx.lost {
            let text = format!("● {}", line(why));
            f.render_widget(Line::from(fit(&[span(text, theme::warn())], room)), place);
            return;
        }
        if let Some(toast) = &self.cx.toast {
            let (mark, style) = match toast.tone {
                Tone::Good => ("✓ ", theme::good()),
                Tone::Bad => ("! ", theme::bad()),
            };
            let undo = toast.undo && self.cx.undo.is_some() && self.layers.is_empty();
            let undo = if undo {
                format!("   u {}", t("key.undo"))
            } else {
                String::new()
            };
            let mut spans = vec![span(mark, style)];
            spans.extend(fit(
                &[span(toast.text.clone(), style)],
                room.saturating_sub(2 + width(&undo)),
            ));
            spans.push(span(undo, theme::dim()));
            f.render_widget(Line::from(spans), place);
            return;
        }
        let mut hints = match self.layers.last() {
            Some(l) => l.hints(),
            None => self.screens[self.at].hints(&self.cx),
        };
        let last: &[Hint] = if self.layers.is_empty() {
            &[("?", "key.help")]
        } else {
            &[]
        };
        let busy = if self.cx.working > 0 { t("working") } else { "" };
        let one = |(key, what): &Hint| width(key) + 1 + width(t_of(what)) + 2;
        let mut left = room - width(busy) - last.iter().map(one).sum::<usize>();
        hints.retain(|h| {
            let fits = one(h) <= left;
            left = if fits { left - one(h) } else { 0 }; // in order: none after the first that does not fit
            fits
        });
        let mut x = place.x;
        for (key, what) in hints.iter().chain(last) {
            let w = (width(key) + 1 + width(t_of(what))) as u16;
            let spans = vec![
                span(*key, theme::bold()),
                span(format!(" {}", t_of(what)), theme::dim()),
            ];
            let place = Rect::new(x, place.y, w.min(area.right().saturating_sub(x)), 1);
            f.render_widget(Line::from(spans), place);
            if let Some(key) = key_of(key) {
                self.spots.push((place, key));
            }
            x += w + 2;
        }
        let w = width(busy) as u16;
        f.render_widget(span(busy, theme::accent()), Rect::new(place.right() - w, place.y, w, 1));
    }
}

const COMMON: &[Hint] = &[
    ("1-6 Tab", "key.screens"),
    (": Ctrl+K", "key.palette"),
    ("a", "key.area"),
    ("@", "key.machine"),
    ("u", "key.undo"),
    ("Esc", "key.back"),
    ("Ctrl+L", "key.redraw"),
    ("q Ctrl+C", "key.quit"),
];

/// The text of a hint; its key comes from a list, not from the code around it.
fn t_of(key: &&'static str) -> &'static str {
    t(key)
}

/// The key that a hint names, for a click on it.
fn key_of(name: &str) -> Option<KeyEvent> {
    let plain = |c| Some(KeyEvent::from(c));
    match name {
        "Enter" => plain(KeyCode::Enter),
        "Esc" => plain(KeyCode::Esc),
        "Tab" => plain(KeyCode::Tab),
        "Space" => plain(KeyCode::Char(' ')),
        "F5" => plain(KeyCode::F(5)),
        _ => {
            if let Some(c) = name.strip_prefix("Ctrl+") {
                let c = c.chars().next()?.to_ascii_lowercase();
                return Some(KeyEvent::new(KeyCode::Char(c), KeyModifiers::CONTROL));
            }
            let mut chars = name.chars();
            match (chars.next(), chars.next()) {
                (Some(c), None) if c.is_ascii() => plain(KeyCode::Char(c)),
                _ => None,
            }
        }
    }
}

/// A box over the screen, at most as big as asked. Returns its inside.
pub fn frame(f: &mut Frame, area: Rect, size: (u16, u16), title: &str) -> Rect {
    let (w, h) = (size.0.min(area.width), size.1.min(area.height));
    let place = Rect::new(area.x + (area.width - w) / 2, area.y + (area.height - h) / 3, w, h);
    // a wide letter cut in half by the box would push its border
    let around = Rect::new(place.x.saturating_sub(1), place.y, 1, place.height);
    if place.x > 0 {
        for p in around.positions() {
            let cell = &mut f.buffer_mut()[p];
            if width(cell.symbol()) > 1 {
                cell.set_symbol(" ");
            }
        }
    }
    f.render_widget(Clear, place);
    let block = Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(theme::accent())
        .title(Span::styled(
            format!(" {} ", crate::text::cut(title, w.saturating_sub(6) as usize)),
            theme::bold(),
        ));
    let inside = block.inner(place);
    f.render_widget(block, place);
    Rect::new(inside.x + 1, inside.y, inside.width.saturating_sub(2), inside.height)
}

#[cfg(test)]
mod systems {
    use super::*;

    #[test]
    fn windows_and_each_distro_once() {
        let here = |system: &str| json!({ "system": system, "wsl": "Ubuntu", "distros": ["Ubuntu", "Debian"] });
        assert_eq!(systems_of(&here("windows")), ["", "Ubuntu", "Debian"]);
        assert!(systems_of(&here("linux")).is_empty());
        let none = json!({ "system": "windows", "wsl": null, "distros": [] });
        assert!(systems_of(&none).is_empty());
    }
}
