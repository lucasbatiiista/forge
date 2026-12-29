//! Comments on a task: `tasks/comments/<task>/<when>-<who>.md`, one file per comment, YAML frontmatter and the text in
//! markdown as the body; `<task>` is the name of the task's file. One file per comment, so two machines commenting on the
//! same task never conflict in the sync. Deleting a task keeps its comments, so Undo brings the task back whole.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Value, json};

use super::{
    activity::{self, task_title_in},
    areas::scope,
    names::{
        comment_folders, comment_owners, comment_slug, find_comment_file, find_task_file, free_slug, id_of,
        is_comment_id, is_task_id,
    },
    tasks::{author, body_in},
};
use crate::{
    clock,
    config::machine_name,
    disk,
    error::*,
    formats::yaml,
    ids::new_id,
    maker,
    text::{collate, front_matter, len, quoted, trim, trim_end},
};

const BODY_MAX: usize = 20_000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub machine: String,
    pub created: String,
    pub edited: Option<String>,
    /// The agent that wrote it, for the author; none: the author.
    pub made_by: Option<String>,
    pub body: String,
}

fn tasks_dir(home: &Path, id: &str, tid: &str) -> Result<PathBuf> {
    let dir = scope(home, id)?.join("tasks");
    if is_task_id(tid) {
        Ok(dir)
    } else {
        not_found(format!("no task \"{tid}\""))
    }
}

/// The folders with the task's comments; one, but for what two machines did apart.
fn folders(tasks: &Path, tid: &str) -> Vec<PathBuf> {
    comment_folders(tasks, tid)
        .iter()
        .map(|d| tasks.join("comments").join(d))
        .collect()
}

fn comment_file(tasks: &Path, tid: &str, cid: &str) -> Result<PathBuf> {
    find_comment_file(&folders(tasks, tid), cid).map_or_else(|| not_found(format!("no comment \"{cid}\"")), Ok)
}

fn parse(cid: &str, text: &str) -> Option<Comment> {
    let (head, body) = front_matter(text)?;
    let fm = yaml::parse(head).ok()?;
    let word = |k: &str| fm[k].as_str().unwrap_or_default().to_string();
    Some(Comment {
        id: cid.into(),
        author: word("author"),
        machine: word("machine"),
        created: word("created"),
        edited: Some(word("edited")).filter(|e| !e.is_empty()),
        made_by: maker::made_by_in(fm.get("made_by")),
        body: body_in(body),
    })
}

fn render(c: &Comment, task: &str) -> String {
    let mut head = vec![
        ("id", c.id.as_str()),
        ("task", task),
        ("author", &c.author),
        ("machine", &c.machine),
    ];
    head.push(("created", &c.created));
    head.extend(c.edited.as_deref().map(|e| ("edited", e)));
    head.extend(c.made_by.as_deref().map(|m| ("made_by", m)));
    let head: Vec<String> = head.into_iter().map(|(k, v)| format!("{k}: {}", quoted(v))).collect();
    format!("---\n{}\n---\n\n{}\n", head.join("\n"), c.body)
}

fn clean_body(body: &Value) -> Result<String> {
    match body.as_str() {
        Some(b) if len(b) > BODY_MAX => invalid(format!("a comment takes up to {BODY_MAX} characters")),
        Some(b) if !trim(b).is_empty() => Ok(trim_end(b).to_string()),
        _ => invalid("a comment needs text"),
    }
}

pub fn list(home: &Path, id: &str, tid: &str) -> Result<Vec<Comment>> {
    let mut out: Vec<Comment> = Vec::new();
    for dir in folders(&tasks_dir(home, id, tid)?, tid) {
        for f in disk::markdown(&dir) {
            let text = disk::text(&dir.join(&f));
            let comment = id_of(&f, &text, is_comment_id).and_then(|cid| parse(&cid, &text));
            if let Some(c) = comment.filter(|c| !out.iter().any(|x| x.id == c.id)) {
                out.push(c);
            }
        }
    }
    out.sort_by(|a, b| collate(&a.created, &b.created).then_with(|| collate(&a.id, &b.id)));
    Ok(out)
}

/// How many each task of the folder has.
pub fn counts(tasks: &Path) -> HashMap<String, usize> {
    let count = |d: &String| disk::markdown(&tasks.join("comments").join(d)).len();
    comment_owners(tasks)
        .into_iter()
        .map(|(task, dirs)| (task, dirs.iter().map(count).sum()))
        .collect()
}

/// An id, a date and an author are taken only to restore a comment just deleted (Undo).
pub fn add(home: &Path, id: &str, tid: &str, input: &Value) -> Result<Comment> {
    let tasks = tasks_dir(home, id, tid)?;
    let Some(task) = find_task_file(&tasks, tid) else {
        return not_found(format!("no task \"{tid}\""));
    };
    let dirs = folders(&tasks, tid);
    let restored = input["id"]
        .as_str()
        .filter(|c| is_comment_id(c) && find_comment_file(&dirs, c).is_none());
    let kept = |k: &str| {
        restored
            .and_then(|_| input[k].as_str())
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let c = Comment {
        id: restored.map_or_else(|| new_id('c'), Into::into),
        author: kept("author").unwrap_or_else(|| author(home)),
        machine: kept("machine").unwrap_or_else(|| machine_name(home)),
        created: kept("created").unwrap_or_else(|| clock::iso_local(&clock::now())),
        edited: None,
        made_by: maker::agent_now().or_else(|| restored.and_then(|_| maker::made_by_in(input.get("madeBy")))),
        body: clean_body(&input["body"])?,
    };
    let dir = dirs.into_iter().next().unwrap_or_else(|| {
        let root = tasks.join("comments");
        let stem = task.file_stem().unwrap_or_default().to_string_lossy();
        root.join(free_slug(&root, &stem, ""))
    });
    fs::create_dir_all(&dir)?;
    fs::write(
        dir.join(free_slug(&dir, &comment_slug(&c.created, &c.author), ".md")),
        render(&c, tid),
    )?;
    let kind = if restored.is_some() {
        "comment.restored"
    } else {
        "comment.added"
    };
    activity::log(
        home,
        id,
        json!({ "kind": kind, "ref": { "task": tid, "title": task_title_in(&task) } }),
    );
    Ok(c)
}

fn log(home: &Path, id: &str, tid: &str, tasks: &Path, kind: &str) {
    let title = find_task_file(tasks, tid).and_then(|f| task_title_in(&f));
    activity::log(
        home,
        id,
        json!({ "kind": kind, "ref": { "task": tid, "title": title } }),
    );
}

pub fn edit(home: &Path, id: &str, tid: &str, cid: &str, input: &Value) -> Result<Comment> {
    let tasks = tasks_dir(home, id, tid)?;
    let file = comment_file(&tasks, tid, cid)?;
    let Some(mut c) = parse(cid, &disk::read(&file)?) else {
        return invalid("the comment file is malformed");
    };
    c.body = clean_body(&input["body"])?;
    c.edited = Some(clock::iso_local(&clock::now()));
    fs::write(&file, render(&c, tid))?;
    log(home, id, tid, &tasks, "comment.edited");
    Ok(c)
}

/// The comment as it was, for Undo.
pub fn delete(home: &Path, id: &str, tid: &str, cid: &str) -> Result<Comment> {
    let tasks = tasks_dir(home, id, tid)?;
    let file = comment_file(&tasks, tid, cid)?;
    let c = parse(cid, &disk::read(&file)?);
    fs::remove_file(&file)?;
    log(home, id, tid, &tasks, "comment.deleted");
    if let Some(dir) = file.parent() {
        let _ = fs::remove_dir(dir); // only when it was the last one
    }
    Ok(c.unwrap_or_else(|| Comment {
        id: cid.into(),
        ..Comment::default()
    }))
}

/// Changes when any task's comments change.
pub fn signature(tasks: &Path) -> String {
    let root = tasks.join("comments");
    if !root.exists() {
        return String::new();
    }
    let mut n = 0;
    let mut newest = disk::mtime(&root);
    for dir in disk::names(&root).iter().map(|d| root.join(d)) {
        newest = newest.max(disk::mtime(&dir));
        for f in disk::names(&dir) {
            n += 1;
            newest = newest.max(disk::mtime(&dir.join(f)));
        }
    }
    format!("{n}:{newest}")
}
