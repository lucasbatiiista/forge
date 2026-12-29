//! The activity log: every change leaves a trace, deletions included.
//! One JSON Lines file per day per machine, in the scope's own folder: `activity/<YYYY-MM-DD>-<machine>.jsonl`. A machine
//! only ever writes its own files, so the sync never conflicts on it. Kept forever. Repeated edits of the same item on
//! the same machine within 10 minutes merge into one event.

use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use jiff::ZonedDateTime;
use serde_json::{Map, Value, json};

use super::areas::scope_root;
use crate::{clock, config, disk, formats::yaml, maker, re, text};

const MERGE_MS: i64 = 10 * 60_000;
const MERGES: [&str; 4] = ["task.edited", "note.edited", "comment.edited", "file.added"];
/// What the user decides on an intent may come through an agent's chat: its `via` says so, and it is not the agent's.
const USERS: [&str; 20] = [
    "intent.building",
    "unit.approved",
    "unit.changes",
    "repo.created",
    "closing.approved",
    "closing.changes",
    "intent.closed",
    "intent.profile",
    "intent.dividing",
    "intent.kept_one",
    "intent.answered",
    "intent.commented",
    "intent.level",
    "intent.approved",
    "intent.changes",
    "intent.split",
    "intent.canceled",
    "intent.reopened",
    "intent.released",
    "intent.held",
];

pub fn activity_dir(home: &Path, id: &str) -> Option<PathBuf> {
    Some(scope_root(home, id).ok()?.join("activity"))
}

/// Drops empty keys so the lines stay short. A `null` outside `ref` says that something was removed, and stays.
fn clean(ev: Value) -> Map<String, Value> {
    let Value::Object(ev) = ev else { return Map::new() };
    ev.into_iter()
        .filter_map(|(k, v)| match v {
            Value::Array(a) if a.is_empty() => None,
            Value::Object(r) if k == "ref" => {
                let r: Map<_, _> = r.into_iter().filter(|(_, x)| !x.is_null() && x != "").collect();
                (!r.is_empty()).then_some((k, Value::Object(r)))
            }
            v => Some((k, v)),
        })
        .collect()
}

fn parse(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line)
        .ok()
        .filter(|o| o["at"].is_string() && o["kind"].is_string())
}

fn same_ref(a: &Value, b: &Value) -> bool {
    let key = |r: &Value| {
        if r["task"].is_null() {
            r["path"].clone()
        } else {
            r["task"].clone()
        }
    };
    key(a) == key(b)
}
fn folder_of(r: &Value) -> Option<&str> {
    r["path"]
        .as_str()
        .map(|p| p.rsplit_once('/').map_or("", |(dir, _)| dir))
}
fn millis(ev: &Value) -> i64 {
    ev["at"].as_str().and_then(clock::parse).unwrap_or(i64::MIN)
}

/// Writes one event: `{ kind, ref, from, to, fields }`. Never fails: a log that could not be written must never undo or
/// block the change it describes.
pub fn log(home: &Path, id: &str, ev: Value) {
    log_at(home, id, ev, &clock::now());
}

pub fn log_at(home: &Path, id: &str, ev: Value, now: &ZonedDateTime) {
    // conversations and constructions log outside the turn of an action
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let _ = write(home, id, ev, now);
}

fn write(home: &Path, id: &str, ev: Value, now: &ZonedDateTime) -> Option<()> {
    let machine = config::machine_name(home);
    let root = scope_root(home, id).ok()?;
    if !id.starts_with('_') && !root.exists() {
        return None;
    }
    let dir = root.join("activity");
    fs::create_dir_all(&dir).ok()?;
    let slug = Some(text::slug_cut(&machine, 40))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "machine".into());
    let file = dir.join(format!("{}-{slug}.jsonl", clock::day(now)));

    let kind = ev["kind"].as_str()?.to_string();
    let by = if USERS.contains(&kind.as_str()) {
        None
    } else {
        maker::agent_now().or_else(|| {
            let via = ev["ref"]["via"].as_str()?;
            (!via.is_empty() && via != "ui" && via != "cli").then(|| via.to_string())
        })
    };
    let at = clock::iso_utc(now.timestamp());
    let ev = clean(ev);

    if MERGES.contains(&kind.as_str())
        && let Ok(text) = disk::read(&file)
    {
        let mut lines: Vec<&str> = text.split('\n').filter(|l| !l.is_empty()).collect();
        if let Some(mut last) = lines.last().and_then(|l| parse(l)) {
            let r = ev.get("ref").unwrap_or(&Value::Null);
            let same = same_ref(&last["ref"], r) || (kind == "file.added" && folder_of(&last["ref"]) == folder_of(r));
            let recent = now.timestamp().as_millisecond() - millis(&last) < MERGE_MS;
            if last["kind"] == kind.as_str() && last["by"].as_str() == by.as_deref() && same && recent {
                let mut fields = last["fields"].as_array().cloned().unwrap_or_default();
                for f in ev.get("fields").and_then(Value::as_array).into_iter().flatten() {
                    if !fields.contains(f) {
                        fields.push(f.clone());
                    }
                }
                let n = last["n"].as_i64().unwrap_or(1) + 1;
                let mut merged = last["ref"].as_object().cloned().unwrap_or_default();
                merged.extend(r.as_object().cloned().unwrap_or_default());
                last["at"] = json!(at);
                last["ref"] = Value::Object(merged);
                if !fields.is_empty() {
                    last["fields"] = Value::Array(fields);
                }
                last["n"] = json!(n);
                let line = last.to_string();
                lines.pop();
                lines.push(&line);
                return fs::write(&file, format!("{}\n", lines.join("\n"))).ok();
            }
        }
    }
    let mut event = Map::new();
    event.insert("at".into(), json!(at));
    event.insert("machine".into(), json!(machine));
    if let Some(by) = by {
        event.insert("by".into(), json!(by));
    }
    event.extend(ev);
    let mut out = OpenOptions::new().create(true).append(true).open(&file).ok()?;
    out.write_all(format!("{}\n", Value::Object(event)).as_bytes()).ok()
}

fn is_day_file(name: &str) -> bool {
    re!(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]+\.jsonl$").is_match(name)
}

/// The scope's events, newest first, each with its `scope`. Reads day files from the newest until `limit` events older
/// than `before` are found (files of every machine). A broken line is skipped.
pub fn read(home: &Path, id: &str, limit: usize, before: Option<&str>) -> Vec<Value> {
    let Some(dir) = activity_dir(home, id).filter(|d| d.exists()) else {
        return Vec::new();
    };
    let cut = match before {
        Some(b) => clock::parse(b).unwrap_or(i64::MIN),
        None => i64::MAX,
    };
    let mut days: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in disk::names(&dir).into_iter().filter(|f| is_day_file(f)) {
        days.entry(f[..10].to_string()).or_default().push(f);
    }
    // what is said of an intent goes with it when the user deletes it, and comes back with it
    let work = dir.with_file_name("work");
    let mut there: HashMap<String, bool> = HashMap::new();
    let mut out: Vec<(i64, Value)> = Vec::new();
    // a day file can hold events a few hours past its local day; read one day beyond the limit to keep the order
    let mut extra = 1;
    for files in days.values().rev() {
        for f in files {
            for mut ev in disk::text(&dir.join(f)).split('\n').filter_map(parse) {
                let at = millis(&ev);
                let kept = ev["ref"]["intent"]
                    .as_str()
                    .filter(|i| !i.is_empty())
                    .is_none_or(|intent| {
                        *there
                            .entry(intent.to_string())
                            .or_insert_with(|| work.join(intent).exists())
                    });
                if at != i64::MIN && at < cut && kept {
                    ev["scope"] = json!(id);
                    out.push((at, ev));
                }
            }
        }
        if out.len() >= limit {
            if extra == 0 {
                break;
            }
            extra -= 1;
        }
    }
    // reversed first: of two events in the same millisecond, the one written last is the newest
    out.reverse();
    out.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    out.into_iter().take(limit).map(|(_, ev)| ev).collect()
}

/// Newest first across several scopes (the Home).
pub fn read_across(home: &Path, ids: &[String], limit: usize, before: Option<&str>) -> Vec<Value> {
    let mut out: Vec<Value> = ids.iter().flat_map(|id| read(home, id, limit, before)).collect();
    out.sort_by_key(|ev| std::cmp::Reverse(millis(ev)));
    out.truncate(limit);
    out
}

/// Changes when any of the scope's activity files changes.
pub fn signature(scope: &Path) -> String {
    let dir = scope.join("activity");
    let files: Vec<String> = disk::names(&dir).into_iter().filter(|f| is_day_file(f)).collect();
    let newest = files.iter().map(|f| disk::mtime(&dir.join(f))).fold(0.0, f64::max);
    if files.is_empty() {
        String::new()
    } else {
        format!("{}:{newest}", files.len())
    }
}

/// A task's title from its file, for events that only know the id (comments).
pub fn task_title_in(file: &Path) -> Option<String> {
    let text = disk::read(file).ok()?;
    let (head, body) = text::front_matter(&text)?;
    let title = match &yaml::parse(head).ok()?["title"] {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        _ => return None,
    };
    Some(text::task_label(&title, body, 120)).filter(|t| !t.is_empty())
}

/// When the scope's log starts: what happened before only the files' dates can tell.
pub fn since(home: &Path, id: &str) -> Option<String> {
    let dir = activity_dir(home, id)?;
    let files: Vec<String> = disk::names(&dir).into_iter().filter(|f| is_day_file(f)).collect();
    let day = files.first()?[..10].to_string();
    let first = files
        .iter()
        .filter(|f| f.starts_with(&day))
        .flat_map(|f| {
            disk::text(&dir.join(f))
                .split('\n')
                .filter_map(parse)
                .map(|ev| millis(&ev))
                .collect::<Vec<_>>()
        })
        .filter(|at| *at != i64::MIN)
        .min()?;
    Some(clock::iso_utc(jiff::Timestamp::from_millisecond(first).ok()?))
}
