//! YAML: reading, and writing with the same quotes and indentation the files already have.

use std::collections::HashMap;

use saphyr_parser::{Event, Parser, ScalarStyle};
use serde_json::{Map, Value};

// ---------- writing ----------

const INDENT: usize = 2;

/// Block style, no line break at the end.
pub fn stringify(v: &Value) -> String {
    let mut out = String::new();
    write(&mut out, v, 0);
    out
}

fn write(out: &mut String, v: &Value, depth: usize) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&super::number(n)),
        Value::String(s) => scalar(out, s),
        Value::Array(a) if a.is_empty() => out.push_str("[]"),
        Value::Object(o) if o.is_empty() => out.push_str("{}"),
        Value::Array(a) => {
            for (i, item) in a.iter().enumerate() {
                if i > 0 {
                    line(out, INDENT * depth);
                }
                out.push_str("- ");
                write(out, item, depth + 1);
            }
        }
        Value::Object(o) => {
            for (i, (k, item)) in o.iter().enumerate() {
                if i > 0 {
                    line(out, INDENT * depth);
                }
                scalar(out, k);
                out.push(':');
                if is_block(item) {
                    line(out, INDENT * (depth + 1));
                } else {
                    out.push(' ');
                }
                write(out, item, depth + 1);
            }
        }
    }
}

fn is_block(v: &Value) -> bool {
    match v {
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
        _ => false,
    }
}

fn line(out: &mut String, spaces: usize) {
    out.push('\n');
    out.extend(std::iter::repeat_n(' ', spaces));
}

fn scalar(out: &mut String, s: &str) {
    if !needs_quotes(s) {
        return out.push_str(s);
    }
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\0' => out.push_str("\\0"),
            '\x07' => out.push_str("\\a"),
            '\x08' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\x0b' => out.push_str("\\v"),
            '\x0c' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '\x1b' => out.push_str("\\e"),
            '\u{85}' => out.push_str("\\N"),
            '\u{a0}' => out.push_str("\\_"),
            '\u{2028}' => out.push_str("\\L"),
            '\u{2029}' => out.push_str("\\P"),
            c if (c as u32) < 0x20 || (0x7f..0xa0).contains(&(c as u32)) => {
                out.push_str(&format!("\\x{:02x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn needs_quotes(s: &str) -> bool {
    let Some(first) = s.chars().next() else { return true };
    if s.starts_with([' ', '\t']) || s.ends_with([' ', '\t', ':']) || "-?:,[]{}#&*!|><'\"%@`".contains(first) {
        return true;
    }
    if s.contains([
        '"', '\'', '`', '[', ']', '{', '}', ',', '#', '\u{85}', '\u{a0}', '\u{2028}', '\u{2029}', '\u{feff}',
    ]) || s.contains(": ")
        || s.chars()
            .any(|c| (c as u32) < 0x20 || (0x7f..0xa0).contains(&(c as u32)))
    {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    let one_case = s == lower || s.chars().skip(1).eq(lower.chars().skip(1)) || s == s.to_ascii_uppercase();
    (one_case && ["true", "false", "null", "~", "yes", "no", "on", "off", "y", "n"].contains(&lower.as_str()))
        || s == "..."
        || nonfinite(s)
        || !matches!(plain(s), Value::String(_))
        || looks_numeric(s)
}

/// Not a number, and quoted all the same: "1e", "0+90", "0o8", "." (but not "1.2.3" nor "2026-12-28").
fn looks_numeric(s: &str) -> bool {
    let body = s.strip_prefix(['+', '-']).unwrap_or(s);
    if let Some(digits) = body.strip_prefix("0o") {
        return !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
    }
    let mut last = 0;
    !body.is_empty()
        && body.matches('.').count() <= 1
        && body.matches(['e', 'E']).count() <= 1
        && body.bytes().all(|b| {
            let fits = b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+') || (b == b'-' && last | 32 == b'e');
            last = b;
            fits
        })
        && body.starts_with(|c: char| c.is_ascii_digit() || c == '.' || c == '+')
}

fn nonfinite(s: &str) -> bool {
    matches!(
        s.trim_start_matches(['+', '-']),
        ".inf" | ".Inf" | ".INF" | ".nan" | ".NaN" | ".NAN"
    )
}

// ---------- reading ----------

enum Open {
    List(Vec<Value>, usize),
    Map(Map<String, Value>, Option<String>, usize),
}

pub fn parse(text: &str) -> Result<Value, String> {
    let fail = |m: &str| format!("YAML Parse error: {m}");
    let mut open: Vec<Open> = Vec::new();
    let mut anchors: HashMap<usize, Value> = HashMap::new();
    let mut documents: Vec<Value> = Vec::new();
    for next in Parser::new_from_str(text) {
        let (event, _) = next.map_err(|e| fail(e.info()))?;
        let (value, anchor) = match event {
            Event::Scalar(s, style, anchor, tag) => {
                let text = tag.is_some() && !s.is_empty(); // no file of Forge has one: whatever it says, the text is kept
                (
                    if style == ScalarStyle::Plain && !text {
                        plain(&s)
                    } else {
                        Value::from(s.as_ref())
                    },
                    anchor,
                )
            }
            Event::Alias(id) => (anchors.get(&id).cloned().ok_or_else(|| fail("Unresolved alias"))?, 0),
            Event::SequenceStart(anchor, _) => {
                open.push(Open::List(Vec::new(), anchor));
                continue;
            }
            Event::MappingStart(anchor, _) => {
                open.push(Open::Map(Map::new(), None, anchor));
                continue;
            }
            Event::SequenceEnd => match open.pop() {
                Some(Open::List(list, anchor)) => (Value::Array(list), anchor),
                _ => return Err(fail("Unexpected token")),
            },
            Event::MappingEnd => match open.pop() {
                Some(Open::Map(map, _, anchor)) => (Value::Object(map), anchor),
                _ => return Err(fail("Unexpected token")),
            },
            _ => continue,
        };
        if anchor > 0 {
            anchors.insert(anchor, value.clone());
        }
        match open.last_mut() {
            None => documents.push(value),
            Some(Open::List(list, _)) => list.push(value),
            Some(Open::Map(map, key, _)) => match key.take() {
                None => *key = Some(key_text(&value)),
                Some(k) if k == "<<" => merge(map, value),
                Some(k) => {
                    map.insert(k, value);
                }
            },
        }
    }
    Ok(if documents.len() > 1 {
        Value::Array(documents)
    } else {
        documents.pop().unwrap_or(Value::Null)
    })
}

fn merge(map: &mut Map<String, Value>, from: Value) {
    match from {
        Value::Object(o) => {
            for (k, v) in o {
                map.entry(k).or_insert(v);
            }
        }
        Value::Array(list) => list.into_iter().for_each(|v| merge(map, v)),
        _ => {}
    }
}

fn key_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => super::number(n),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

/// What a scalar without quotes is, by the core schema of YAML 1.2.
fn plain(s: &str) -> Value {
    match s {
        "" | "~" | "null" | "Null" | "NULL" => return Value::Null,
        "true" | "True" | "TRUE" => return Value::Bool(true),
        "false" | "False" | "FALSE" => return Value::Bool(false),
        _ if nonfinite(s) => return Value::Null,
        _ => {}
    }
    let body = s.strip_prefix(['+', '-']).unwrap_or(s);
    for (prefix, radix) in [("0x", 16), ("0o", 8)] {
        if let Some(digits) = body.strip_prefix(prefix)
            && let Ok(n) = i64::from_str_radix(digits, radix)
            && !digits.starts_with(['+', '-'])
        {
            return super::from_f64(if s.starts_with('-') { -(n as f64) } else { n as f64 });
        }
    }
    let numeric = body.starts_with(|c: char| c.is_ascii_digit())
        || (body.starts_with('.') && body[1..].starts_with(|c: char| c.is_ascii_digit()));
    if numeric
        && body
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'))
        && let Ok(f) = s.parse::<f64>()
    {
        return super::from_f64(f);
    }
    Value::from(s)
}
