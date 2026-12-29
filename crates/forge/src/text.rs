//! Text as a terminal shows it: without what could command the terminal, by the width it takes, and dates for a person.

use jiff::{Timestamp, ZonedDateTime as Zoned, civil::Date, tz::TimeZone};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::lang::{t, tv};

/// The text of a file, or of an agent, without escape sequences, control characters or marks that turn the direction of
/// the writing. Lines and tabs stay. Only for what is drawn: what is saved again is never touched.
pub fn clean(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\n' | '\t' => out.push(c),
            '\u{1b}' => match chars.next() {
                Some('[') => skip_control(&mut chars),
                // a text for the terminal: its title, a link, the clipboard
                Some(']' | 'P' | 'X' | '^' | '_') => skip_string(&mut chars),
                Some('(' | ')' | '*' | '+' | '#' | '%' | ' ') => {
                    chars.next();
                }
                _ => {}
            },
            '\u{9b}' => skip_control(&mut chars),
            '\u{90}' | '\u{98}' | '\u{9d}' | '\u{9e}' | '\u{9f}' => skip_string(&mut chars),
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

type Chars<'a> = std::iter::Peekable<std::str::Chars<'a>>;

fn skip_control(chars: &mut Chars) {
    while let Some(c) = chars.next_if(|c| (' '..='~').contains(c)) {
        if ('@'..='~').contains(&c) {
            break;
        }
    }
}

fn skip_string(chars: &mut Chars) {
    // one that never ends would take the rest of the text with it: it stops at the end of the line
    while let Some(c) = chars.next_if(|c| *c != '\n') {
        if c == '\u{7}' || c == '\u{9c}' {
            break;
        }
        if c == '\u{1b}' {
            chars.next_if_eq(&'\\');
            break;
        }
    }
}

/// On one line.
pub fn line(s: &str) -> String {
    clean(s).split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn width(s: &str) -> usize {
    s.width()
}

/// At most `max` columns; what does not fit ends in "…".
pub fn cut(s: &str, max: usize) -> String {
    if width(s) <= max {
        return s.into();
    }
    if max == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut used = 0;
    for g in s.graphemes(true) {
        used += width(g);
        if used > max - 1 {
            break;
        }
        out.push_str(g);
    }
    out + "…"
}

/// Exactly `size` columns.
pub fn pad(s: &str, size: usize) -> String {
    let s = cut(s, size);
    let left = size - width(&s);
    s + &" ".repeat(left)
}

/// How far apart two words are, for "did you mean". Two letters in the wrong order are one mistake.
fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut d = vec![vec![0; b.len() + 1]; a.len() + 1];
    for i in 0..=a.len() {
        for j in 0..=b.len() {
            d[i][j] = if i == 0 || j == 0 {
                i + j
            } else {
                let same = d[i - 1][j - 1] + usize::from(a[i - 1] != b[j - 1]);
                let swapped = i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1];
                let one = same.min(d[i - 1][j] + 1).min(d[i][j - 1] + 1);
                if swapped { one.min(d[i - 2][j - 2] + 1) } else { one }
            };
        }
    }
    d[a.len()][b.len()]
}

pub fn nearest<'a>(word: &str, all: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    let word = word.to_lowercase();
    all.into_iter()
        .map(|x| {
            let begins = word.len() > 1 && x.starts_with(&word);
            (if begins { 0 } else { distance(&word, x) }, x)
        })
        .filter(|(d, x)| *d <= (word.chars().count().max(x.chars().count()) / 3).max(1))
        .min_by_key(|(d, _)| *d)
        .map(|(_, x)| x)
}

// ---------- dates ----------

pub fn now() -> Zoned {
    Zoned::now()
}

/// A moment with its date and time, as files keep it.
pub fn moment(s: &str) -> Option<Zoned> {
    if s.len() < 16 || s.as_bytes().get(10) != Some(&b'T') {
        return None;
    }
    s.parse::<Timestamp>()
        .ok()
        .map(|at| at.to_zoned_datetime(TimeZone::system()))
}

pub fn of_mtime(ms: f64) -> Option<Zoned> {
    let at = Timestamp::from_millisecond(ms as i64).ok()?;
    Some(at.to_zoned_datetime(TimeZone::system()))
}

pub fn date(s: &str) -> Option<Date> {
    (s.len() == 10).then(|| s.parse().ok()).flatten()
}

/// `28 Dec`, with the year when it is another one.
pub fn day(d: Date, today: Date) -> String {
    let month = t("months").split(' ').nth(d.month() as usize - 1).unwrap_or_default();
    let short = format!("{} {month}", d.day());
    if d.year() == today.year() {
        short
    } else {
        format!("{short} {}", d.year())
    }
}

/// Days from today: negative when it passed.
pub fn days_to(d: Date, today: Date) -> i64 {
    today.until(d).map_or(0, |s| i64::from(s.get_days()))
}

/// "today", "in 3 days", "5 days late".
pub fn due(d: Date, today: Date) -> String {
    match days_to(d, today) {
        0 => t("due.today").into(),
        1 => t("due.tomorrow").into(),
        -1 => t("due.yesterday").into(),
        n if n > 0 => tv("due.in", &[("n", &n)]),
        n => tv("due.late", &[("n", &-n)]),
    }
}

/// How long ago it was; a date when it is more than a month.
pub fn ago(at: &Zoned, now: &Zoned) -> String {
    let seconds = now.timestamp().as_second() - at.timestamp().as_second();
    let (key, n) = match seconds {
        ..60 => return t("ago.now").into(),
        60..3600 => ("ago.minutes", seconds / 60),
        3600..86_400 => ("ago.hours", seconds / 3600),
        86_400..2_592_000 => ("ago.days", seconds / 86_400),
        _ => return day(at.date(), now.date()),
    };
    tv(key, &[("n", &n)])
}

pub fn date_time(at: &Zoned) -> String {
    at.strftime("%Y-%m-%d %H:%M").to_string()
}

/// A date as it is typed: `2027-01-31`, today, tomorrow or `+3` days. Anything else goes as it is: the engine says why it
/// is refused.
pub fn typed_date(s: &str, today: Date) -> String {
    let s = s.trim();
    let days = match s.to_lowercase().as_str() {
        "today" | "hoje" => Some(0),
        "tomorrow" | "amanhã" | "amanha" => Some(1),
        low => low.strip_prefix('+').and_then(|n| n.parse::<i64>().ok()),
    };
    days.and_then(|n| today.checked_add(jiff::Span::new().try_days(n).ok()?).ok())
        .map_or_else(|| s.into(), |d| d.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_that_commands_the_terminal_is_left() {
        assert_eq!(clean("a\x1b[31mred\x1b[0m b"), "ared b");
        assert_eq!(clean("\x1b]0;title\x07x\x1b]8;;http://a\x1b\\link"), "xlink");
        assert_eq!(clean("\u{9b}2Jx\u{9d}52;c;aa\u{9c}y"), "xy");
        assert_eq!(clean("a\rb\x08c\u{202e}d\n\te"), "abcd\n\te");
        assert_eq!(clean("\x1b]never ends\nnext"), "\nnext");
        assert_eq!(clean("ação 日本 👩‍👩‍👧"), "ação 日本 👩‍👩‍👧");
    }

    #[test]
    fn width_is_in_columns() {
        assert_eq!(width("ação"), 4);
        assert_eq!(width("日本"), 4);
        assert_eq!(cut("日本語", 5), "日本…");
        assert_eq!(cut("日本語", 4), "日…");
        assert_eq!(cut("abc", 3), "abc");
        assert_eq!(pad("日", 4), "日  ");
        assert_eq!(pad("e\u{301}x", 3), "e\u{301}x ");
        assert_eq!(cut("abc", 0), "");
    }

    #[test]
    fn the_nearest_word() {
        assert_eq!(nearest("xyzw", ["task", "note"]), None);
        assert_eq!(nearest("taks", ["task", "note"]), Some("task"));
        assert_eq!(nearest("creat", ["create", "delete"]), Some("create"));
        assert_eq!(nearest("zzz", ["create", "delete"]), None);
    }

    #[test]
    fn dates_for_a_person() {
        let today: Date = "2026-12-28".parse().unwrap();
        assert_eq!(day("2026-12-30".parse().unwrap(), today), "30 Dec");
        assert_eq!(day("2027-01-02".parse().unwrap(), today), "2 Jan 2027");
        assert_eq!(due("2026-12-26".parse().unwrap(), today), "2d late");
        assert_eq!(typed_date("+3", today), "2026-12-31");
        assert_eq!(typed_date("amanhã", today), "2026-12-29");
        assert_eq!(typed_date("soon", today), "soon");
        assert!(moment("2026-12-28T22:00:43-03:00").is_some());
        assert!(moment("2026-12-28").is_none());
    }
}
