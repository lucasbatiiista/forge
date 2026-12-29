//! What opens to be chosen or read: a menu, a list of marks, a text.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect};

use super::{
    App, Cx, Flow, Hint, Layer, Then, frame,
    rows::{Click, Row, Rows, span},
    theme,
    writing::{Writing, line_style},
};
use crate::{lang::t, text::width};

/// The number of the question before leaving: there is one at most.
pub const LAST_WORD: u64 = 1;

pub struct Choice {
    pub name: String,
    pub note: String,
    /// The one there is now.
    pub now: bool,
}

impl Choice {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            note: String::new(),
            now: false,
        }
    }
    pub fn note(mut self, note: impl Into<String>) -> Self {
        self.note = note.into();
        self
    }
    pub fn now(mut self, now: bool) -> Self {
        self.now = now;
        self
    }
}

pub struct Menu {
    title: String,
    choices: Vec<Choice>,
    then: Option<Then<usize>>,
    filter: Option<Writing>,
    rows: Rows,
    number: u64,
}

impl Menu {
    pub fn new(title: impl Into<String>, choices: Vec<Choice>, then: impl FnOnce(&mut App, usize) + 'static) -> Self {
        let mut rows = Rows::default();
        rows.choose(choices.iter().position(|c| c.now).unwrap_or(0).to_string());
        Self {
            title: title.into(),
            // a few are seen at a glance
            filter: (choices.len() > 10).then(|| Writing::new("", true)),
            choices,
            then: Some(Box::new(then)),
            rows,
            number: 0,
        }
    }
    pub fn last_word(mut self) -> Self {
        self.number = LAST_WORD;
        self
    }

    fn shown(&self) -> Vec<Row> {
        let typed = self
            .filter
            .as_ref()
            .map(|f| f.text().to_lowercase())
            .unwrap_or_default();
        let words: Vec<&str> = typed.split_whitespace().collect();
        let fits = |c: &Choice| {
            let text = format!("{} {}", c.name, c.note).to_lowercase();
            words.iter().all(|w| text.contains(w))
        };
        let any_now = self.choices.iter().any(|c| c.now);
        let mut all: Vec<_> = self.choices.iter().enumerate().filter(|(_, c)| fits(c)).collect();
        // what is called as it was typed goes first
        let typed = typed.trim();
        if !typed.is_empty() {
            all.sort_by_key(|(_, c)| {
                let (name, note) = (c.name.to_lowercase(), c.note.to_lowercase());
                (
                    name != typed && note != typed,
                    !name.starts_with(typed) && !note.starts_with(typed),
                )
            });
        }
        let one = |(i, c): (usize, &Choice)| {
            let mark = match (any_now, c.now) {
                (false, _) => "",
                (_, true) => "✓ ",
                _ => "  ",
            };
            let name = vec![span(mark, theme::accent()), span(c.name.clone(), theme::plain())];
            Row::item(i.to_string(), name).right(vec![span(c.note.clone(), theme::dim())])
        };
        all.into_iter().map(one).collect()
    }

    fn chosen(&mut self, cx: &mut Cx) -> Flow {
        let Some(i) = self.rows.on.as_ref().and_then(|k| k.parse::<usize>().ok()) else {
            return Flow::Stay;
        };
        if let Some(then) = self.then.take() {
            cx.later(move |app| then(app, i));
        }
        Flow::Close
    }
}

impl Layer for Menu {
    fn draw(&mut self, f: &mut Frame, area: Rect, _cx: &Cx) {
        let rows = self.shown();
        // a note takes half of a row at most
        let wide = |c: &Choice| (width(&c.name) + width(&c.note) + 10).max(width(&c.note) * 2 + 8);
        let w = self
            .choices
            .iter()
            .map(wide)
            .max()
            .unwrap_or(0)
            .max(width(&self.title) + 8);
        let extra = if self.filter.is_some() { 2 } else { 0 };
        let h = self.choices.len().min(18) as u16 + 2 + extra;
        let mut inside = frame(f, area, (w.clamp(34, 90) as u16, h), &self.title);
        if let Some(filter) = &mut self.filter {
            f.render_widget(span("/ ", theme::accent()), Rect { height: 1, ..inside });
            let line = Rect::new(inside.x + 2, inside.y, inside.width.saturating_sub(2), 1);
            filter.draw(f, line, theme::plain(), true);
            f.buffer_mut().set_style(line, line_style(true));
            inside = Rect::new(inside.x, inside.y + 2, inside.width, inside.height.saturating_sub(2));
        }
        if rows.is_empty() {
            f.render_widget(span(t("empty"), theme::dim()), inside);
        }
        self.rows.draw(f, inside, &rows, true);
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> Flow {
        match key.code {
            KeyCode::Esc => return Flow::Close,
            KeyCode::Enter => return self.chosen(cx),
            KeyCode::Char('q') if self.filter.is_none() => return Flow::Close,
            KeyCode::Char('j' | 'n') if key.modifiers == KeyModifiers::CONTROL => {
                self.rows.key(&KeyEvent::from(KeyCode::Down));
            }
            KeyCode::Char('p') if key.modifiers == KeyModifiers::CONTROL => {
                self.rows.key(&KeyEvent::from(KeyCode::Up));
            }
            // the letters are for the filter
            KeyCode::Up | KeyCode::Down | KeyCode::PageUp | KeyCode::PageDown => {
                self.rows.key(key);
            }
            _ => match &mut self.filter {
                Some(filter) => {
                    let before = filter.text();
                    filter.key(key);
                    if filter.text() != before {
                        self.rows.restart();
                    }
                }
                None => {
                    self.rows.key(key);
                }
            },
        }
        Flow::Stay
    }

    fn paste(&mut self, _cx: &mut Cx, text: &str) {
        if let Some(filter) = &mut self.filter {
            filter.insert(text);
            self.rows.restart();
        }
    }

    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => {
                if !matches!(self.rows.click(mouse.column, mouse.row), Click::Nothing) {
                    return self.chosen(cx);
                }
            }
        }
        Flow::Stay
    }

    fn hints(&self) -> Vec<Hint> {
        vec![("↑↓", "key.move"), ("Enter", "key.choose"), ("Esc", "key.close")]
    }
    fn number(&self) -> u64 {
        self.number
    }
}

/// One thing that can be on or off, under a heading.
pub struct Mark {
    pub group: &'static str,
    pub name: String,
    pub on: bool,
}

type Told = Box<dyn Fn(&mut App, &[bool])>;

/// Several marks. Each change is told at once: what is behind shows it.
pub struct Checks {
    title: String,
    marks: Vec<Mark>,
    then: Told,
    rows: Rows,
    number: u64,
}

impl Checks {
    pub fn new(cx: &mut Cx, title: &str, marks: Vec<Mark>, then: impl Fn(&mut App, &[bool]) + 'static) -> Self {
        Self {
            title: title.into(),
            marks,
            then: Box::new(then),
            rows: Rows::default(),
            number: cx.number(),
        }
    }
    fn shown(&self) -> Vec<Row> {
        let mut out = Vec::new();
        let mut group = "";
        for (i, m) in self.marks.iter().enumerate() {
            if m.group != group {
                if i > 0 {
                    out.push(Row::blank());
                }
                out.push(Row::head(m.group, None));
                group = m.group;
            }
            let mark = if m.on {
                span("[x] ", theme::accent())
            } else {
                span("[ ] ", theme::dim())
            };
            out.push(Row::item(
                i.to_string(),
                vec![mark, span(m.name.clone(), theme::plain())],
            ));
        }
        out
    }
    fn tell(&self, cx: &mut Cx) {
        let (number, all): (u64, Vec<bool>) = (self.number, self.marks.iter().map(|m| m.on).collect());
        cx.later(move |app| {
            // it is not in the list of layers while it says it: taken out for the call, put back after
            let Some(i) = app.layers.iter().position(|l| l.number() == number) else {
                return;
            };
            let layer = app.layers.remove(i);
            let any: &dyn std::any::Any = &*layer;
            if let Some(me) = any.downcast_ref::<Self>() {
                (me.then)(app, &all);
            }
            app.layers.insert(i.min(app.layers.len()), layer);
        });
    }
    fn switch(&mut self, cx: &mut Cx) {
        let at = self.rows.on.as_ref().and_then(|k| k.parse::<usize>().ok());
        if let Some(m) = at.and_then(|i| self.marks.get_mut(i)) {
            m.on = !m.on;
            self.tell(cx);
        }
    }
}

impl Layer for Checks {
    fn draw(&mut self, f: &mut Frame, area: Rect, _cx: &Cx) {
        let rows = self.shown();
        let inside = frame(f, area, (44, rows.len() as u16 + 2), &self.title);
        self.rows.draw(f, inside, &rows, true);
    }
    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> Flow {
        match key.code {
            KeyCode::Esc | KeyCode::Enter | KeyCode::Char('q' | 'f') => return Flow::Close,
            KeyCode::Char(' ' | 'x') => self.switch(cx),
            KeyCode::Char('c') => {
                for m in &mut self.marks {
                    m.on = false;
                }
                self.tell(cx);
            }
            _ => {
                self.rows.key(key);
            }
        }
        Flow::Stay
    }
    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => {
                if !matches!(self.rows.click(mouse.column, mouse.row), Click::Nothing) {
                    self.switch(cx);
                }
            }
        }
        Flow::Stay
    }
    fn hints(&self) -> Vec<Hint> {
        vec![("Space", "key.mark"), ("c", "key.clear"), ("Esc", "key.close")]
    }
    fn number(&self) -> u64 {
        self.number
    }
}

/// A text to read.
pub struct Reader {
    title: String,
    text: Vec<Row>,
    rows: Rows,
}

impl Reader {
    pub fn new(title: impl Into<String>, text: Vec<Row>) -> Self {
        Self {
            title: title.into(),
            text,
            rows: Rows::default(),
        }
    }
}

impl Layer for Reader {
    fn draw(&mut self, f: &mut Frame, area: Rect, _cx: &Cx) {
        let wide = |r: &Row| r.left.iter().map(|s| width(&s.content)).sum::<usize>();
        let w = self
            .text
            .iter()
            .map(wide)
            .max()
            .unwrap_or(0)
            .max(width(&self.title) + 4)
            + 6;
        let size = (w.clamp(40, 116) as u16, self.text.len() as u16 + 2);
        let inside = frame(f, area, size, &self.title);
        self.rows.draw(f, inside, &self.text, true);
    }
    fn key(&mut self, _cx: &mut Cx, key: &KeyEvent) -> Flow {
        if self.rows.key(key) {
            return Flow::Stay;
        }
        match key.code {
            KeyCode::Esc | KeyCode::Enter | KeyCode::Char('q' | '?') => Flow::Close,
            _ => Flow::Stay,
        }
    }
    fn mouse(&mut self, _cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => {}
        }
        Flow::Stay
    }
    fn hints(&self) -> Vec<Hint> {
        vec![("↑↓", "key.scroll"), ("Esc", "key.close")]
    }
}
