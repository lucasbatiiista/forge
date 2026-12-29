//! One operation per line, `{ "op", "args", "agent" }`; `"$1"` stands for the id the first line returned, `"@1"` for all of it.

mod agents;
#[cfg(unix)]
mod build;
mod flow;
mod notes;
mod projects;
mod rest;
mod settings;
#[cfg(unix)]
mod talk;
mod tools;

use std::path::Path;

use forge_engine::{
    error::{Error, not_found},
    maker,
};
use serde_json::{Value, json};

fn fill(v: &mut Value, results: &[Value]) {
    match v {
        Value::String(s) if s.starts_with('$') => {
            if let Some(r) = s[1..].parse::<usize>().ok().and_then(|n| results.get(n - 1)) {
                *v = if r["id"].is_string() {
                    r["id"].clone()
                } else {
                    r.clone()
                };
            }
        }
        Value::String(s) if s.starts_with('@') => {
            if let Some(r) = s[1..].parse::<usize>().ok().and_then(|n| results.get(n - 1)) {
                *v = r.clone();
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| fill(x, results)),
        Value::Object(o) => o.values_mut().for_each(|x| fill(x, results)),
        _ => {}
    }
}

pub fn lines(steps: &str) -> impl Iterator<Item = &str> {
    steps.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("//"))
}

pub fn run(home: &Path, steps: &str) -> String {
    let mut results: Vec<Value> = Vec::new();
    let mut out = String::new();
    for line in lines(steps) {
        let mut step: Value = serde_json::from_str(line).expect("JSON");
        fill(&mut step["args"], &results);
        let op = step["op"].as_str().expect("op").to_string();
        let done = maker::as_agent(step["agent"].as_str(), || {
            let areas = [
                projects::run,
                notes::run,
                settings::run,
                rest::run,
                #[cfg(unix)]
                build::run,
                flow::run,
                agents::run,
                #[cfg(unix)] // its stand-ins for the agents are scripts
                talk::run,
                tools::run,
            ];
            areas
                .iter()
                .find_map(|run| run(home, &op, &step["args"]))
                .unwrap_or_else(|| not_found(format!("no operation {op}")))
        });
        let value =
            done.unwrap_or_else(|Error { code, message, .. }| json!({ "error": code.as_str(), "message": message }));
        out += &format!("{value}\n");
        results.push(value);
    }
    out
}
