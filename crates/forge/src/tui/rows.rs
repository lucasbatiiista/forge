//! A list that scrolls: lines, some of which can be chosen. Every screen is made of these. The choice is kept by what it
//! is, not by where it is: a change made elsewhere does not move it.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::{
    Frame,
    layout::Rect,
    text::{Line, Span},
};

use super::theme;
use crate::text::{cut, width};

#[derive(Debug, Clone, Default)]
pub struct Row {
    pub left: Vec<Span<'static>>,
    pub right: Vec<Span<'static>>,
    /// What it is; none: it cannot be chosen.
    pub key: Option<String>,
}

pub fn span(text: impl Into<String>, style: ratatui::style::Style) -> Span<'static> {
    Span::styled(text.into(), style)
}

impl Row {
    pub fn blank() -> Self {
        Self::default()
    }
    pub fn text(left: Vec<Span<'static>>) -> Self {
        Self {
            left,
            ..Self::default()
        }
    }
    pub fn head(text: impl Into<String>, count: Option<usize>) -> Self {
        let mut left = vec![span(text, theme::bold())];
        left.extend(count.map(|n| span(format!(" {n}"), theme::dim())));
        Self::text(left)
    }
    pub fn note(text: impl Into<String>) -> Self {
        Self::text(vec![span(text, theme::dim())])
    }
    pub fn item(key: impl Into<String>, left: Vec<Span<'static>>) -> Self {
        Self {
            left,
            right: Vec::new(),
            key: Some(key.into()),
        }
    }
    pub fn right(mut self, right: Vec<Span<'static>>) -> Self {
        self.right = right;
        self
    }
}

impl From<Line<'static>> for Row {
    fn from(l: Line<'static>) -> Self {
        Self::text(l.spans)
    }
}

impl From<&str> for Row {
    fn from(text: &str) -> Self {
        Self::text(vec![Span::raw(text.replace('\t', "    "))])
    }
}

fn size(spans: &[Span]) -> usize {
    spans.iter().map(|s| width(&s.content)).sum()
}

/// What fits in `max` columns.
pub fn fit(spans: &[Span<'static>], max: usize) -> Vec<Span<'static>> {
    let mut left = max;
    let mut out = Vec::new();
    for s in spans {
        let w = width(&s.content);
        if w <= left {
            left -= w;
            out.push(s.clone());
        } else {
            // the "…" stays with the last text that shows
            out.push(Span::styled(cut(&s.content, left), s.style));
            break;
        }
    }
    out
}

#[derive(Debug, Default)]
pub struct Rows {
    pub on: Option<String>,
    top: usize,
    keys: Vec<Option<String>>,
    /// Where the chosen one was.
    last: usize,
    area: Rect,
    moved: bool,
    /// The chosen one was on the screen.
    seen: bool,
    /// It grows at its end, which stays in view until the user goes up.
    stick: Option<bool>,
}

pub enum Click {
    Nothing,
    Chose,
    /// The one already chosen: as Enter.
    Again,
}

impl Rows {
    pub fn choose(&mut self, key: impl Into<String>) {
        self.on = Some(key.into());
        self.moved = true;
    }
    /// For what grows at its end, like a conversation.
    pub fn at_the_end() -> Self {
        Self {
            stick: Some(true),
            ..Self::default()
        }
    }
    /// The one chosen is on the screen: what Enter does can be seen.
    pub fn sees_choice(&self) -> bool {
        self.on.is_some() && (self.top..self.top + self.height()).contains(&self.last)
    }
    /// Another content: from its start.
    pub fn restart(&mut self) {
        *self = Self {
            area: self.area,
            stick: self.stick.map(|_| true),
            ..Self::default()
        };
    }

    fn height(&self) -> usize {
        self.area.height.max(1) as usize
    }
    fn end(&self) -> usize {
        self.keys.len().saturating_sub(self.height())
    }

    /// The lines as they are now: the choice follows what it is on, or goes to the nearest.
    fn take(&mut self, rows: &[Row]) {
        self.keys = rows.iter().map(|r| r.key.clone()).collect();
        let at = self
            .on
            .as_ref()
            .and_then(|on| self.keys.iter().position(|k| k.as_ref() == Some(on)));
        let at = at.or_else(|| {
            let chosen = |i: &usize| self.keys[*i].is_some();
            let after = (self.last.min(self.keys.len())..self.keys.len()).find(chosen);
            after.or_else(|| (0..self.last.min(self.keys.len())).rev().find(chosen))
        });
        match at {
            Some(at) => {
                // what comes first is seen when it was at its start
                let first = self.top == 0 && (at < self.height() || !self.seen);
                if !self.moved && self.on.is_some() && !first {
                    self.top = (self.top + at).saturating_sub(self.last); // it stays at the same height of the screen
                }
                self.on = self.keys[at].clone();
                self.last = at;
            }
            None => self.on = None,
        }
        if self.moved && at.is_some() {
            self.show();
        }
        self.moved = false;
        self.seen = self.sees_choice();
        self.top = if self.stick == Some(true) {
            self.end()
        } else {
            self.top.min(self.end())
        };
    }

    /// Brings the chosen one into view, with its heading when it is the first of all.
    fn show(&mut self) {
        let first = self.keys.iter().position(Option::is_some) == Some(self.last);
        if first && self.last < self.height() {
            self.top = 0;
        } else if self.last < self.top {
            self.top = self.last.saturating_sub(1);
        } else if self.last >= self.top + self.height() {
            self.top = self.last + 1 - self.height();
        }
    }

    pub fn draw(&mut self, f: &mut Frame, area: Rect, rows: &[Row], focused: bool) {
        self.area = area;
        self.take(rows);
        if area.width < 4 || area.height == 0 {
            return;
        }
        let room = area.width as usize - 2; // a mark before, the place in the list after
        for (y, row) in rows.iter().skip(self.top).take(self.height()).enumerate() {
            let place = Rect::new(area.x, area.y + y as u16, area.width - 1, 1);
            // half of the line, or what the left leaves
            let rest = room.saturating_sub(size(&row.left) + 2);
            let mut right = fit(&row.right, rest.max(room / 2));
            let taken = size(&right);
            let mut left = fit(&row.left, room - if taken > 0 { taken + 2 } else { 0 });
            left.insert(0, Span::raw(" "));
            if taken > 0 {
                left.push(Span::raw(" ".repeat(room + 1 - size(&left) - taken)));
                left.append(&mut right);
            }
            let chosen = row.key.is_some() && row.key == self.on;
            if chosen && !focused {
                left[0] = span("▌", theme::accent());
            }
            f.render_widget(Line::from(left), place);
            if chosen && focused {
                f.buffer_mut().set_style(place, theme::selected());
            }
        }
        if rows.len() > self.height() {
            let h = self.height();
            let bar = (h * h / rows.len()).clamp(1, h);
            let from = (h - bar) * self.top / self.end().max(1);
            for y in from..from + bar {
                let place = Rect::new(area.right() - 1, area.y + y as u16, 1, 1);
                f.render_widget(span("▐", theme::dim()), place);
            }
        }
    }

    fn step(&mut self, down: bool) {
        let next = if down {
            (self.last + 1..self.keys.len()).find(|i| self.keys[*i].is_some())
        } else {
            (0..self.last).rev().find(|i| self.keys[*i].is_some())
        };
        // a long text between two things to choose is read before going to the next
        let next = next.filter(|i| {
            if down {
                *i <= self.top + self.height()
            } else {
                i + 2 >= self.top
            }
        });
        match next.filter(|_| self.on.is_some()) {
            Some(i) => {
                self.on = self.keys[i].clone();
                self.last = i;
                self.show();
            }
            None => self.scroll(down, 1),
        }
    }

    pub fn scroll(&mut self, down: bool, by: usize) {
        self.top = if down {
            (self.top + by).min(self.end())
        } else {
            self.top.saturating_sub(by)
        };
        self.stay();
    }
    fn stay(&mut self) {
        self.stick = self.stick.map(|_| self.top >= self.end());
    }

    fn page(&mut self, down: bool) {
        let by = self.height().saturating_sub(1).max(1);
        self.scroll(down, by);
        let want = if down {
            (self.last + by).min(self.keys.len().saturating_sub(1))
        } else {
            self.last.saturating_sub(by)
        };
        let near = |i: &usize| self.keys[*i].is_some();
        let found = if down {
            (0..=want)
                .rev()
                .find(near)
                .filter(|i| *i > self.last)
                .or_else(|| (want..self.keys.len()).find(near))
        } else {
            (want..self.keys.len()).find(near)
        };
        if let Some(i) = found.filter(|_| self.on.is_some()) {
            self.on = self.keys[i].clone();
            self.last = i;
            self.show();
        }
    }

    fn edge(&mut self, end: bool) {
        self.top = if end { self.end() } else { 0 };
        let mut all = (0..self.keys.len()).filter(|i| self.keys[*i].is_some());
        if let Some(i) = if end { all.next_back() } else { all.next() } {
            self.on = self.keys[i].clone();
            self.last = i;
        }
    }

    /// A key that moves in the list.
    pub fn key(&mut self, key: &KeyEvent) -> bool {
        if self.keys.is_empty() {
            return false;
        }
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Down | KeyCode::Char('j') if !ctrl => self.step(true),
            KeyCode::Up | KeyCode::Char('k') if !ctrl => self.step(false),
            KeyCode::PageDown => self.page(true),
            KeyCode::PageUp => self.page(false),
            KeyCode::Char('d') if ctrl => self.page(true),
            KeyCode::Char('u') if ctrl => self.page(false),
            KeyCode::Home | KeyCode::Char('g') if !ctrl => self.edge(false),
            KeyCode::End | KeyCode::Char('G') if !ctrl => self.edge(true),
            _ => return false,
        }
        self.stay();
        true
    }

    pub fn holds(&self, x: u16, y: u16) -> bool {
        self.area.contains((x, y).into())
    }

    pub fn click(&mut self, x: u16, y: u16) -> Click {
        if !self.holds(x, y) {
            return Click::Nothing;
        }
        let at = self.top + (y - self.area.y) as usize;
        match self.keys.get(at) {
            Some(Some(key)) => {
                let again = self.on.as_ref() == Some(key);
                self.on = Some(key.clone());
                self.last = at;
                self.stay();
                if again { Click::Again } else { Click::Chose }
            }
            _ => Click::Nothing,
        }
    }
}

#[cfg(test)]
mod tests {
    use ratatui::{Terminal, backend::TestBackend};

    use super::*;

    fn list(keys: &[&str]) -> Vec<Row> {
        let one = |k: &&str| {
            if k.is_empty() {
                Row::note("text")
            } else {
                Row::item(*k, vec![Span::raw((*k).to_string())])
            }
        };
        keys.iter().map(one).collect()
    }
    fn draw(rows: &mut Rows, all: &[Row], height: u16) {
        let mut t = Terminal::new(TestBackend::new(20, height)).unwrap();
        t.draw(|f| rows.draw(f, f.area(), all, true)).unwrap();
    }
    fn press(rows: &mut Rows, code: KeyCode) {
        assert!(rows.key(&KeyEvent::from(code)));
    }

    #[test]
    fn the_choice_follows_what_it_is_on() {
        let mut r = Rows::default();
        draw(&mut r, &list(&["", "a", "b", "c"]), 10);
        press(&mut r, KeyCode::Down);
        assert_eq!(r.on.as_deref(), Some("b"));
        draw(&mut r, &list(&["", "new", "a", "b", "c"]), 10);
        assert_eq!(r.on.as_deref(), Some("b"));
        draw(&mut r, &list(&["", "a", "c"]), 10); // it is gone: the one in its place
        assert_eq!(r.on.as_deref(), Some("c"));
        draw(&mut r, &[], 10);
        assert_eq!(r.on, None);
    }

    #[test]
    fn a_long_text_is_read_before_the_next_choice() {
        let mut r = Rows::default();
        let all = list(&["a", "", "", "", "", "", "b"]);
        draw(&mut r, &all, 3);
        press(&mut r, KeyCode::Down);
        assert_eq!((r.on.as_deref(), r.top), (Some("a"), 1));
        for _ in 0..3 {
            press(&mut r, KeyCode::Down);
        }
        assert_eq!(r.on.as_deref(), Some("b"));
        press(&mut r, KeyCode::Home);
        assert_eq!((r.on.as_deref(), r.top), (Some("a"), 0));
        press(&mut r, KeyCode::End);
        assert_eq!(r.on.as_deref(), Some("b"));
    }
}
