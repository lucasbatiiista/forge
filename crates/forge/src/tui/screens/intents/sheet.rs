//! What a page of an intent is made of: text that wraps, and rows that do something.

use ratatui::{Frame, layout::Rect, style::Style, text::Span};

use super::decide::Act;
use crate::{
    text::clean,
    tui::{
        markdown,
        rows::{Row, Rows, span},
        theme,
    },
};

pub struct Sheet {
    pub rows: Vec<Row>,
    /// What each row that can be chosen does.
    pub acts: Vec<(String, Act)>,
    pub room: usize,
}

impl Sheet {
    pub fn new(room: usize) -> Self {
        Self {
            rows: Vec::new(),
            acts: Vec::new(),
            room: room.max(20),
        }
    }
    /// Draws it. When what was chosen is not there any more the choice goes to the first thing to do, never to whatever
    /// took its place: Enter would do something else.
    pub fn draw(&self, f: &mut Frame, area: Rect, rows: &mut Rows, focused: bool) {
        if rows
            .on
            .as_ref()
            .is_some_and(|on| !self.acts.iter().any(|(k, _)| k == on))
        {
            rows.restart();
        }
        rows.draw(f, area, &self.rows, focused);
    }
    pub fn blank(&mut self) {
        if self.rows.last().is_some_and(|r| !r.left.is_empty()) {
            self.rows.push(Row::blank());
        }
    }
    /// A title, with room above it.
    pub fn head(&mut self, text: impl Into<String>) {
        self.blank();
        self.rows.push(Row::head(text, None));
    }
    pub fn spans(&mut self, spans: Vec<Span<'static>>, next: &str) {
        let mut lines = Vec::new();
        markdown::wrapped(spans, self.room, "", next, &mut lines);
        self.rows.extend(lines.into_iter().map(Row::from));
    }
    /// Text of anyone: agents write it too. Its lines are kept.
    pub fn say(&mut self, text: &str, style: Style) {
        for l in clean(text).trim_end().lines() {
            if l.trim().is_empty() {
                self.blank();
            } else {
                self.spans(vec![span(l.replace('\t', "    "), style)], "");
            }
        }
    }
    pub fn note(&mut self, text: &str) {
        self.say(text, theme::dim());
    }
    pub fn markdown(&mut self, text: &str) {
        let lines = markdown::lines(&clean(text), self.room);
        self.rows.extend(lines.into_iter().map(Row::from));
    }
    /// What a program printed: its last lines, each cut where the page ends.
    pub fn output(&mut self, text: &str, most: usize) {
        let text = clean(text);
        let all: Vec<&str> = text.trim_end().lines().collect();
        for l in &all[all.len().saturating_sub(most)..] {
            self.rows.push(Row::text(vec![span(
                format!("│ {}", l.replace('\t', "    ")),
                theme::dim(),
            )]));
        }
    }

    /// Something to do here, and what it means.
    pub fn act(&mut self, key: &str, name: impl Into<String>, about: &str, act: Act) {
        let left = vec![span("› ", theme::accent()), span(name, theme::bold())];
        self.item(key, left, act);
        if !about.is_empty() {
            let mut lines = Vec::new();
            markdown::wrapped(
                vec![span(clean(about), theme::dim())],
                self.room,
                "  ",
                "  ",
                &mut lines,
            );
            self.rows.extend(lines.into_iter().map(Row::from));
        }
    }
    /// A row that can be chosen. A long one goes on below it.
    pub fn item(&mut self, key: &str, left: Vec<Span<'static>>, act: Act) {
        let mut lines = Vec::new();
        markdown::wrapped(left, self.room, "", "  ", &mut lines);
        let mut lines = lines.into_iter().map(Row::from);
        if let Some(first) = lines.next() {
            self.rows.push(Row::item(key, first.left));
            self.rows.extend(lines);
            self.acts.push((key.into(), act));
        }
    }
    pub fn right(&mut self, right: Vec<Span<'static>>) {
        if let Some(r) = self.rows.last_mut() {
            r.right = right;
        }
    }
}
