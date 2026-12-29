//! Text as the files already hold it: lengths in UTF-16 units, names without accents, JSON as JavaScript writes it.

use std::sync::LazyLock;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

/// A pattern compiled once, where it is used.
#[macro_export]
macro_rules! re {
    ($pattern:expr) => {{
        static RE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("a valid pattern"));
        &*RE
    }};
}

/// How long a text is for its limits: the page counts the same way.
pub fn len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The first `max` units, never half a character.
pub fn cut(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..at];
        }
    }
    s
}

/// A double-quoted text, also valid in YAML and TOML.
pub fn quoted(s: &str) -> String {
    serde_json::to_string(s).expect("a text is always JSON")
}

/// What counts as space around a text: the byte order mark too, and not U+0085.
pub fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}
pub fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_space)
}

pub fn one_line(s: &str) -> String {
    trim(&re!(r"[\s\u{feff}&&[^\u{85}]]+").replace_all(s, " ")).to_string()
}

fn hyphens(s: &str) -> String {
    let plain: String = s.to_lowercase();
    re!("[^a-z0-9]+").replace_all(&plain, "-").trim_matches('-').to_string()
}

/// Without the marks a letter carries ("ação" → "acao").
fn unaccented(s: &str, mark: fn(char) -> bool) -> String {
    s.nfd().filter(|c| !mark(*c)).collect()
}

fn combining(c: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&c)
}

pub fn is_mark(c: char) -> bool {
    static MARK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{Diacritic}$").expect("a valid pattern"));
    if c.is_ascii() {
        matches!(c, '^' | '`')
    } else {
        MARK.is_match(c.encode_utf8(&mut [0; 4]))
    }
}

/// An id from a name, cut at `max` whatever is there.
pub fn slug_cut(name: &str, max: usize) -> String {
    let mut slug = hyphens(&unaccented(name, combining));
    slug.truncate(max);
    slug
}

/// "Ideias do mapa" → "ideias-do-mapa", cut between words: how Forge calls the files it names itself.
pub fn slug_of(text: &str) -> String {
    slug_words(text, 60)
}

pub fn slug_words(text: &str, max: usize) -> String {
    let slug = hyphens(&unaccented(text, is_mark));
    if slug.len() <= max {
        return slug;
    }
    let head = &slug[..=max];
    let words = head.rfind('-').map_or(head, |at| &head[..at]);
    words[..words.len().min(max)].to_string()
}

/// One line of markdown as text.
pub fn plain_line(s: &str) -> String {
    let s = re!(r"^\s*(?:#{1,6} |> ?|[-*+] (?:\[[ xX]\] )?|\d+\. )").replace(s, "");
    let s = re!(r"!?\[([^\]]*)\]\([^)]*\)").replace_all(&s, "$1");
    // the pairs are tried together, left to right, as one pattern with a back reference would
    let s = re!(r"\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|`(.+?)`").replace_all(&s, "$1$2$3$4");
    trim(&s).to_string()
}

/// What stands for a task wherever its title shows. A task may have no title: then it is its description, as plain text
/// on one line. Empty when there is nothing to read in it (only an image, say).
pub fn task_label(title: &str, body: &str, max: usize) -> String {
    if !title.is_empty() {
        return title.to_string();
    }
    let mut out = String::new();
    for l in body.split('\n') {
        let line = plain_line(l);
        if !re!(r"[\p{L}\p{N}]").is_match(&line) {
            continue;
        }
        if !out.is_empty() {
            out.push_str(if out.ends_with(['.', '!', '?', ':', ';', ',']) {
                " "
            } else {
                " · "
            });
        }
        out.push_str(&line);
        if len(&out) > max {
            let head: String = out.chars().take(max - 1).collect();
            return format!("{}…", trim_end(&head));
        }
    }
    out
}

/// The frontmatter and the body of a markdown file.
pub fn front_matter(text: &str) -> Option<(&str, &str)> {
    let m = re!(r"\A---\r?\n((?s:.*?))\r?\n---\r?\n?((?s:.*))\z").captures(text)?;
    Some((m.get(1)?.as_str(), m.get(2)?.as_str()))
}

/// The order a person expects, accents and case included: the page sorts names the same way.
pub fn collate(a: &str, b: &str) -> std::cmp::Ordering {
    static ORDER: LazyLock<icu_collator::CollatorBorrowed<'static>> = LazyLock::new(|| {
        icu_collator::Collator::try_new(Default::default(), Default::default()).expect("the data is in the binary")
    });
    ORDER.compare(a, b)
}

/// A value on one line, as JSON.stringify writes it.
pub fn json(v: &serde_json::Value) -> String {
    use serde_json::Value;
    match v {
        Value::Number(n) => crate::formats::number(n),
        Value::Array(a) => format!("[{}]", a.iter().map(json).collect::<Vec<_>>().join(",")),
        Value::Object(o) => {
            format!(
                "{{{}}}",
                o.iter()
                    .map(|(k, v)| format!("{}:{}", quoted(k), json(v)))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        }
        v => v.to_string(),
    }
}

/// encodeURIComponent
pub fn encode_part(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A path as it goes in a markdown link: spaces and parentheses would end it.
pub fn encode_path(path: &str) -> String {
    path.split('/')
        .map(encode_part)
        .collect::<Vec<_>>()
        .join("/")
        .replace('(', "%28")
        .replace(')', "%29")
}

/// As it is when it was not written that way (by hand).
pub fn decode_path(path: &str) -> String {
    let mut out = Vec::new();
    let mut rest = path.as_bytes();
    while let [b, tail @ ..] = rest {
        rest = tail;
        if *b != b'%' {
            out.push(*b);
            continue;
        }
        let code = rest.get(..2).filter(|h| h.iter().all(u8::is_ascii_hexdigit));
        let Some(code) = code.and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()) else {
            return path.to_string();
        };
        out.push(code);
        rest = &rest[2..];
    }
    String::from_utf8(out).unwrap_or_else(|_| path.to_string())
}
