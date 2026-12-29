//! Every line of the corpus is what Bun did with that input (scripts/corpus.ts). `CORPUS` names another folder, for a
//! check against real files that never enter the repository.

use std::{fs, path::PathBuf};

use forge_engine::formats::{toml, yaml};
use serde_json::{Map, Value};

fn rows(name: &str) -> Vec<Value> {
    let dir = std::env::var("CORPUS").map_or_else(
        |_| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/corpus")),
        PathBuf::from,
    );
    let text = fs::read_to_string(dir.join(name)).expect("corpus");
    // half a surrogate pair is text in JavaScript and cannot exist in Rust
    text.lines()
        .filter(|l| !l.contains("\\ud800"))
        .map(|l| serde_json::from_str(l).expect(l))
        .collect()
}

/// None: holds something JSON cannot carry (NaN, infinity, -0), which no file of Forge has.
fn plain(v: &Value) -> Option<Value> {
    Some(match v {
        Value::Array(a) => Value::Array(
            a.iter()
                .filter(|x| x["$"] != "undefined")
                .map(plain)
                .collect::<Option<_>>()?,
        ),
        Value::Object(o) if o.contains_key("$") => return None,
        Value::Object(o) => Value::Object(
            o["$o"]
                .as_array()?
                .iter()
                .filter(|e| e[1]["$"] != "undefined")
                .map(|e| Some((e[0].as_str()?.to_string(), plain(&e[1])?)))
                .collect::<Option<Map<_, _>>>()?,
        ),
        v => v.clone(),
    })
}

fn report(bad: Vec<String>, all: usize) {
    assert!(
        bad.is_empty(),
        "{} of {all} differ:\n{}",
        bad.len(),
        bad[..bad.len().min(60)].join("\n")
    );
}

#[test]
fn yaml_is_written_like_before() {
    let rows = rows("yaml-stringify.jsonl");
    let bad = rows
        .iter()
        .filter_map(|r| {
            let v = plain(&r[0]).filter(|_| r[1] == 2)?; // the only indentation Forge writes
            let got = yaml::stringify(&v);
            (got != r[2].as_str()?).then(|| format!("{} -> {got:?}, was {}", r[0], r[2]))
        })
        .collect();
    report(bad, rows.len());
}

/// Read otherwise here, and written by nobody: Forge puts quotes around all of these.
fn is_known(text: &str) -> bool {
    text.contains('\u{feff}')
        || [",a", "k: ,a", "- ,a", "[?]", "{k: ?}", "[|]", "{k: |}", "[>]", "{k: >}"].contains(&text)
}

fn reads(name: &str, parse: fn(&str) -> Result<Value, String>) {
    let rows = rows(name);
    let bad = rows
        .iter()
        .filter(|r| !is_known(r[0].as_str().unwrap_or_default()))
        .filter_map(|r| {
            let got = parse(r[0].as_str()?);
            match (&got, r[1].get("ok")) {
                (Err(_), None) => None,
                (Ok(v), Some(was)) => {
                    let was = plain(was)?;
                    (serde_json::to_string(v).ok() != serde_json::to_string(&was).ok())
                        .then(|| format!("{} -> {v}, was {was}", r[0]))
                }
                _ => Some(format!("{} -> {got:?}, was {}", r[0], r[1])),
            }
        })
        .collect();
    report(bad, rows.len());
}

#[test]
fn yaml_is_read_like_before() {
    reads("yaml-parse.jsonl", yaml::parse);
}

#[test]
fn toml_is_read_like_before() {
    reads("toml-parse.jsonl", toml::parse);
}
