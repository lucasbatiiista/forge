//! What is typed, in flags or in the fields of a form, as the input of an action.

use std::{fs, io::Read};

use serde_json::{Map, Number, Value, json};

use crate::{
    catalogue::{Action, Field, Kind, same},
    lang::{t, tv},
    text::nearest,
};

/// How a command was called, besides its input.
#[derive(Debug, Default)]
pub struct Asked {
    pub input: Map<String, Value>,
    pub json: bool,
    pub help: bool,
    /// The file's bytes come from the standard input.
    pub sends: bool,
    /// Where the bytes it gives go.
    pub out: Option<String>,
}

/// The value of one field, typed. A text is taken as it is.
pub fn value_of(f: &Field, text: &str) -> Result<Value, String> {
    if f.nullable && text == "null" {
        return Ok(Value::Null);
    }
    of_kind(&f.kind, &f.flag, text)
}

fn of_kind(kind: &Kind, name: &str, text: &str) -> Result<Value, String> {
    let bad = |key| Err(tv(key, &[("name", &name), ("value", &text)]));
    match kind {
        Kind::Text | Kind::Project => Ok(json!(text)),
        Kind::Choice(all) => {
            if all.iter().any(|c| c == text) {
                return Ok(json!(text));
            }
            Err(tv("err.choice", &[("name", &name), ("all", &all.join(", "))]))
        }
        Kind::Number => number(text).map_or_else(|| bad("err.number"), |n| Ok(Value::Number(n))),
        Kind::Flag => match text.to_lowercase().as_str() {
            "true" | "yes" | "on" | "1" => Ok(json!(true)),
            "false" | "no" | "off" | "0" => Ok(json!(false)),
            _ => bad("err.flag"),
        },
        // `null` among the ones of a list means nothing
        Kind::List(of) => Ok(json!([of_kind(of, name, text)?])),
        Kind::Object(_) | Kind::Json => serde_json::from_str(text)
            .map(|v| named(kind, v))
            .or_else(|_| bad("err.json")),
    }
}

fn number(text: &str) -> Option<Number> {
    let text = text.trim();
    let whole = text.parse::<i64>().map(Number::from).ok();
    whole.or_else(|| text.parse::<f64>().ok().and_then(Number::from_f64))
}

/// JSON typed by a person, with the names the action has: `depends-on` and `depends_on` are `dependsOn` too.
fn named(kind: &Kind, v: Value) -> Value {
    match (kind, v) {
        (Kind::List(of), Value::Array(l)) => l.into_iter().map(|x| named(of, x)).collect(),
        (Kind::Object(fields), Value::Object(o)) => Value::Object(
            o.into_iter()
                .map(
                    |(k, v)| match fields.iter().find(|f| f.name == k || same(&f.flag, &k)) {
                        Some(f) => (f.name.clone(), named(&f.kind, v)),
                        None => (k, v),
                    },
                )
                .collect(),
        ),
        (_, v) => v,
    }
}

/// Every piece of a list, in one text: a line each, or a JSON list.
pub fn list_of(f: &Field, text: &str) -> Result<Value, String> {
    let Kind::List(of) = &f.kind else {
        return value_of(f, text);
    };
    if let Some(all) = whole_list(&f.kind, text) {
        return Ok(all);
    }
    let lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    lines.map(|l| of_kind(of, &f.flag, l)).collect()
}

/// A list of objects may come whole; one of texts too, when it is really a list of texts.
fn whole_list(kind: &Kind, text: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    v.is_array().then(|| named(kind, v))
}

/// `-` is the standard input and `@name` a file; `@@name` is the text "@name".
fn long(text: &str) -> Result<String, String> {
    if text == "-" {
        let mut all = String::new();
        std::io::stdin()
            .read_to_string(&mut all)
            .map_err(|e| tv("err.stdin", &[("why", &e)]))?;
        return Ok(all);
    }
    match text.strip_prefix('@') {
        Some(name) if name.starts_with('@') => Ok(name.into()),
        Some(name) if !name.is_empty() => {
            fs::read_to_string(name).map_err(|e| tv("err.file", &[("file", &name), ("why", &e)]))
        }
        _ => Ok(text.into()),
    }
}

/// The flags and the loose arguments of a command. An error is something wrong in how it was typed.
pub fn parse(action: &Action, args: &[String]) -> Result<Asked, String> {
    let mut asked = Asked::default();
    let mut loose: Vec<&str> = Vec::new();
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        let Some(flag) = arg.strip_prefix("--") else {
            match arg {
                "-h" => asked.help = true,
                "-" => loose.push(arg),
                _ if arg.starts_with('-') && number(arg).is_none() => return Err(unknown(action, arg)),
                _ => loose.push(arg),
            }
            continue;
        };
        if flag.is_empty() {
            loose.extend(args.by_ref());
            break;
        }
        let (name, given) = match flag.split_once('=') {
            Some((name, v)) => (name, Some(v)),
            None => (flag, None),
        };
        let mut value = || {
            let next = given.or_else(|| args.next().filter(|v| !v.starts_with("--")));
            next.ok_or_else(|| tv("err.no-value", &[("name", &name)]))
        };
        let known = action.input.iter().find(|f| same(&f.flag, name));
        match (known, name) {
            (Some(f), _) if matches!(f.kind, Kind::Flag) => {
                let on = given.map_or(Ok(json!(true)), |v| value_of(f, v))?;
                asked.input.insert(f.name.clone(), on);
            }
            (Some(f), _) => {
                let v = value()?;
                put(&mut asked.input, f, v)?;
            }
            (None, "json") => asked.json = true,
            (None, "help") => asked.help = true,
            (None, "file") if action.takes_file() => match value()? {
                "-" => asked.sends = true,
                file => {
                    asked.input.insert("source".into(), json!(file));
                }
            },
            (None, "out") if action.file => asked.out = Some(value()?.into()),
            _ => {
                let off = name.strip_prefix("no-");
                let f = off.and_then(|off| action.input.iter().find(|f| same(&f.flag, off)));
                let none = f.and_then(|f| match f.kind {
                    Kind::Flag => Some(json!(false)),
                    Kind::List(_) => Some(json!([])),
                    _ => f.nullable.then_some(Value::Null),
                });
                match (f, none, given) {
                    (Some(f), Some(none), None) => asked.input.insert(f.name.clone(), none),
                    _ => return Err(unknown(action, &format!("--{name}"))),
                };
            }
        }
    }
    if asked.help {
        return Ok(asked);
    }
    let mut waiting: Vec<&Field> = action.input.iter().filter(|f| f.required).collect();
    waiting.retain(|f| !asked.input.contains_key(&f.name));
    let mut waiting = waiting.into_iter().peekable();
    for arg in loose {
        let Some(f) = waiting.peek() else {
            return Err(tv("err.extra", &[("value", &arg)]));
        };
        put(&mut asked.input, f, arg)?;
        // a list takes everything that is left
        if !matches!(f.kind, Kind::List(_)) {
            waiting.next();
        }
    }
    let missing: Vec<String> = waiting
        .filter(|f| !asked.input.contains_key(&f.name))
        .map(|f| format!("--{}", f.flag))
        .collect();
    if !missing.is_empty() {
        return Err(tv("err.missing", &[("all", &missing.join(", "))]));
    }
    if action.takes_file() && !asked.sends && !asked.input.contains_key("source") {
        return Err(t("err.no-file").into());
    }
    if asked.sends && action.field("name").is_some() && !asked.input.contains_key("name") {
        return Err(t("err.no-name").into());
    }
    Ok(asked)
}

fn put(input: &mut Map<String, Value>, f: &Field, text: &str) -> Result<(), String> {
    let text = match f.kind {
        Kind::Text | Kind::List(_) | Kind::Object(_) | Kind::Json => long(text)?,
        _ => text.to_string(),
    };
    let next = match &f.kind {
        // a text that looks like a list is a text, but for "[]": there is no other way to say none of them in one flag
        Kind::List(of) if !of.is_text() || text == "[]" => {
            whole_list(&f.kind, &text).map_or_else(|| value_of(f, &text), Ok)?
        }
        _ => value_of(f, &text)?,
    };
    match (input.get_mut(&f.name), next) {
        (Some(Value::Array(all)), Value::Array(more)) => all.extend(more),
        (_, next) => {
            input.insert(f.name.clone(), next);
        }
    }
    Ok(())
}

fn unknown(action: &Action, flag: &str) -> String {
    let near = nearest(
        flag.trim_start_matches('-'),
        action.input.iter().map(|f| f.flag.as_str()),
    );
    let near = near.map(|n| format!("--{n}"));
    with_near(tv("err.unknown-flag", &[("flag", &flag)]), near.as_deref())
}

pub fn with_near(message: String, near: Option<&str>) -> String {
    match near {
        Some(near) => format!("{message} {}", tv("err.near", &[("name", &near)])),
        None => message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn action() -> Action {
        serde_json::from_value(json!({
            "id": "task.create", "title": "", "about": "", "effect": "write", "command": "task.create", "by": null, "not": null,
            "input": [
                { "name": "project", "flag": "project", "kind": { "is": "project" }, "about": "", "required": true, "nullable": false },
                { "name": "title", "flag": "title", "kind": { "is": "text" }, "about": "", "required": false, "nullable": false },
                { "name": "priority", "flag": "priority", "kind": { "is": "choice", "of": ["high", "low"] }, "about": "", "required": false, "nullable": true },
                { "name": "labels", "flag": "labels", "kind": { "is": "list", "of": { "is": "text" } }, "about": "", "required": false, "nullable": false },
                { "name": "order", "flag": "order", "kind": { "is": "number" }, "about": "", "required": false, "nullable": false },
                { "name": "base_body", "flag": "base_body", "kind": { "is": "text" }, "about": "", "required": false, "nullable": false },
                { "name": "isOpen", "flag": "is-open", "kind": { "is": "flag" }, "about": "", "required": false, "nullable": false },
                { "name": "columns", "flag": "columns", "kind": { "is": "list", "of": { "is": "object", "of": [
                    { "name": "moveTo", "flag": "move-to", "kind": { "is": "text" }, "about": "", "required": false, "nullable": false }
                ] } }, "about": "", "required": false, "nullable": false },
            ],
        }))
        .expect("an action")
    }
    fn go(args: &[&str]) -> Result<Value, String> {
        let args: Vec<String> = args.iter().map(ToString::to_string).collect();
        parse(&action(), &args).map(|a| Value::Object(a.input))
    }

    #[test]
    fn flags_become_the_input() {
        let got = go(&[
            "loja",
            "--title=Uma ação",
            "--labels",
            "a",
            "--labels",
            "[b]",
            "--order",
            "-1.5",
            "--is-open",
            "--base-body",
            "",
        ]);
        let want = json!({ "title": "Uma ação", "labels": ["a", "[b]"], "order": -1.5, "isOpen": true, "base_body": "", "project": "loja" });
        assert_eq!(got.unwrap(), want);
        assert_eq!(go(&["--project", "x", "--order", "3"]).unwrap()["order"], json!(3));
        assert!(go(&["x", "--order", "3"]).unwrap()["order"].is_i64());
    }

    #[test]
    fn nothing_and_none_are_said() {
        let got = go(&["x", "--priority", "null", "--no-is-open", "--no-labels"]).unwrap();
        assert_eq!(
            got,
            json!({ "priority": null, "isOpen": false, "labels": [], "project": "x" })
        );
        assert_eq!(go(&["x", "--no-priority"]).unwrap()["priority"], Value::Null);
        assert_eq!(go(&["x", "--title", "null"]).unwrap()["title"], "null");
        assert!(go(&["x", "--no-title"]).is_err());
    }

    #[test]
    fn json_takes_the_names_of_the_flags() {
        let one = go(&[
            "x",
            "--columns",
            r#"{"move-to":"a"}"#,
            "--columns",
            r#"{"move_to":"b"}"#,
        ])
        .unwrap();
        assert_eq!(one["columns"], json!([{ "moveTo": "a" }, { "moveTo": "b" }]));
        let whole = go(&["x", "--columns", r#"[{"moveTo":"a"}]"#]).unwrap();
        assert_eq!(whole["columns"], json!([{ "moveTo": "a" }]));
        assert!(go(&["x", "--columns", "{no"]).is_err());
    }

    #[test]
    fn what_is_wrong_is_said() {
        let said = |args: &[&str]| go(args).unwrap_err();
        assert!(said(&["x", "--titel", "a"]).contains("--title"));
        assert!(said(&["x", "--order", "soon"]).contains("order"));
        assert!(said(&["x", "--priority", "max"]).contains("high, low"));
        assert!(said(&["--title", "a"]).contains("--project"));
        assert!(said(&["x", "y"]).contains('y'));
        assert!(said(&["x", "--title"]).contains("title"));
        assert!(said(&["x", "--title", "--order"]).contains("title"));
        assert!(said(&["x", "-t"]).contains("-t"));
    }

    #[test]
    fn a_text_can_come_from_a_file() {
        let dir = tempfile::tempdir().expect("a folder");
        let file = dir.path().join("text.md");
        fs::write(&file, "um\ndois\n").expect("written");
        let got = go(&["x", "--title", &format!("@{}", file.display())]).unwrap();
        assert_eq!(got["title"], "um\ndois\n");
        assert_eq!(go(&["x", "--title", "@@ana"]).unwrap()["title"], "@ana");
        assert!(go(&["x", "--title", "@/not/there"]).is_err());
    }
}
