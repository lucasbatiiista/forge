//! A project's summary (a headline and a short text) written by the AI chosen in the settings, from the project's own data;
//! `summary_run` runs and saves it.
//!
//! Always sent: the project, its open and recently done tasks, and an index of what else exists. The model reads the
//! activity log, a task with its comments, a note or a repo's history only when it needs to, through tools that only read.
//! The previous summary is not sent: the model writes from the facts each time, so that an old mistake is never carried
//! forward. Of the repos, only the history (commits and file names), never what the files have.

use std::{path::Path, time::Duration};

use jiff::Timestamp;
use serde_json::{Value, json};

use super::{
    activity, comments, notes,
    project::pulse_file,
    pulse,
    settings::{self, expand},
    tasks::{self, Board, Category, Task},
};
use crate::{
    clock, disk,
    error::*,
    llm::{
        api::{LlmConfig, Tool},
        ask,
    },
    prompts::{fill, whole},
    re, system,
    text::{collate, cut, one_line, task_label, trim},
};

const DAY: i64 = 86_400_000;
/// Of a title that stands for a description.
const LABEL_MAX: usize = 300;

fn git(cwd: &str, args: &[&str]) -> Result<String> {
    let options = system::Options {
        cwd: Some(&expand(cwd)),
        env: &[("GIT_TERMINAL_PROMPT", Some("0"))],
        timeout: Some(Duration::from_secs(10)),
        ..Default::default()
    };
    let ran = system::run("git", args, &options);
    if ran.ok {
        return Ok(ran.out);
    }
    let why = cut(&ran.why, 200);
    Err(Error::new(
        Code::Unavailable,
        if why.is_empty() { "git failed" } else { why },
    ))
}

fn status_of(board: &Board, column: &str) -> String {
    if column.is_empty() {
        return "No status".into();
    }
    let Some(c) = board.columns.iter().find(|c| c.id == column) else {
        return column.into();
    };
    let name = c.name.as_deref().unwrap_or(match c.id.as_str() {
        "todo" => "To do",
        "doing" => "Doing",
        "done" => "Done",
        id => id,
    });
    format!("{name} ({})", c.category.as_str())
}
fn is_done(board: &Board, t: &Task) -> bool {
    let column = board.columns.iter().find(|c| c.id == t.column);
    column.is_some_and(|c| c.category == Category::Done)
}

/// Each repo and its folder on this machine.
fn repos(home: &Path, id: &str) -> Result<Vec<(String, Option<String>)>> {
    let repos = settings::read(home, id)?.repos;
    Ok(repos
        .into_iter()
        .map(|r| (r.name, r.path.filter(|_| r.found)))
        .collect())
}

// ---------- what it can read ----------

/// Name, what it is for, and its input. Only of this project, and nothing of another.
pub fn definitions() -> [(&'static str, &'static str, Value); 5] {
    let text = json!({ "type": "string" });
    [
        (
            "read_activity",
            "The project's activity log, newest first: tasks created, edited, moved, deleted; comments; notes created, edited, renamed, moved, deleted; status, deadline and settings changes. Use it to tell what changed recently or what was dropped.",
            json!({ "type": "object", "properties": {
                "since": { "type": "string", "description": "only events on or after this date, YYYY-MM-DD" },
                "limit": { "type": "integer", "description": "how many events, 1 to 100 (default 40)" },
            }}),
        ),
        (
            "read_task",
            "One task in full: its whole description and its comments (newest first). Use the id from the data.",
            json!({
                "type": "object",
                "properties": { "task": { "type": "string", "description": "the task id" } },
                "required": ["task"],
            }),
        ),
        (
            "read_note",
            "The text of one of the project's notes, by its path from the index.",
            json!({ "type": "object", "properties": { "path": text }, "required": ["path"] }),
        ),
        (
            "search_notes",
            "Search the project's notes (titles and text) for a word or phrase; returns matching notes and lines.",
            json!({ "type": "object", "properties": { "query": text }, "required": ["query"] }),
        ),
        (
            "repo_log",
            "A repo's recent git history on this machine: commits (date, author, message) and the names of the files each changed. Never file contents. Only for repos cloned here.",
            json!({
                "type": "object",
                "properties": {
                    "repo": { "type": "string", "description": "the repo name from the index" },
                    "limit": { "type": "integer", "description": "how many commits, 1 to 30 (default 15)" },
                },
                "required": ["repo"],
            }),
        ),
    ]
}

/// A number the model gives, or the usual one.
fn count(v: &Value, usual: i64, max: i64) -> usize {
    let n = v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).unwrap_or(0.0) as i64;
    (if n == 0 { usual } else { n }).clamp(1, max) as usize
}

pub fn read(home: &Path, id: &str, tool: &str, input: &Value) -> Result<String> {
    let text = |k: &str| input[k].as_str().unwrap_or_default();
    match tool {
        "read_activity" => {
            let from = input["since"].as_str().and_then(clock::parse);
            let events = activity::read(home, id, count(&input["limit"], 40, 100), None);
            let kept = events.iter().filter(|e| {
                from.is_none_or(|from| e["at"].as_str().and_then(clock::parse).is_some_and(|at| at >= from))
            });
            let lines: Vec<String> = kept.map(event).collect();
            Ok(if lines.is_empty() {
                "no events".into()
            } else {
                lines.join("\n")
            })
        }
        "read_task" => {
            let board = tasks::board(home, id)?;
            let Some(t) = board.tasks.iter().find(|t| t.id == text("task")) else {
                return Ok("no such task".into());
            };
            let comments: Vec<String> = comments::list(home, id, &t.id)?
                .iter()
                .take(20)
                .map(|c| {
                    let author = if c.author.is_empty() { "someone" } else { &c.author };
                    format!("- {} {author}: {}", cut(&c.created, 10), cut(&c.body, 1000))
                })
                .collect();
            let due = t.due.as_ref().map_or_else(String::new, |d| format!(" · due {d}"));
            Ok([
                format!("{} · {}{due}", label(t), status_of(&board, &t.column)),
                if t.body.is_empty() {
                    "(no description)".into()
                } else {
                    t.body.clone()
                },
                if comments.is_empty() {
                    "No comments.".into()
                } else {
                    format!("Comments:\n{}", comments.join("\n"))
                },
            ]
            .join("\n\n"))
        }
        "read_note" => {
            let body = notes::read(home, id, &input["path"])?.body;
            Ok(if body.is_empty() { "(empty note)".into() } else { body })
        }
        "search_notes" => {
            let hits = notes::search(home, id, text("query"))?;
            let lines: Vec<String> = hits
                .iter()
                .take(20)
                .map(|h| format!("{} ({}): {}", h.title, h.path, h.snippet))
                .collect();
            Ok(if lines.is_empty() {
                "no matches".into()
            } else {
                lines.join("\n")
            })
        }
        "repo_log" => {
            let Some((_, path)) = repos(home, id)?.into_iter().find(|(name, _)| name == text("repo")) else {
                return Ok("no such repo".into());
            };
            let Some(path) = path else {
                return Ok("this repo is not cloned on this machine".into());
            };
            let many = format!("-{}", count(&input["limit"], 15, 30));
            let branch = git(&path, &["rev-parse", "--abbrev-ref", "HEAD"])?;
            let log = git(
                &path,
                &["log", &many, "--date=short", "--format=%n%ad %an: %s", "--name-status"],
            )?;
            Ok(format!("branch {}\n{}", trim(&branch), trim(&log)))
        }
        _ => not_found(format!("unknown tool \"{tool}\"")),
    }
}
fn event(e: &Value) -> String {
    let text = |v: &Value| v.as_str().map(str::to_string);
    let what = text(&e["ref"]["title"])
        .or_else(|| text(&e["ref"]["path"]))
        .unwrap_or_default();
    let (from, to) = (text(&e["from"]), text(&e["to"]));
    let filled = |s: &Option<String>| s.as_ref().is_some_and(|s| !s.is_empty());
    let moved = if filled(&from) || filled(&to) {
        let side = |s: Option<String>| s.unwrap_or_else(|| "-".into());
        format!(" ({} -> {})", side(from), side(to))
    } else {
        String::new()
    };
    let fields: Vec<&str> = e["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let fields = if fields.is_empty() {
        String::new()
    } else {
        format!(" [{}]", fields.join(", "))
    };
    let times = e["n"].as_u64().map_or_else(String::new, |n| format!(" x{n}"));
    let (at, kind) = (
        e["at"].as_str().unwrap_or_default(),
        e["kind"].as_str().unwrap_or_default(),
    );
    format!("{} {kind} {what}{moved}{fields}{times}", cut(at, 16))
}
fn label(t: &Task) -> String {
    task_label(&t.title, &t.body, LABEL_MAX)
}

// ---------- what it is asked ----------

fn day_of(ms: i64) -> String {
    let at = Timestamp::from_millisecond(ms).unwrap_or(Timestamp::UNIX_EPOCH);
    cut(&clock::iso_utc(at), 10).into()
}
/// What is not there is left out.
fn full(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.retain(|_, v| !v.is_null());
    }
    v
}
fn text_or_null(s: &str) -> Value {
    if s.is_empty() { Value::Null } else { json!(s) }
}

/// The instructions and the project's data.
pub fn question(home: &Path, id: &str, lang: &str) -> Result<(String, String)> {
    let p = pulse::parse(&disk::text(&pulse_file(home, id)?));
    let board = tasks::board(home, id)?;
    let description = settings::read(home, id)?.description;
    let (mut done, open): (Vec<&Task>, Vec<&Task>) = board.tasks.iter().partition(|t| is_done(&board, t));
    done.sort_by(|a, b| collate(&b.updated, &a.updated));
    done.truncate(8);
    let task = |t: &&Task| {
        full(json!({
            "id": t.id,
            "title": label(t),
            "status": status_of(&board, &t.column),
            "priority": t.priority,
            "due": t.due,
            "labels": Some(&t.labels).filter(|l| !l.is_empty()),
            "checklist": tasks::checklist(&t.body).map(|(done, total)| format!("{done}/{total}")),
            "notes": text_or_null(cut(&t.body, 300)),
            "comments": t.comments.filter(|n| *n > 0),
            "updated": text_or_null(&t.updated),
        }))
    };

    // what else exists, for the tools to open
    let now = clock::now().timestamp().as_millisecond();
    let events = activity::read(home, id, 500, None);
    let within = |days: i64| {
        let recent = |e: &&Value| {
            e["at"]
                .as_str()
                .and_then(clock::parse)
                .is_some_and(|at| now - at < days * DAY)
        };
        events.iter().filter(recent).collect::<Vec<_>>()
    };
    let recent = within(30);
    let mut listed = notes::list(home, id)?.entries;
    listed.retain(|n| n.kind == "note");
    listed.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    let repos: Vec<Value> = repos(home, id)?
        .into_iter()
        .map(|(name, path)| {
            let last = path.as_ref().and_then(|p| git(p, &["log", "-1", "--format=%cs"]).ok());
            let last = last.map(|l| trim(&l).to_string()).filter(|l| !l.is_empty());
            full(json!({ "name": name, "clonedHere": path.is_some(), "lastCommit": last }))
        })
        .collect();
    let data = json!({
        "today": day_of(now),
        "project": full(json!({
            "name": p.name.as_deref().unwrap_or(id),
            "description": text_or_null(&description),
            "status": p.status,
            "waitingOn": p.waiting_on,
            "deadline": p.deadline,
        })),
        "openTasks": open.iter().map(task).collect::<Vec<_>>(),
        "recentlyDone": done.iter().map(task).collect::<Vec<_>>(),
        "index": {
            "activity": full(json!({
                "last7Days": within(7).len(),
                "last30Days": recent.len(),
                "lastAt": recent.first().map(|e| &e["at"]),
                "logStarted": activity::since(home, id),
            })),
            "notes": listed.iter().take(40).map(|n| json!({
                "title": n.title, "path": n.path, "updated": day_of(n.mtime as i64),
            })).collect::<Vec<_>>(),
            "notesTotal": listed.len(),
            "repos": repos,
        },
    });
    let language = if lang == "pt" {
        "Brazilian Portuguese"
    } else {
        "English"
    };
    let mut out = Vec::new();
    let format = serde_json::ser::PrettyFormatter::with_indent(b" ");
    serde::Serialize::serialize(&data, &mut serde_json::Serializer::with_formatter(&mut out, format))
        .map_err(|e| Error::new(Code::Invalid, e.to_string()))?;
    let user = format!("Project data:\n{}", String::from_utf8_lossy(&out));
    Ok((fill(whole("summary"), &[("language", &language)]), user))
}

pub struct Draft {
    pub headline: String,
    pub summary: String,
    pub used: Vec<String>,
}

/// Asks and waits: up to minutes.
pub fn draft(home: &Path, id: &str, lang: &str, config: &LlmConfig) -> Result<Draft> {
    let (system, mut user) = {
        let _turn = crate::actions::reading();
        question(home, id, lang)?
    };
    if matches!(config, LlmConfig::Api(c) if re!("(?i)qwen3").is_match(&c.model)) {
        user += "\n/no_think"; // it skips its long reasoning, for a short job like this
    }
    let tools: Vec<Tool> = definitions()
        .into_iter()
        .map(|(name, description, parameters)| Tool {
            name,
            description,
            parameters,
            run: Box::new(move |input| read(home, id, name, input)),
        })
        .collect();
    let answered = ask::json(home, config, &system, &user, &tools, &["--summary", id])?;
    let pick = |a: &str, b: &str| {
        let text = |k: &str| answered.out.get(k).and_then(Value::as_str);
        text(a).or_else(|| text(b)).unwrap_or_default().to_string()
    };
    let headline = one_line(&pick("title", "headline"));
    let headline = cut(headline.strip_suffix('.').unwrap_or(&headline), 160).to_string();
    let summary = cut(trim(&pick("summary", "description")), 2000).to_string();
    if headline.is_empty() && summary.is_empty() {
        return Err(Error::new(Code::BadAnswer, "the model's answer was empty"));
    }
    Ok(Draft {
        headline,
        summary,
        used: answered.used,
    })
}
