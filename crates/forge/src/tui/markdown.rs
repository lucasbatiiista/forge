//! Markdown read in a terminal, simply: headings, lists, quotes, code, and the marks inside a line.

use ratatui::{
    style::{Modifier, Style},
    text::{Line, Span},
};
use unicode_segmentation::UnicodeSegmentation;

use super::theme;
use crate::text::{clean, width};

pub fn lines(text: &str, room: usize) -> Vec<Line<'static>> {
    let room = room.max(10);
    let mut out: Vec<Line> = Vec::new();
    let mut fence: Option<String> = None;
    for raw in clean(text).lines() {
        let line = raw.replace('\t', "    ");
        let body = line.trim_start();
        let mark: String = body.chars().take_while(|c| *c == '`' || *c == '~').collect();
        if let Some(open) = &fence {
            if mark.starts_with(open.as_str()) && body.trim_end() == mark {
                fence = None;
            } else {
                out.extend(hard(&line, room - 2));
            }
            continue;
        }
        if mark.len() >= 3 {
            fence = Some(mark);
            continue;
        }
        let indent = (line.len() - body.len()).min(room / 3);
        if body.is_empty() {
            // one empty line is enough
            if out.last().is_some_and(|l| !l.spans.is_empty()) {
                out.push(Line::default());
            }
            continue;
        }
        let level = body.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&level) && body[level..].starts_with(' ') {
            let style = if level <= 2 { theme::title() } else { theme::bold() };
            wrapped(
                inline(body[level..].trim().trim_end_matches('#').trim(), style),
                room,
                "",
                "",
                &mut out,
            );
            continue;
        }
        if is_rule(body) {
            out.push(Line::from(Span::styled("─".repeat(room.min(40)), theme::dim())));
            continue;
        }
        if let Some(rest) = body.strip_prefix('>') {
            wrapped(inline(rest.trim(), theme::dim()), room, "│ ", "│ ", &mut out);
            continue;
        }
        let (mark, rest, style) = item(body);
        let first = format!("{}{mark}", " ".repeat(indent));
        let next = " ".repeat(width(&first));
        wrapped(inline(rest, style), room, &first, &next, &mut out);
    }
    while out.last().is_some_and(|l| l.spans.is_empty()) {
        out.pop();
    }
    out
}

fn is_rule(s: &str) -> bool {
    let marks: Vec<char> = s.chars().filter(|c| !c.is_whitespace()).collect();
    marks.len() >= 3 && ['-', '*', '_'].contains(&marks[0]) && marks.iter().all(|c| *c == marks[0])
}

/// The mark of an item of a list, and what comes after it.
fn item(body: &str) -> (String, &str, Style) {
    let bullet = ["- ", "* ", "+ "].iter().find_map(|m| body.strip_prefix(m));
    if let Some(rest) = bullet {
        return match rest.get(..4) {
            Some("[ ] ") => ("☐ ".into(), &rest[4..], theme::plain()),
            Some("[x] " | "[X] ") => ("☑ ".into(), &rest[4..], theme::dim()),
            _ => ("• ".into(), rest, theme::plain()),
        };
    }
    let digits = body.bytes().take_while(u8::is_ascii_digit).count();
    if (1..=4).contains(&digits) && (body[digits..].starts_with(". ") || body[digits..].starts_with(") ")) {
        return (body[..digits + 2].into(), &body[digits + 2..], theme::plain());
    }
    (String::new(), body, theme::plain())
}

/// Code is not wrapped by words: what is past the end goes on in the next line.
fn hard(line: &str, room: usize) -> Vec<Line<'static>> {
    let mut out = vec![String::new()];
    let mut n = 0;
    for g in line.graphemes(true) {
        let w = width(g);
        if n + w > room {
            out.push(String::new());
            n = 0;
        }
        n += w;
        out.last_mut().expect("one").push_str(g);
    }
    let one = |l: String| Line::from(vec![Span::styled("▏ ", theme::dim()), Span::raw(l)]);
    out.into_iter().map(one).collect()
}

/// Bold, italic, struck, code, links and images.
fn inline(text: &str, base: Style) -> Vec<Span<'static>> {
    let mut out: Vec<Span> = Vec::new();
    let mut plain = String::new();
    let mut rest = text;
    let flush = |plain: &mut String, out: &mut Vec<Span<'static>>| {
        if !plain.is_empty() {
            out.push(Span::styled(std::mem::take(plain), base));
        }
    };
    let marks = [
        ("**", Modifier::BOLD),
        ("__", Modifier::BOLD),
        ("~~", Modifier::CROSSED_OUT),
        ("*", Modifier::ITALIC),
        ("_", Modifier::ITALIC),
    ];
    'next: while let Some(c) = rest.chars().next() {
        if c == '\\' && rest[1..].starts_with(|c: char| c.is_ascii_punctuation()) {
            plain.push_str(&rest[1..2]);
            rest = &rest[2..];
            continue;
        }
        if c == '`' {
            let n = rest.bytes().take_while(|b| *b == b'`').count();
            if let Some(end) = rest[n..].find(&rest[..n]) {
                flush(&mut plain, &mut out);
                out.push(Span::styled(rest[n..n + end].to_string(), base.patch(theme::accent())));
                rest = &rest[n + end + n..];
                continue;
            }
        }
        let inside_word = plain.ends_with(char::is_alphanumeric);
        for (mark, style) in marks {
            // `a_b_c` is a name, not italic
            if !rest.starts_with(mark) || (mark.starts_with('_') && inside_word) {
                continue;
            }
            let body = &rest[mark.len()..];
            let end = body.find(mark).filter(|e| *e > 0);
            if let Some(end) = end.filter(|e| !body.starts_with(' ') && !body[..*e].ends_with(' ')) {
                flush(&mut plain, &mut out);
                out.extend(inline(&body[..end], base.add_modifier(style)));
                rest = &body[end + mark.len()..];
                continue 'next;
            }
        }
        let image = rest.starts_with("![");
        if image || c == '[' {
            let from = if image { 2 } else { 1 };
            let link = rest.find("](").and_then(|mid| {
                let end = rest[mid..].find(')')? + mid;
                (mid >= from).then(|| (&rest[from..mid], &rest[mid + 2..end], &rest[end + 1..]))
            });
            if let Some((name, to, after)) = link {
                flush(&mut plain, &mut out);
                if image {
                    let name = if name.is_empty() { to } else { name };
                    out.push(Span::styled(format!("[{name}]"), base.patch(theme::dim())));
                } else {
                    out.push(Span::styled(name.to_string(), base.add_modifier(Modifier::UNDERLINED)));
                    if name != to {
                        out.push(Span::styled(format!(" ({to})"), base.patch(theme::dim())));
                    }
                }
                rest = after;
                continue;
            }
        }
        plain.push(c);
        rest = &rest[c.len_utf8()..];
    }
    flush(&mut plain, &mut out);
    out
}

/// Words with their styles in lines of `room` columns.
pub fn wrapped(spans: Vec<Span<'static>>, room: usize, first: &str, next: &str, out: &mut Vec<Line<'static>>) {
    let start = |mark: &str| {
        if mark.is_empty() {
            Vec::new()
        } else {
            vec![Span::styled(mark.to_string(), theme::dim())]
        }
    };
    let mut line = start(first);
    let mut used = width(first);
    let mut empty = true;
    for s in spans {
        for mut word in words(&s.content) {
            let w = width(word);
            if used + w > room {
                if word.trim().is_empty() {
                    continue;
                }
                if !empty {
                    trim_end(&mut line);
                    out.push(Line::from(std::mem::replace(&mut line, start(next))));
                    used = width(next);
                }
                // longer than a whole line: an address
                while used + width(word) > room {
                    let mut end = 0;
                    let mut n = used;
                    for (i, g) in word.grapheme_indices(true) {
                        n += width(g);
                        if n > room {
                            break;
                        }
                        end = i + g.len();
                    }
                    if end == 0 {
                        break;
                    }
                    line.push(Span::styled(word[..end].to_string(), s.style));
                    out.push(Line::from(std::mem::replace(&mut line, start(next))));
                    used = width(next);
                    word = &word[end..];
                }
            }
            used += width(word);
            empty = false;
            match line.last_mut().filter(|l| l.style == s.style) {
                Some(last) => last.content.to_mut().push_str(word),
                None => line.push(Span::styled(word.to_string(), s.style)),
            }
        }
    }
    trim_end(&mut line);
    out.push(Line::from(line));
}

/// The words of a text, each with the marks that close it: a line does not start with a full stop.
fn words(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut from, mut open) = (0, false);
    for (at, word) in s.split_word_bound_indices() {
        let closes = open && word.starts_with(['.', ',', ';', ':', '!', '?', ')', ']', '”', '’', '»', '…']);
        if at > from && !closes {
            out.push(&s[from..at]);
            from = at;
        }
        open = !word.trim().is_empty();
    }
    if from < s.len() {
        out.push(&s[from..]);
    }
    out
}

fn trim_end(line: &mut [Span<'static>]) {
    if let Some(last) = line.last_mut() {
        let end = last.content.trim_end().len();
        last.content.to_mut().truncate(end);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_does_not_go_to_the_next_line_alone() {
        assert_eq!(
            words("one two. (three), …"),
            ["one", " ", "two.", " ", "(", "three),", " ", "…"]
        );
        assert_eq!(text("aaaaaa bbbbb.", 12), ["aaaaaa", "bbbbb."]);
    }

    fn text(md: &str, room: usize) -> Vec<String> {
        lines(md, room).iter().map(ToString::to_string).collect()
    }

    #[test]
    fn the_usual_marks() {
        let md = "# Título\n\n\nUm **forte** e `code`\n- [ ] a\n- [x] b\n  - c\n1. d\n> e\n---\n```rs\nlet  x;\n```\n[site](http://a) ![](p.png) a_b_c";
        let want = [
            "Título",
            "",
            "Um forte e code",
            "☐ a",
            "☑ b",
            "  • c",
            "1. d",
            "│ e",
            &"─".repeat(40),
            "▏ let  x;",
            "site (http://a) [p.png] a_b_c",
        ];
        assert_eq!(text(md, 60), want);
    }

    #[test]
    fn it_wraps_by_the_width() {
        assert_eq!(text("- um dois tres quatro", 12), ["• um dois", "  tres", "  quatro"]);
        assert_eq!(text("日本語日本語", 10), ["日本語日本", "語"]);
        assert_eq!(
            text("http://a.b/ccccccccccccccc", 10).concat(),
            "http://a.b/ccccccccccccccc"
        );
        assert!(text("a **b", 10) == ["a **b"] && text("**** `", 10) == ["**** `"]);
        assert_eq!(text("\x1b[31mx\x1b]0;t\x07", 10), ["x"]);
    }
}
