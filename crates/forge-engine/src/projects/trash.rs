//! What was deleted on this machine and can come back: `local/trash/<kind>/<scope>/<stamp>/<its path>`. Notes and files put
//! their own there; tasks and comments, which are one file each, go through here.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::json;

use super::{
    activity::{self, task_title_in},
    areas::scope,
    names::{find_comment_file, find_task_file, free_slug, is_comment_id, is_task_id},
    notes::is_stamp,
};
use crate::{clock, disk, error::*, formats::yaml, ids::stamp, text::front_matter};

pub const KINDS: [&str; 5] = ["tasks", "comments", "notes", "files", "intents"];

pub(super) fn trash_of(home: &Path, kind: &str, id: &str) -> PathBuf {
    home.join("local").join("trash").join(kind).join(id)
}

/// One deletion.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Deleted {
    pub kind: &'static str,
    /// What brings it back.
    pub trash: String,
    pub path: String,
    pub title: Option<String>,
    pub deleted: f64,
}

/// A folder is what was deleted when it has other things than the folder that leads to one.
fn first_in(dir: &Path) -> Option<String> {
    let mut path = String::new();
    loop {
        let names = disk::names(&dir.join(&path));
        let mut shown = names.iter().filter(|n| !n.starts_with('.'));
        let (Some(name), None) = (shown.next(), shown.next()) else {
            return Some(path).filter(|p| !p.is_empty());
        };
        path = if path.is_empty() {
            name.clone()
        } else {
            format!("{path}/{name}")
        };
        if !dir.join(&path).is_dir() {
            return Some(path);
        }
    }
}

/// Newest first.
pub fn list(home: &Path, id: &str) -> Result<Vec<Deleted>> {
    scope(home, id)?;
    let mut out = Vec::new();
    for kind in KINDS {
        let root = trash_of(home, kind, id);
        for stamp in disk::folders(&root).into_iter().filter(|s| is_stamp(s)) {
            let dir = root.join(&stamp);
            let path = if kind == "intents" {
                disk::folders(&dir).into_iter().next()
            } else {
                first_in(&dir)
            };
            let Some(path) = path else { continue };
            let title = Some(path.as_str())
                .filter(|p| p.ends_with(".md"))
                .and_then(|p| task_title_in(&dir.join(p)));
            let deleted = disk::mtime(&dir);
            out.push(Deleted {
                kind,
                trash: stamp,
                path,
                title,
                deleted,
            });
        }
    }
    out.sort_by(|a, b| b.deleted.total_cmp(&a.deleted));
    Ok(out)
}

/// A copy of what is about to be deleted; the deletion is the caller's.
fn keep(home: &Path, kind: &str, id: &str, file: &Path, path: &str) -> Result<String> {
    let stamp = stamp();
    let to = trash_of(home, kind, id).join(&stamp).join(path);
    fs::create_dir_all(to.parent().unwrap_or(&to))?;
    fs::copy(file, to)?;
    Ok(stamp)
}

fn name_of(file: &Path) -> String {
    file.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// Its comments stay where they are, so it comes back whole.
pub fn delete_task(home: &Path, id: &str, tid: &str) -> Result<String> {
    let Some(file) = find_task_file(&scope(home, id)?.join("tasks"), tid) else {
        return not_found(format!("no task \"{tid}\""));
    };
    let stamp = keep(home, "tasks", id, &file, &name_of(&file))?;
    super::tasks::delete(home, id, tid)?;
    Ok(stamp)
}

pub fn delete_comment(home: &Path, id: &str, tid: &str, cid: &str) -> Result<String> {
    let tasks = scope(home, id)?.join("tasks");
    if !is_task_id(tid) {
        return not_found(format!("no task \"{tid}\""));
    }
    let dirs: Vec<PathBuf> = super::names::comment_folders(&tasks, tid)
        .iter()
        .map(|d| tasks.join("comments").join(d))
        .collect();
    let Some(file) = find_comment_file(&dirs, cid) else {
        return not_found(format!("no comment \"{cid}\""));
    };
    let folder = name_of(file.parent().unwrap_or(&tasks));
    let stamp = keep(home, "comments", id, &file, &format!("{folder}/{}", name_of(&file)))?;
    super::comments::delete(home, id, tid, cid)?;
    Ok(stamp)
}

/// The file a deletion kept, with what its frontmatter says.
fn kept(home: &Path, kind: &str, id: &str, stamp: &str) -> Result<(PathBuf, String, serde_json::Value)> {
    let dir = trash_of(home, kind, id).join(stamp);
    let path = Some(stamp).filter(|s| is_stamp(s)).and_then(|_| first_in(&dir));
    let Some(path) = path.filter(|p| dir.join(p).is_file()) else {
        return not_found("nothing to restore");
    };
    let text = disk::read(&dir.join(&path))?;
    let head = front_matter(&text).and_then(|(head, _)| yaml::parse(head).ok());
    Ok((dir, path, head.unwrap_or_default()))
}

/// Never over one that is there again; returns the task's id.
pub fn restore_task(home: &Path, id: &str, stamp: &str) -> Result<String> {
    let tasks = scope(home, id)?.join("tasks");
    let (dir, path, head) = kept(home, "tasks", id, stamp)?;
    let stem = path.trim_end_matches(".md");
    let tid = head["id"].as_str().unwrap_or(stem).to_string();
    if find_task_file(&tasks, &tid).is_some() {
        return Err(Error::new(Code::Exists, "the task already exists"));
    }
    fs::create_dir_all(&tasks)?;
    let to = tasks.join(free_slug(&tasks, stem, ".md"));
    fs::rename(dir.join(&path), &to)?;
    let _ = fs::remove_dir_all(dir);
    let r = json!({ "task": tid, "title": task_title_in(&to) });
    activity::log(home, id, json!({ "kind": "task.restored", "ref": r }));
    Ok(tid)
}

/// Returns the task and the comment.
pub fn restore_comment(home: &Path, id: &str, stamp: &str) -> Result<(String, String)> {
    let tasks = scope(home, id)?.join("tasks");
    let (dir, path, head) = kept(home, "comments", id, stamp)?;
    let (folder, name) = path.split_once('/').unwrap_or(("", &path));
    let word = |k: &str, or: &str| head[k].as_str().unwrap_or(or).to_string();
    let (tid, cid) = (word("task", folder), word("id", name.trim_end_matches(".md")));
    let Some(task) = Some(&tid)
        .filter(|t| is_task_id(t))
        .and_then(|t| find_task_file(&tasks, t))
    else {
        return not_found("its task is not there: restore it first");
    };
    let dirs: Vec<String> = super::names::comment_folders(&tasks, &tid);
    let here: Vec<PathBuf> = dirs.iter().map(|d| tasks.join("comments").join(d)).collect();
    if !is_comment_id(&cid) || find_comment_file(&here, &cid).is_some() {
        return Err(Error::new(Code::Exists, "the comment is there again"));
    }
    let to = here
        .into_iter()
        .next()
        .unwrap_or_else(|| tasks.join("comments").join(folder));
    fs::create_dir_all(&to)?;
    let free = free_slug(&to, name.trim_end_matches(".md"), ".md");
    fs::rename(dir.join(&path), to.join(free))?;
    let _ = fs::remove_dir_all(dir);
    let r = json!({ "task": tid, "title": task_title_in(&task) });
    activity::log(home, id, json!({ "kind": "comment.restored", "ref": r }));
    Ok((tid, cid))
}

/// The date of a deletion, for a list a program reads.
pub fn when(d: &Deleted) -> String {
    jiff::Timestamp::from_millisecond(d.deleted as i64).map_or_else(|_| String::new(), clock::iso_utc)
}
