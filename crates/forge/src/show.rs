//! An answer of the engine as a person reads it: lists as tables, an object as `key: value`, texts whole.

use jiff::ZonedDateTime as Zoned;
use serde_json::{Map, Value, json};

use crate::{
    lang::t,
    out::Look,
    text::{ago, clean, cut, date, date_time, due, line, moment, of_mtime, pad, width},
};

const NARROWEST: usize = 6;
/// A column is cut to this before another one is left out.
const SHORT: usize = 12;
/// Of a table that goes to a file or a program.
const WIDTH: usize = 100;

pub fn show(v: &Value, look: Look, now: &Zoned) -> String {
    let mut out = Vec::new();
    match v {
        Value::Null => out.push(t("done").to_string()),
        Value::Object(o) if o.is_empty() => out.push(t("done").into()),
        Value::Array(l) if l.is_empty() => out.push(look.dim(t("empty"))),
        Value::Array(l) => list(l, look, now, &mut out),
        Value::Object(o) => object(o, look, now, &mut out),
        v => out.push(clean(&whole("", v, now))),
    }
    out.join("\n")
}

/// `madeBy` → `made by`.
fn label(key: &str) -> String {
    let mut out = String::new();
    for c in line(key).chars() {
        if c.is_ascii_uppercase() && !out.is_empty() {
            out.push(' ');
        }
        out.push(if c == '_' { ' ' } else { c.to_ascii_lowercase() });
    }
    out
}

/// A time kept as a number of milliseconds.
fn is_time(key: &str, n: f64) -> bool {
    key.to_lowercase().ends_with("time") && n > 1e11
}

/// A value on its own, with how long ago a date was.
fn whole(key: &str, v: &Value, now: &Zoned) -> String {
    match v {
        Value::Null => "—".into(),
        Value::Bool(b) => t(if *b { "yes" } else { "no" }).into(),
        Value::Number(n) => match n.as_f64().filter(|n| is_time(key, *n)).and_then(of_mtime) {
            Some(at) => format!("{} ({})", date_time(&at), ago(&at, now)),
            None => cell(key, v),
        },
        Value::String(s) => {
            if let Some(at) = moment(s) {
                format!("{} ({})", date_time(&at), ago(&at, now))
            } else if let Some(d) = date(s) {
                format!("{s} ({})", due(d, now.date()))
            } else if s.is_empty() {
                "—".into()
            } else {
                s.clone()
            }
        }
        Value::Array(_) | Value::Object(_) => cell(key, v),
    }
}

/// A value in a table: one line, and short.
fn cell(key: &str, v: &Value) -> String {
    match v {
        Value::Null => "—".into(),
        Value::Bool(b) => t(if *b { "yes" } else { "no" }).into(),
        Value::Number(n) => match n.as_f64().filter(|n| is_time(key, *n)).and_then(of_mtime) {
            Some(at) => date_time(&at),
            // a folder has none
            None if key == "mtime" => "—".into(),
            None => n.to_string(),
        },
        Value::String(s) if s.is_empty() => "—".into(),
        Value::String(s) => moment(s).map_or_else(|| line(s), |at| date_time(&at)),
        Value::Array(l) if l.is_empty() => "—".into(),
        Value::Array(l) if l.iter().any(|x| x.is_object() || x.is_array()) => l.len().to_string(),
        Value::Array(l) => l.iter().map(|x| cell(key, x)).collect::<Vec<_>>().join(", "),
        // the word that says which one it is; --json has the rest
        Value::Object(o) => {
            let names = ["title", "name", "id", "kind", "state", "at"];
            let word = names.iter().find_map(|k| o.get(*k).filter(|v| v.is_string()));
            word.map_or("—".into(), |v| cell("", v))
        }
    }
}

/// An intent has much more than fits in a line: what the user looks for in a list.
fn in_list(v: &Value) -> Value {
    let stage = &v["stage"];
    let (Some(id), Some(state), Some(needs)) = (stage["id"].as_str(), stage["state"].as_str(), v.get("needsYou"))
    else {
        return v.clone();
    };
    json!({ "number": v["id"], "project": v["project"], "title": v["title"], "type": v["profile"],
        "stage": format!("{id}: {state}"), "needsYou": needs, "last": v["last"]["at"] })
}

fn list(l: &[Value], look: Look, now: &Zoned, out: &mut Vec<String>) {
    if l.iter().all(Value::is_object) {
        table(l, look, out);
    } else {
        out.extend(l.iter().map(|v| clean(&whole("", v, now))));
    }
}

fn table(rows: &[Value], look: Look, out: &mut Vec<String>) {
    let rows: Vec<Value> = rows.iter().map(in_list).collect();
    let mut keys: Vec<&str> = Vec::new();
    for k in rows.iter().filter_map(Value::as_object).flat_map(Map::keys) {
        if !keys.contains(&k.as_str()) {
            keys.push(k);
        }
    }
    // a column with nothing in it says nothing; those of an intent are always the same
    let same = rows.iter().any(|r| r.get("needsYou").is_some());
    keys.retain(|k| same || rows.iter().any(|r| cell(k, &r[*k]) != "—"));
    let mut columns: Vec<Vec<String>> = keys
        .iter()
        .map(|k| {
            let cells = rows.iter().map(|r| cell(k, &r[*k]));
            std::iter::once(label(k)).chain(cells).collect()
        })
        .collect();
    let mut sizes: Vec<usize> = columns
        .iter()
        .map(|c| c.iter().map(|x| width(x)).max().unwrap_or(0))
        .collect();
    let room = look.width.unwrap_or(WIDTH);
    let total = |sizes: &[usize]| sizes.iter().sum::<usize>() + 2 * sizes.len().saturating_sub(1);
    // too many to be read: the last ones are left out, never the first
    while sizes.len() > 1 && total(&sizes.iter().map(|s| *s.min(&SHORT)).collect::<Vec<_>>()) > room {
        sizes.pop();
        columns.pop();
    }
    while total(&sizes) > room {
        // the widest gives way first
        let Some(widest) = sizes.iter_mut().filter(|s| **s > NARROWEST).max() else {
            break;
        };
        *widest -= 1;
    }
    let last = columns.len().saturating_sub(1);
    for r in 0..=rows.len() {
        let cells = columns.iter_mut().zip(&sizes).enumerate().map(|(i, (c, size))| {
            if i == last {
                cut(&c[r], *size)
            } else {
                pad(&c[r], *size)
            }
        });
        let text = cells.collect::<Vec<_>>().join("  ");
        let text = text.trim_end();
        out.push(if r == 0 { look.dim(text) } else { text.into() });
    }
}

fn object(o: &Map<String, Value>, look: Look, now: &Zoned, out: &mut Vec<String>) {
    let is_long = |v: &Value| v.as_str().is_some_and(|s| s.contains('\n'));
    let is_table = |v: &Value| {
        v.as_array()
            .is_some_and(|l| !l.is_empty() && l.iter().all(Value::is_object))
            || v.as_object().is_some_and(|o| !o.is_empty())
    };
    let short: Vec<_> = o.iter().filter(|(_, v)| !is_long(v) && !is_table(v)).collect();
    let size = short.iter().map(|(k, _)| width(&label(k))).max().unwrap_or(0) + 1;
    for (k, v) in &short {
        let name = pad(&format!("{}:", label(k)), size);
        out.push(format!("{} {}", look.dim(&name), clean(&whole(k, v, now))));
    }
    for (k, v) in o.iter().filter(|(_, v)| is_long(v) || is_table(v)) {
        if !out.is_empty() {
            out.push(String::new());
        }
        out.push(look.bold(&label(k)));
        match v {
            Value::String(s) => out.push(clean(s).trim_end().into()),
            Value::Array(l) => table(l, look, out),
            Value::Object(o) => {
                let mut inner = Vec::new();
                let look = Look {
                    width: Some(look.width.unwrap_or(WIDTH).saturating_sub(2)),
                    ..look
                };
                object(o, look, now, &mut inner);
                let lines = inner.iter().flat_map(|l| l.split('\n'));
                out.extend(lines.map(|l| if l.is_empty() { String::new() } else { format!("  {l}") }));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Look = Look {
        color: false,
        width: None,
    };
    fn now() -> Zoned {
        "2026-12-28T22:00:00-03:00[-03:00]".parse().expect("a date")
    }

    #[test]
    fn a_list_is_a_table_with_aligned_columns() {
        let v = json!([
            { "id": "a", "title": "Ação 日本", "labels": ["x", "y"], "none": null },
            { "id": "bcd", "title": "b\nc", "labels": [], "none": null },
        ]);
        let want = "id   title      labels\na    Ação 日本  x, y\nbcd  b c        —";
        assert_eq!(show(&v, PLAIN, &now()), want);
        let narrow = Look {
            width: Some(20),
            ..PLAIN
        };
        assert!(show(&v, narrow, &now()).lines().all(|l| width(l) <= 20));
    }

    #[test]
    fn what_is_inside_a_row_is_a_word_or_nothing() {
        let intent = json!({ "id": "0001", "project": "p", "title": "t".repeat(200), "profile": null, "needsYou": true,
            "stage": { "id": "spec", "state": "waiting" }, "last": { "at": "2026-12-28T22:00:00-03:00" },
            "stages": [{ "id": "triage" }], "origin": { "kind": "idea", "text": "x".repeat(900) } });
        let shown = show(&json!([intent]), PLAIN, &now());
        let head: Vec<&str> = shown.lines().next().unwrap_or_default().split_whitespace().collect();
        assert_eq!(head.join(" "), "number project title type stage needs you last");
        assert!(shown.contains("spec: waiting  yes"), "{shown}");
        assert!(shown.lines().all(|l| width(l) <= 100), "{shown}");

        let v = json!([{ "a": { "kind": "idea", "text": "long" }, "b": { "x": 1 }, "c": [{ "x": 1 }, { "x": 2 }] }]);
        assert_eq!(show(&v, PLAIN, &now()), "a     c\nidea  2");
        // too many columns: the first ones stay
        let many: Map<String, Value> = (10..40).map(|n| (format!("k{n}"), json!("x".repeat(30)))).collect();
        let shown = show(&json!([many]), PLAIN, &now());
        assert!(
            shown.starts_with("k10") && shown.lines().all(|l| width(l) <= 100),
            "{shown}"
        );
    }

    #[test]
    fn an_object_shows_its_texts_whole() {
        let v = json!({ "title": "x", "madeBy": null, "due": "2026-12-30", "body": "um\n\x1b[31mdois\n", "on": true });
        let want = "title:   x\nmade by: —\ndue:     2026-12-30 (in 2d)\non:      yes\n\nbody\num\ndois";
        assert_eq!(show(&v, PLAIN, &now()), want);
    }

    #[test]
    fn nothing_is_done() {
        assert_eq!(show(&json!({}), PLAIN, &now()), "Done.");
        assert_eq!(show(&json!([]), PLAIN, &now()), "Nothing here.");
        assert_eq!(show(&json!("all"), PLAIN, &now()), "all");
    }

    #[test]
    fn colors_only_when_asked() {
        let look = Look {
            color: true,
            width: None,
        };
        assert!(show(&json!([{ "a": 1 }]), look, &now()).contains("\x1b[2ma"));
        assert!(!show(&json!([{ "a": 1 }]), PLAIN, &now()).contains('\x1b'));
    }
}
