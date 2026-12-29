//! The place where text is written: one line, or many that wrap. What is there is kept byte for byte: a note opened and
//! saved without a change is the same file.

use std::ops::Range;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::{
    Frame,
    layout::{Position, Rect},
    style::Style,
    text::{Line, Span},
};
use unicode_segmentation::{GraphemeCursor, UnicodeSegmentation};

use super::theme;
use crate::text::width;

const TAB: usize = 4;
const UNDO_MAX: usize = 1000;

type Place = (usize, usize); // line, byte

#[derive(Debug, Clone)]
struct Change {
    at: Place,
    removed: String,
    added: String,
    before: Place,
}

#[derive(Debug)]
pub struct Writing {
    lines: Vec<String>,
    /// Every line ends as Windows ends them.
    crlf: bool,
    single: bool,
    at: Place,
    /// The column that going up and down keeps.
    want: Option<usize>,
    undo: Vec<Change>,
    redo: Vec<Change>,
    /// The next letter joins the last change.
    joins: bool,
    /// Where each piece of a line that wraps starts.
    wraps: Vec<Vec<usize>>,
    size: usize,
    /// The first piece that shows; in one line, the first column.
    top: usize,
    area: Rect,
}

/// As it shows: a tab goes to its next stop, and what would command the terminal is a dot.
fn shown(g: &str, column: usize) -> (String, usize) {
    if g == "\t" {
        let n = TAB - column % TAB;
        return (" ".repeat(n), n);
    }
    let hidden = |c: char| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    if g.chars().any(hidden) {
        return ("·".into(), 1);
    }
    (g.into(), width(g))
}

fn pieces(line: &str, size: usize) -> Vec<usize> {
    let mut starts = vec![0];
    let (mut start, mut column, mut space) = (0, 0, None);
    for (i, g) in line.grapheme_indices(true) {
        let mut w = shown(g, column).1;
        // the space at the end of a piece may go past it
        if column + w > size && !g.starts_with(char::is_whitespace) {
            let cut = space.filter(|s| *s > start).unwrap_or(i);
            if cut > start {
                starts.push(cut);
                start = cut;
                column = columns(&line[cut..i]);
                w = shown(g, column).1;
                space = None;
            }
        }
        column += w;
        if g.starts_with(char::is_whitespace) {
            space = Some(i + g.len());
        }
    }
    starts
}

fn columns(s: &str) -> usize {
    s.graphemes(true).fold(0, |n, g| n + shown(g, n).1)
}

/// The byte at a column of a piece.
fn byte_at(s: &str, column: usize) -> usize {
    let mut n = 0;
    for (i, g) in s.grapheme_indices(true) {
        let w = shown(g, n).1;
        if n + w > column {
            return i;
        }
        n += w;
    }
    s.len()
}

impl Writing {
    pub fn new(text: &str, single: bool) -> Self {
        let mut w = Self {
            lines: Vec::new(),
            crlf: false,
            single,
            at: (0, 0),
            want: None,
            undo: Vec::new(),
            redo: Vec::new(),
            joins: false,
            wraps: Vec::new(),
            size: 80,
            top: 0,
            area: Rect::default(),
        };
        w.load(text);
        if single {
            w.at = (0, w.lines[0].len());
        }
        w
    }

    fn load(&mut self, text: &str) {
        let breaks = text.matches('\n').count();
        self.crlf = breaks > 0 && text.matches("\r\n").count() == breaks;
        let sep = if self.crlf { "\r\n" } else { "\n" };
        self.lines = if self.single {
            vec![text.replace(['\r', '\n'], " ")]
        } else {
            text.split(sep).map(str::to_string).collect()
        };
        self.wrap_all();
    }

    pub fn text(&self) -> String {
        self.lines.join(if self.crlf { "\r\n" } else { "\n" })
    }
    pub fn is_empty(&self) -> bool {
        self.lines.len() == 1 && self.lines[0].is_empty()
    }
    pub fn lines(&self) -> usize {
        self.wraps.iter().map(Vec::len).sum()
    }

    /// Another text in place of all of it, as one change that can be undone.
    pub fn put(&mut self, text: &str) {
        let end = self.end();
        let text = if self.single {
            text.replace(['\r', '\n'], " ")
        } else {
            text.replace("\r\n", "\n")
        };
        self.change((0, 0), end, &text);
        self.at = (0, 0);
        self.joins = false;
    }

    fn wrap_all(&mut self) {
        self.wraps = if self.single {
            vec![vec![0]]
        } else {
            self.lines.iter().map(|l| pieces(l, self.size)).collect()
        };
    }
    fn end(&self) -> Place {
        let last = self.lines.len() - 1;
        (last, self.lines[last].len())
    }

    fn between(&self, from: Place, to: Place) -> String {
        if from.0 == to.0 {
            return self.lines[from.0][from.1..to.1].into();
        }
        let mut out = self.lines[from.0][from.1..].to_string();
        for l in &self.lines[from.0 + 1..to.0] {
            out.push('\n');
            out += l;
        }
        out.push('\n');
        out + &self.lines[to.0][..to.1]
    }

    /// The only way the text changes. The cursor goes to the end of what came in.
    fn replace(&mut self, from: Place, to: Place, text: &str) {
        let tail = self.lines[to.0][to.1..].to_string();
        let mut new: Vec<String> = text.split('\n').map(str::to_string).collect();
        new[0].insert_str(0, &self.lines[from.0][..from.1]);
        let last = new.len() - 1;
        self.at = (from.0 + last, new[last].len());
        new[last] += &tail;
        let wraps: Vec<Vec<usize>> = if self.single {
            vec![vec![0]]
        } else {
            new.iter().map(|l| pieces(l, self.size)).collect()
        };
        self.lines.splice(from.0..=to.0, new);
        self.wraps.splice(from.0..=to.0, wraps);
        self.want = None;
    }

    fn change(&mut self, from: Place, to: Place, text: &str) {
        let removed = self.between(from, to);
        if removed.is_empty() && text.is_empty() {
            return;
        }
        let before = self.at;
        self.replace(from, to, text);
        self.redo.clear();
        let letter = text.graphemes(true).count() == 1 && text != "\n" && removed.is_empty();
        let joined = self.joins && letter && before == from;
        match self.undo.last_mut().filter(|_| joined) {
            Some(last) => last.added += text,
            None => self.undo.push(Change {
                at: from,
                removed,
                added: text.into(),
                before,
            }),
        }
        if self.undo.len() > UNDO_MAX {
            self.undo.remove(0);
        }
        // a word at a time
        self.joins = letter && !text.starts_with(char::is_whitespace);
    }

    fn after(at: Place, text: &str) -> Place {
        match text.rsplit_once('\n') {
            Some((before, last)) => (at.0 + before.matches('\n').count() + 1, last.len()),
            None => (at.0, at.1 + text.len()),
        }
    }
    fn go_back(&mut self) {
        if let Some(c) = self.undo.pop() {
            self.replace(c.at, Self::after(c.at, &c.added), &c.removed);
            self.at = c.before;
            self.redo.push(c);
        }
        self.joins = false;
    }
    fn go_again(&mut self) {
        if let Some(c) = self.redo.pop() {
            self.replace(c.at, Self::after(c.at, &c.removed), &c.added);
            self.undo.push(c);
        }
        self.joins = false;
    }

    pub fn insert(&mut self, text: &str) {
        let text = text.replace("\r\n", "\n").replace('\r', "\n");
        let text = if self.single {
            text.trim_end().replace('\n', " ")
        } else {
            text
        };
        self.change(self.at, self.at, &text);
    }

    fn before(&self, (row, col): Place) -> Place {
        if col == 0 {
            return if row == 0 {
                (0, 0)
            } else {
                (row - 1, self.lines[row - 1].len())
            };
        }
        let line = &self.lines[row];
        let back = GraphemeCursor::new(col, line.len(), true).prev_boundary(line, 0);
        (row, back.ok().flatten().unwrap_or(0))
    }
    fn next(&self, (row, col): Place) -> Place {
        let line = &self.lines[row];
        if col == line.len() {
            return if row + 1 < self.lines.len() {
                (row + 1, 0)
            } else {
                (row, col)
            };
        }
        let on = GraphemeCursor::new(col, line.len(), true).next_boundary(line, 0);
        (row, on.ok().flatten().unwrap_or(line.len()))
    }
    fn word(&self, back: bool) -> Place {
        let (row, col) = self.at;
        let line = &self.lines[row];
        if back {
            if col == 0 {
                return self.before(self.at);
            }
            let word = line[..col].unicode_word_indices().next_back();
            (row, word.map_or(0, |(i, _)| i))
        } else {
            if col == line.len() {
                return self.next(self.at);
            }
            let word = line[col..].unicode_word_indices().next();
            (row, word.map_or(line.len(), |(i, w)| col + i + w.len()))
        }
    }

    // ---------- on the screen ----------

    /// The piece of its line the cursor is in.
    fn piece(&self) -> usize {
        let starts = &self.wraps[self.at.0];
        starts.partition_point(|s| *s <= self.at.1).max(1) - 1
    }
    fn range(&self, row: usize, piece: usize) -> Range<usize> {
        let starts = &self.wraps[row];
        starts[piece]..starts.get(piece + 1).copied().unwrap_or(self.lines[row].len())
    }
    fn above(&self, row: usize) -> usize {
        self.wraps[..row].iter().map(Vec::len).sum()
    }
    /// The line and the piece at a height of the whole text.
    fn at_height(&self, mut y: usize) -> (usize, usize) {
        for (row, starts) in self.wraps.iter().enumerate() {
            if y < starts.len() {
                return (row, y);
            }
            y -= starts.len();
        }
        let last = self.wraps.len() - 1;
        (last, self.wraps[last].len() - 1)
    }
    fn column(&self) -> usize {
        let r = self.range(self.at.0, self.piece());
        columns(&self.lines[self.at.0][r.start..self.at.1])
    }
    /// To a height, at the column it had.
    fn go_to(&mut self, y: usize, column: usize) {
        let (row, piece) = self.at_height(y);
        let r = self.range(row, piece);
        let text = &self.lines[row][r.clone()];
        let mut col = r.start + byte_at(text, column);
        // the end of a piece is the start of the next one
        if col == r.end && piece + 1 < self.wraps[row].len() {
            col = self.before((row, col)).1.max(r.start);
        }
        self.at = (row, col);
    }
    fn vertical(&mut self, down: bool, by: usize) -> bool {
        let y = self.above(self.at.0) + self.piece();
        let to = if down {
            (y + by).min(self.lines() - 1)
        } else {
            y.saturating_sub(by)
        };
        if to == y {
            return false;
        }
        let column = self.want.unwrap_or_else(|| self.column());
        self.go_to(to, column);
        self.want = Some(column);
        true
    }

    /// True when the key was for it. Up in the first line and down in the last are not.
    pub fn key(&mut self, key: &KeyEvent) -> bool {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let alt = key.modifiers.contains(KeyModifiers::ALT);
        let moves = |w: &mut Self, to: Place| {
            w.at = to;
            w.want = None;
            w.joins = false;
        };
        match key.code {
            // on some keyboards the right Alt, which writes letters, comes as both
            KeyCode::Char(c) if ctrl == alt => {
                self.change(self.at, self.at, c.encode_utf8(&mut [0; 4]));
            }
            KeyCode::Char('w') if ctrl => self.change(self.word(true), self.at, ""),
            KeyCode::Char('k') if ctrl => {
                let line = (self.at.0, self.lines[self.at.0].len());
                let to = if line == self.at { self.next(self.at) } else { line };
                self.change(self.at, to, "");
            }
            KeyCode::Char('a') if ctrl => moves(self, (self.at.0, 0)),
            KeyCode::Char('u') if alt => self.go_back(),
            KeyCode::Char('r') if alt => self.go_again(),
            KeyCode::Char('_' | '7' | '/') if ctrl => self.go_back(), // the terminals differ on what Ctrl+_ is
            KeyCode::Char('b') if alt => moves(self, self.word(true)),
            KeyCode::Char('f') if alt => moves(self, self.word(false)),
            KeyCode::Backspace if ctrl || alt => self.change(self.word(true), self.at, ""),
            KeyCode::Char('h') if ctrl => self.change(self.word(true), self.at, ""),
            KeyCode::Delete if ctrl || alt => self.change(self.at, self.word(false), ""),
            KeyCode::Backspace => self.change(self.before(self.at), self.at, ""),
            KeyCode::Delete => self.change(self.at, self.next(self.at), ""),
            KeyCode::Enter if !self.single => self.new_line(),
            KeyCode::Left if ctrl || alt => moves(self, self.word(true)),
            KeyCode::Right if ctrl || alt => moves(self, self.word(false)),
            KeyCode::Left => moves(self, self.before(self.at)),
            KeyCode::Right => moves(self, self.next(self.at)),
            KeyCode::Home if ctrl => moves(self, (0, 0)),
            KeyCode::End if ctrl => moves(self, self.end()),
            KeyCode::Home => moves(self, (self.at.0, self.range(self.at.0, self.piece()).start)),
            KeyCode::End => {
                let (row, piece) = (self.at.0, self.piece());
                let r = self.range(row, piece);
                let wraps = piece + 1 < self.wraps[row].len();
                let to = if wraps { self.before((row, r.end)) } else { (row, r.end) };
                moves(self, to);
            }
            KeyCode::Up if !self.single => return self.vertical(false, 1),
            KeyCode::Down if !self.single => return self.vertical(true, 1),
            KeyCode::PageUp if !self.single => return self.vertical(false, self.area.height.max(2) as usize - 1),
            KeyCode::PageDown if !self.single => return self.vertical(true, self.area.height.max(2) as usize - 1),
            _ => return false,
        }
        true
    }

    /// A list goes on in the next line; Enter in an empty item ends it.
    fn new_line(&mut self) {
        let line = &self.lines[self.at.0];
        let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
        let rest = &line[indent..];
        let marks = ["- [ ] ", "- [x] ", "- [X] ", "- ", "* ", "+ ", "> "];
        let mark = marks.iter().find(|m| rest.starts_with(**m));
        let Some(mark) = mark.filter(|m| self.at.1 >= indent + m.len()) else {
            let indent = line[..indent.min(self.at.1)].to_string();
            self.change(self.at, self.at, &format!("\n{indent}"));
            return;
        };
        if rest.len() == mark.len() {
            let row = self.at.0;
            self.change((row, 0), (row, line.len()), "");
            return;
        }
        let mark = if mark.starts_with("- [") { "- [ ] " } else { mark };
        let next = format!("\n{}{mark}", &line[..indent]);
        self.change(self.at, self.at, &next);
    }

    pub fn click(&mut self, x: u16, y: u16) -> bool {
        if !self.area.contains((x, y).into()) {
            return false;
        }
        let (x, y) = ((x - self.area.x) as usize, (y - self.area.y) as usize);
        if self.single {
            self.at = (0, byte_at(&self.lines[0], self.top + x));
        } else {
            self.go_to(self.top + y, x);
        }
        self.want = None;
        self.joins = false;
        true
    }

    pub fn wheel(&mut self, down: bool) {
        self.vertical(down, 3);
    }

    pub fn draw(&mut self, f: &mut Frame, area: Rect, style: Style, focused: bool) {
        self.area = area;
        if area.width == 0 || area.height == 0 {
            return;
        }
        if self.single {
            return self.draw_one(f, area, style, focused);
        }
        let size = (area.width as usize).saturating_sub(1).max(1); // the cursor after the last letter
        if size != self.size {
            self.size = size;
            self.wrap_all();
        }
        let y = self.above(self.at.0) + self.piece();
        let h = area.height as usize;
        if y < self.top {
            self.top = y;
        } else if y >= self.top + h {
            self.top = y + 1 - h;
        }
        self.top = self.top.min(self.lines().saturating_sub(1));
        let (mut row, mut piece) = self.at_height(self.top);
        for i in 0..area.height {
            if row == self.lines.len() {
                break;
            }
            let text = visible(&self.lines[row][self.range(row, piece)]);
            let place = Rect::new(area.x, area.y + i, area.width, 1);
            f.render_widget(Line::from(Span::styled(text, style)), place);
            piece += 1;
            if piece == self.wraps[row].len() {
                (row, piece) = (row + 1, 0);
            }
        }
        if focused {
            let x = (self.column() as u16).min(area.width - 1);
            f.set_cursor_position(Position::new(area.x + x, area.y + (y - self.top) as u16));
        }
    }

    fn draw_one(&mut self, f: &mut Frame, area: Rect, style: Style, focused: bool) {
        let at = columns(&self.lines[0][..self.at.1]);
        let room = area.width as usize - 1;
        if !focused || at < self.top {
            self.top = if focused { at } else { 0 };
        } else if at > self.top + room {
            self.top = at - room;
        }
        let from = byte_at(&self.lines[0], self.top);
        let text = visible(&self.lines[0][from..]);
        f.render_widget(Line::from(Span::styled(text, style)), area);
        if focused {
            f.set_cursor_position(Position::new(area.x + (at - self.top) as u16, area.y));
        }
    }
}

fn visible(s: &str) -> String {
    let mut n = 0;
    s.graphemes(true)
        .map(|g| {
            let (text, w) = shown(g, n);
            n += w;
            text
        })
        .collect()
}

/// The line under a field, so that an empty one is seen.
pub fn line_style(focused: bool) -> Style {
    let style = if focused { theme::accent() } else { theme::dim() };
    style.add_modifier(ratatui::style::Modifier::UNDERLINED)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(w: &mut Writing, code: KeyCode) {
        w.key(&KeyEvent::from(code));
    }
    fn alt(w: &mut Writing, c: char) {
        w.key(&KeyEvent::new(KeyCode::Char(c), KeyModifiers::ALT));
    }
    fn write(w: &mut Writing, text: &str) {
        for c in text.chars() {
            press(w, if c == '\n' { KeyCode::Enter } else { KeyCode::Char(c) });
        }
    }

    #[test]
    fn what_is_not_changed_stays_byte_for_byte() {
        for text in ["", "a\n", "a\r\nb\r\n", "a\r\nb\n", "\ttab\x1b[0m\n\n", "ação 日本"] {
            assert_eq!(Writing::new(text, false).text(), text);
        }
        let mut w = Writing::new("a\r\nb", false);
        press(&mut w, KeyCode::Enter);
        assert_eq!(w.text(), "\r\na\r\nb");
    }

    #[test]
    fn letters_words_and_lines() {
        let mut w = Writing::new("", false);
        write(&mut w, "uma ação\ndois");
        press(&mut w, KeyCode::Home);
        press(&mut w, KeyCode::Backspace);
        assert_eq!(w.text(), "uma açãodois");
        w.key(&KeyEvent::new(KeyCode::Char('w'), KeyModifiers::CONTROL));
        assert_eq!(w.text(), "uma dois");
        w.insert("e\u{301}\r\nx");
        assert_eq!(w.text(), "uma e\u{301}\nxdois");
        press(&mut w, KeyCode::Left);
        press(&mut w, KeyCode::Left);
        press(&mut w, KeyCode::Backspace); // the letter with its accent
        assert_eq!(w.text(), "uma \nxdois");
    }

    #[test]
    fn a_change_is_undone_and_done_again() {
        let mut w = Writing::new("base", false);
        w.key(&KeyEvent::new(KeyCode::End, KeyModifiers::CONTROL));
        write(&mut w, " um dois\n- x\ny");
        let all = w.text();
        assert_eq!(all, "base um dois\n- x\n- y");
        let mut steps = 0;
        while w.text() != "base" {
            alt(&mut w, 'u');
            steps += 1;
        }
        assert!(steps < 9, "{steps}");
        for _ in 0..steps {
            alt(&mut w, 'r');
        }
        assert_eq!(w.text(), all);
        w.put("other\ntext");
        alt(&mut w, 'u');
        assert_eq!(w.text(), all);
    }

    #[test]
    fn a_list_goes_on_and_ends() {
        let mut w = Writing::new("", false);
        write(&mut w, "- [x] a\nb\n\nc");
        assert_eq!(w.text(), "- [x] a\n- [ ] b\nc");
    }

    #[test]
    fn long_lines_wrap_by_words() {
        assert_eq!(pieces("um dois tres", 7), [0, 8]);
        assert_eq!(pieces("abcdefgh", 3), [0, 3, 6]);
        assert_eq!(pieces("日本語", 4), [0, 6]);
        let mut w = Writing::new("um dois tres\nx", false);
        w.size = 7;
        w.wrap_all();
        press(&mut w, KeyCode::Down);
        assert_eq!(w.at, (0, 8));
        press(&mut w, KeyCode::End);
        press(&mut w, KeyCode::Down);
        assert_eq!(w.at, (1, 1));
        assert!(!w.key(&KeyEvent::from(KeyCode::Down)));
        press(&mut w, KeyCode::Up);
        assert_eq!(w.at, (0, 12));
    }
}
