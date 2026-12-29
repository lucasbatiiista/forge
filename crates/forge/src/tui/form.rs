//! A form: fields to fill, sent as one or more actions. It closes only when they are done, so nothing typed is lost to a
//! refusal, to an engine that stopped or to a change made elsewhere.

use std::rc::Rc;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, text::Line};
use serde_json::Value;

use super::{
    Answer, App, Cx, Flow, Hint, Layer, frame,
    menu::{Choice, Menu},
    rows::{fit, span},
    theme,
    writing::{Writing, line_style},
};
use crate::{
    help::wrap,
    lang::t,
    text::{line, pad, width},
};

pub enum Kind {
    Line(Writing),
    Long(Writing),
    /// What is not shown while it is typed.
    Secret(Writing),
    Choice {
        all: Vec<(String, String)>,
        at: usize,
    },
}

pub struct Field {
    pub name: String,
    label: String,
    about: String,
    kind: Kind,
    /// As it was: what is not changed is not sent.
    first: String,
    place: Rect,
}

impl Field {
    fn new(name: &str, label: &str, kind: Kind) -> Self {
        let mut f = Self {
            name: name.into(),
            label: line(label),
            about: String::new(),
            kind,
            first: String::new(),
            place: Rect::default(),
        };
        f.first = f.value();
        f
    }
    pub fn line(name: &str, label: &str, value: &str) -> Self {
        Self::new(name, label, Kind::Line(Writing::new(value, true)))
    }
    pub fn long(name: &str, label: &str, value: &str) -> Self {
        Self::new(name, label, Kind::Long(Writing::new(value, false)))
    }
    pub fn secret(name: &str, label: &str) -> Self {
        Self::new(name, label, Kind::Secret(Writing::new("", true)))
    }
    /// Each with its value and its name.
    pub fn choice(name: &str, label: &str, all: Vec<(String, String)>, now: &str) -> Self {
        let at = all.iter().position(|(v, _)| v == now).unwrap_or(0);
        Self::new(name, label, Kind::Choice { all, at })
    }
    pub fn about(mut self, about: impl Into<String>) -> Self {
        self.about = line(&about.into());
        self
    }
    pub fn value(&self) -> String {
        match &self.kind {
            Kind::Line(w) | Kind::Long(w) | Kind::Secret(w) => w.text(),
            Kind::Choice { all, at } => all.get(*at).map(|(v, _)| v.clone()).unwrap_or_default(),
        }
    }
    pub fn is_changed(&self) -> bool {
        self.value() != self.first
    }
    fn is_long(&self) -> bool {
        matches!(self.kind, Kind::Long(_))
    }
}

pub type Call = (String, Value);
/// What to send, from what is typed. `force`: over what changed elsewhere.
type Send = Rc<dyn Fn(&Form, bool) -> Result<Vec<Call>, String>>;
/// After it is done: the form as it was sent, and the last answer.
type Sent = Box<dyn FnOnce(&mut App, &Form, Value)>;
/// Brings what is there now to a form whose text was refused for being older.
type Theirs = Rc<dyn Fn(&mut Cx, u64)>;

pub struct Form {
    title: String,
    fields: Vec<Field>,
    at: usize,
    top: usize,
    send: Send,
    theirs: Option<Theirs>,
    /// About something that was read: over another version there is nothing to send.
    firm: bool,
    /// Refused with this code, it can be sent anyway: what to ask, and what doing it is called.
    anyway: Option<(&'static str, &'static str, &'static str)>,
    then: Option<Sent>,
    wrong: Option<String>,
    busy: bool,
    number: u64,
}

impl Form {
    pub fn new(
        cx: &mut Cx,
        title: impl Into<String>,
        fields: Vec<Field>,
        send: impl Fn(&Form, bool) -> Result<Vec<Call>, String> + 'static,
        then: impl FnOnce(&mut App, &Form, Value) + 'static,
    ) -> Self {
        Self {
            title: line(&title.into()),
            fields,
            at: 0,
            top: 0,
            send: Rc::new(send),
            theirs: None,
            firm: false,
            anyway: None,
            then: Some(Box::new(then)),
            wrong: None,
            busy: false,
            number: cx.number(),
        }
    }
    pub fn theirs(mut self, theirs: impl Fn(&mut Cx, u64) + 'static) -> Self {
        self.theirs = Some(Rc::new(theirs));
        self
    }
    pub fn firm(mut self) -> Self {
        self.firm = true;
        self
    }
    pub fn anyway(mut self, code: &'static str, title: &'static str, yes: &'static str) -> Self {
        self.anyway = Some((code, title, yes));
        self
    }
    /// The first field that waits for something.
    pub fn from(mut self, name: &str) -> Self {
        self.at = self.fields.iter().position(|f| f.name == name).unwrap_or(0);
        self
    }

    fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|f| f.name == name)
    }
    pub fn value(&self, name: &str) -> String {
        self.field(name).map(Field::value).unwrap_or_default()
    }
    pub fn is_changed(&self, name: &str) -> bool {
        self.field(name).is_some_and(Field::is_changed)
    }
    /// Another text in a field, which can be undone there.
    pub fn put(&mut self, name: &str, text: &str) {
        if let Some(f) = self.fields.iter_mut().find(|f| f.name == name) {
            if let Kind::Line(w) | Kind::Long(w) | Kind::Secret(w) = &mut f.kind {
                w.put(text);
            }
            f.first = f.value();
        }
    }

    fn submit(&mut self, cx: &mut Cx, force: bool) {
        if self.busy {
            return;
        }
        match (self.send)(self, force) {
            Ok(calls) => {
                self.wrong = None;
                self.busy = !calls.is_empty();
                if self.busy {
                    ask_next(cx, self.number, calls);
                } else {
                    let number = self.number;
                    cx.later(move |app| finish(app, number, Value::Null));
                }
            }
            Err(why) => self.wrong = Some(line(&why)),
        }
    }

    fn refused(&mut self, cx: &mut Cx, answer: &forge_protocol::wire::Failure) {
        self.busy = false;
        self.wrong = Some(line(&answer.message));
        let number = self.number;
        if let Some((_, title, yes)) = self.anyway.filter(|(code, ..)| *code == answer.code) {
            let choices = vec![Choice::new(t("not-now")), Choice::new(t(yes))];
            cx.open(Menu::new(t(title), choices, move |app, i| {
                if i == 1 {
                    force(app, number);
                }
            }));
            return;
        }
        if answer.code != "stale" || self.firm {
            return;
        }
        let mut choices = vec![
            Choice::new(t("stale.go-on")),
            Choice::new(t("stale.mine")).note(t("stale.mine.note")),
        ];
        if self.theirs.is_some() {
            choices.push(Choice::new(t("stale.theirs")).note(t("stale.theirs.note")));
        }
        cx.open(Menu::new(t("stale.title"), choices, move |app, i| {
            let theirs = app.layer::<Form>(number).and_then(|f| f.theirs.clone());
            match (i, theirs) {
                (1, _) => force(app, number),
                (2, Some(theirs)) => theirs(&mut app.cx, number),
                _ => {}
            }
        }));
    }

    fn step(&mut self, down: bool) {
        let n = self.fields.len();
        self.at = if down { (self.at + 1) % n } else { (self.at + n - 1) % n };
    }

    fn pick(&mut self, cx: &mut Cx) {
        let (number, i) = (self.number, self.at);
        if let Kind::Choice { all, at } = &self.fields[i].kind {
            let one = |(j, (_, name)): (usize, &(String, String))| Choice::new(name.clone()).now(j == *at);
            let choices = all.iter().enumerate().map(one).collect();
            cx.open(Menu::new(self.fields[i].label.clone(), choices, move |app, j| {
                if let Some(f) = app.layer::<Form>(number)
                    && let Kind::Choice { at, .. } = &mut f.fields[i].kind
                {
                    *at = j;
                }
            }));
        }
    }

    /// Lines each field takes.
    fn heights(&self, room: usize) -> Vec<u16> {
        let long = self.fields.iter().filter(|f| f.is_long()).count();
        let lines = self.fields.len() - long;
        let each = room.saturating_sub(lines).checked_div(long).unwrap_or(0).max(4) as u16;
        let one = |f: &Field| if f.is_long() { each } else { 1 };
        self.fields.iter().map(one).collect()
    }
}

fn force(app: &mut App, number: u64) {
    let Some(i) = app.layers.iter().position(|l| l.number() == number) else {
        return;
    };
    let mut layer = app.layers.remove(i);
    let any: &mut dyn std::any::Any = &mut *layer;
    if let Some(form) = any.downcast_mut::<Form>() {
        form.submit(&mut app.cx, true);
    }
    app.layers.insert(i, layer);
}

/// One after the other: the second only when the first is done.
fn ask_next(cx: &mut Cx, number: u64, mut calls: Vec<Call>) {
    let (action, input) = calls.remove(0);
    cx.ask(&action, input, move |app, answer: Answer| match answer {
        Ok(v) if calls.is_empty() => finish(app, number, v),
        Ok(_) => ask_next(&mut app.cx, number, calls),
        Err(e) => match app.layers.iter().position(|l| l.number() == number) {
            Some(i) => {
                let mut layer = app.layers.remove(i);
                let any: &mut dyn std::any::Any = &mut *layer;
                if let Some(form) = any.downcast_mut::<Form>() {
                    form.refused(&mut app.cx, &e);
                }
                app.layers.insert(i, layer);
            }
            None => app.cx.fail(&e),
        },
    });
}

fn finish(app: &mut App, number: u64, v: Value) {
    let Some(i) = app.layers.iter().position(|l| l.number() == number) else {
        return; // it was closed meanwhile
    };
    let mut layer = app.layers.remove(i);
    let any: &mut dyn std::any::Any = &mut *layer;
    if let Some(form) = any.downcast_mut::<Form>()
        && let Some(then) = form.then.take()
    {
        then(app, form, v);
    }
}

impl Layer for Form {
    fn draw(&mut self, f: &mut Frame, area: Rect, _cx: &Cx) {
        let has_long = self.fields.iter().any(Field::is_long);
        let label = self
            .fields
            .iter()
            .map(|f| width(&f.label))
            .max()
            .unwrap_or(0)
            .clamp(4, 18);
        let w = area.width.min(if has_long { 96 } else { 76 });
        let about = wrap(&self.fields[self.at].about, w.saturating_sub(5) as usize);
        let about: Vec<_> = about.into_iter().take(2).collect();
        let wrong = self.wrong.as_deref().map(|x| wrap(x, w.saturating_sub(5) as usize));
        let wrong: Vec<_> = wrong.into_iter().flatten().take(4).collect();
        let foot = 1 + 2 + wrong.len() as u16;
        let want = if has_long {
            area.height
        } else {
            self.fields.len() as u16 + foot + 2
        };
        let inside = frame(f, area, (w, want), &self.title);
        let room = inside.height.saturating_sub(foot);
        let heights = self.heights(room as usize);
        // the field that is being filled is always whole
        let sum = |from: usize, to: usize| heights[from..=to].iter().sum::<u16>();
        self.top = self.top.min(self.at);
        while self.top < self.at && sum(self.top, self.at) > room {
            self.top += 1;
        }
        let mut y = inside.y;
        let (at, top) = (self.at, self.top);
        for (i, field) in self.fields.iter_mut().enumerate() {
            field.place = Rect::default();
            let h = heights[i].min((inside.y + room).saturating_sub(y));
            if i < top || h == 0 {
                continue;
            }
            let on = i == at;
            let style = if on { theme::title() } else { theme::dim() };
            let place = Rect::new(inside.x, y, inside.width, h);
            y += h;
            field.place = place;
            let name = Line::from(vec![
                span(if on { "▌" } else { " " }, theme::accent()),
                match field.is_long() {
                    true => span(field.label.clone(), style), // it has the line for itself
                    false => span(pad(&field.label, label), style),
                },
            ]);
            f.render_widget(name, Rect { height: 1, ..place });
            let x = place.x + label as u16 + 3;
            let beside = Rect::new(x, place.y, place.right().saturating_sub(x), 1);
            match &mut field.kind {
                Kind::Line(w) => {
                    w.draw(f, beside, theme::plain(), on);
                    f.buffer_mut()
                        .set_style(beside, line_style(on).fg(ratatui::style::Color::Reset));
                }
                Kind::Secret(w) => {
                    f.render_widget(span("•".repeat(w.text().chars().count()), theme::plain()), beside);
                    if on {
                        let n = (w.text().chars().count() as u16).min(beside.width.saturating_sub(1));
                        f.set_cursor_position((beside.x + n, beside.y));
                    }
                    f.buffer_mut().set_style(beside, line_style(on));
                }
                Kind::Long(w) => {
                    let text = Rect::new(
                        place.x + 2,
                        place.y + 1,
                        place.width.saturating_sub(2),
                        h.saturating_sub(1),
                    );
                    for y in text.y..text.bottom() {
                        let mark = span("│", if on { theme::accent() } else { theme::dim() });
                        f.render_widget(mark, Rect::new(place.x, y, 1, 1));
                    }
                    w.draw(f, text, theme::plain(), on);
                }
                Kind::Choice { all, at } => {
                    let name = all.get(*at).map(|(_, n)| line(n)).unwrap_or_default();
                    let arrows = if on { theme::accent() } else { theme::dim() };
                    let spans = [span("‹ ", arrows), span(name, theme::plain())];
                    let mut spans = fit(&spans, beside.width.saturating_sub(2) as usize);
                    spans.push(span(" ›", arrows));
                    f.render_widget(Line::from(spans), beside);
                }
            }
        }
        let mut y = inside.bottom().saturating_sub(foot - 1);
        let put = |f: &mut Frame, y: u16, s| f.render_widget(s, Rect::new(inside.x + 1, y, inside.width - 1, 1));
        for l in wrong {
            put(f, y, span(l, theme::bad()));
            y += 1;
        }
        for l in about {
            put(f, y, span(l, theme::dim()));
            y += 1;
        }
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> Flow {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let last = self.at + 1 == self.fields.len();
        match key.code {
            KeyCode::Esc if self.is_dirty() => {
                let number = self.number;
                let choices = vec![Choice::new(t("lose.stay")), Choice::new(t("lose.close"))];
                cx.open(Menu::new(t("lose.title"), choices, move |app, i| {
                    if i == 1 {
                        app.close(number);
                    }
                }));
                return Flow::Stay;
            }
            KeyCode::Esc => return Flow::Close,
            KeyCode::Char('s') if ctrl => self.submit(cx, false),
            KeyCode::Enter if ctrl => self.submit(cx, false),
            KeyCode::Tab => self.step(true),
            KeyCode::BackTab => self.step(false),
            KeyCode::Char('e') if ctrl => {
                let (number, name) = (self.number, self.fields[self.at].name.clone());
                if let Kind::Long(w) = &self.fields[self.at].kind {
                    cx.edit(w.text(), move |app, text| {
                        let form = app.layer::<Form>(number);
                        let field = form.and_then(|f| f.fields.iter_mut().find(|f| f.name == name));
                        if let Some(Kind::Long(w)) = field.map(|f| &mut f.kind) {
                            w.put(&text);
                        }
                    });
                }
            }
            _ => {
                match &mut self.fields[self.at].kind {
                    Kind::Choice { all, at } => match key.code {
                        KeyCode::Left => *at = (*at + all.len() - 1) % all.len().max(1),
                        KeyCode::Right => *at = (*at + 1) % all.len().max(1),
                        KeyCode::Enter | KeyCode::Char(' ') => self.pick(cx),
                        KeyCode::Down | KeyCode::Char('j') => self.step(true),
                        KeyCode::Up | KeyCode::Char('k') => self.step(false),
                        _ => {}
                    },
                    // a form of one line is sent by Enter
                    Kind::Line(_) | Kind::Secret(_) if key.code == KeyCode::Enter => {
                        if last {
                            self.submit(cx, false);
                        } else {
                            self.step(true);
                        }
                    }
                    Kind::Line(w) | Kind::Long(w) | Kind::Secret(w) => {
                        let used = w.key(key);
                        // past the first line and the last of a text there are the other fields
                        match key.code {
                            KeyCode::Down if !used => self.step(true),
                            KeyCode::Up if !used => self.step(false),
                            _ => {}
                        }
                    }
                }
            }
        }
        Flow::Stay
    }

    fn paste(&mut self, _cx: &mut Cx, text: &str) {
        if let Kind::Line(w) | Kind::Long(w) | Kind::Secret(w) = &mut self.fields[self.at].kind {
            w.insert(text);
        }
    }

    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        let (x, y) = (mouse.column, mouse.row);
        match mouse.kind {
            MouseEventKind::ScrollDown | MouseEventKind::ScrollUp => {
                if let Kind::Long(w) = &mut self.fields[self.at].kind {
                    w.wheel(mouse.kind == MouseEventKind::ScrollDown);
                }
            }
            _ => {
                let Some(i) = self.fields.iter().position(|f| f.place.contains((x, y).into())) else {
                    return Flow::Stay;
                };
                self.at = i;
                match &mut self.fields[i].kind {
                    Kind::Line(w) | Kind::Long(w) | Kind::Secret(w) => {
                        w.click(x, y);
                    }
                    Kind::Choice { .. } => self.pick(cx),
                }
            }
        }
        Flow::Stay
    }

    fn hints(&self) -> Vec<Hint> {
        let mut out: Vec<Hint> = if self.fields.len() == 1 && !self.fields[0].is_long() {
            vec![("Enter", "key.save"), ("Esc", "key.cancel")]
        } else {
            vec![("Ctrl+S", "key.save"), ("Tab", "key.next"), ("Esc", "key.cancel")]
        };
        if self.fields[self.at].is_long() {
            out.push(("Ctrl+E", "key.editor"));
            out.push(("Alt+U", "key.undo"));
        }
        out
    }
    fn is_dirty(&self) -> bool {
        self.fields
            .iter()
            .any(|f| f.is_changed() && !matches!(f.kind, Kind::Choice { .. }))
    }
    fn number(&self) -> u64 {
        self.number
    }
}
