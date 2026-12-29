//! What the Files tab shows besides the files kept there: the rest of the project's own folder, which every project has
//! (its notes, tasks, intents and activity, as the files they are), and, when one is set on this machine, the
//! implementation folder, where the intents are worked on. Only to look at: each is changed in its own place.
//!
//! Their paths start with ":", which no kept file can have, so the two never mix: ":notes/ideas.md", ":code/src/a.ts".

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{
    areas::{is_loose, read_yaml, scope},
    files::{self, Entry, Kind},
    names::{comment_owners, id_of, is_comment_id, is_task_id},
    notes, settings, tasks,
};
use crate::{
    clock, disk,
    error::*,
    formats::yaml,
    maker, re, system,
    text::{front_matter, task_label},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub path: String,
    pub kind: Kind,
    pub size: u64,
    pub mtime: f64,
    #[serde(flatten)]
    pub about: About,
}

/// What Forge knows of the file.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    /// What it is called in Forge, when the file is called after it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The note that shows this image, and its title.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shown_in: Option<String>,
    /// The task it is, or is a comment of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// The agent that created it; `null`: the user. Left out where nobody knows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_by: Option<Option<String>>,
}

const DIR_MAX: usize = 2000;
const HIDDEN: [&str; 3] = [".git", "node_modules", ".DS_Store"];

fn no_file<T>(path: &str) -> Result<T> {
    not_found(format!("no file \"{path}\""))
}

/// Without links in it. Windows' own long form ("\\?\C:\…") is not one a person knows.
fn real(path: &Path) -> Option<PathBuf> {
    let at = fs::canonicalize(path).ok()?;
    let short = at.to_str().and_then(|p| p.strip_prefix(r"\\?\"));
    Some(match short.filter(|p| cfg!(windows) && !p.starts_with("UNC")) {
        Some(short) => short.into(),
        None => at,
    })
}

fn roots(home: &Path, id: &str) -> Result<Vec<(&'static str, PathBuf)>> {
    let own = scope(home, id)?;
    let mut out: Vec<_> = [(":notes", "notes"), (":tasks", "tasks"), (":activity", "activity")]
        .map(|(place, dir)| (place, own.join(dir)))
        .into();
    if !is_loose(id) {
        out.extend([(":intents", own.join("work")), (":root", own)]);
    }
    Ok(out)
}

/// The implementation folder and the clones outside it, by the name each shows under ":code"; alone, it is ":code".
fn code_roots(home: &Path, id: &str) -> Result<Vec<(String, PathBuf)>> {
    if is_loose(id) {
        return Ok(Vec::new());
    }
    let s = settings::read(home, id)?;
    let folder = s.folder.filter(|f| f.exists).map(|f| f.path);
    let repos = s.repos.into_iter().filter(|r| r.found).filter_map(|r| r.path);
    let mut all: Vec<PathBuf> = Vec::new();
    for at in folder
        .into_iter()
        .chain(repos)
        .filter_map(|p| real(&settings::expand(&p)))
    {
        if !all.contains(&at) {
            all.push(at);
        }
    }
    let outer: Vec<&PathBuf> = all
        .iter()
        .filter(|p| !all.iter().any(|o| o != *p && p.starts_with(o)))
        .collect();
    if let [only] = outer[..] {
        return Ok(vec![(String::new(), only.clone())]);
    }
    let mut out: Vec<(String, PathBuf)> = Vec::new();
    for p in outer {
        let base = p.file_name().unwrap_or_default().to_string_lossy();
        let name = std::iter::once(base.to_string())
            .chain((2..).map(|n| format!("{base} ({n})")))
            .find(|name| !out.iter().any(|(x, _)| x == name));
        out.push((name.unwrap_or_default(), p.clone()));
    }
    Ok(out)
}

/// Where each of them is on this machine, to say so on the page; not when the clones are in more than one folder.
pub fn paths(home: &Path, id: &str) -> Result<Map<String, Value>> {
    let own = scope(home, id)?;
    let mut out = Map::new();
    if !is_loose(id) {
        out.insert(String::new(), json!(settings::tilde(&own)));
    }
    if let [(name, code)] = &code_roots(home, id)?[..]
        && name.is_empty()
    {
        out.insert(":code".into(), json!(settings::tilde(code)));
    }
    Ok(out)
}

/// What is at the top of the project's folder and has no place of its own: project.yaml, pulse.md, the image…
fn at_top(own: &Path) -> Vec<Entry> {
    let mut out = Vec::new();
    for name in disk::names(own) {
        if name.starts_with('.') || ["files", "notes", "tasks", "activity", "work"].contains(&name.as_str()) {
            continue;
        }
        let Some((kind, size, mtime)) = look(&own.join(&name)) else {
            continue;
        };
        out.push(Entry {
            path: name.clone(),
            kind,
            size,
            mtime,
            made_by: None,
            local: false,
        });
        if kind == Kind::Folder {
            out.extend(files::walk(&own.join(&name)).into_iter().map(|e| Entry {
                path: format!("{name}/{}", e.path),
                ..e
            }));
        }
    }
    out
}

/// None for what is neither a file nor a folder: a link is not followed.
fn look(at: &Path) -> Option<(Kind, u64, f64)> {
    let meta = fs::symlink_metadata(at).ok()?;
    let mtime = clock::mtime(&meta);
    if meta.is_file() {
        Some((Kind::File, meta.len(), mtime))
    } else {
        meta.is_dir().then_some((Kind::Folder, 0, mtime))
    }
}

pub fn list(home: &Path, id: &str) -> Result<Vec<Place>> {
    let top = |path: &str| Place {
        path: path.into(),
        kind: Kind::Folder,
        size: 0,
        mtime: 0.0,
        about: About::default(),
    };
    let mut out = Vec::new();
    for (place, root) in roots(home, id)? {
        let inside = if place == ":root" {
            at_top(&root)
        } else {
            files::walk(&root)
        };
        let images = if place == ":notes" {
            notes::images(home, id)?
        } else {
            Vec::new()
        };
        if inside.is_empty() && images.is_empty() {
            continue;
        }
        let mut known = match place {
            ":notes" => about_notes(home, id)?,
            ":tasks" => about_tasks(home, id, &root, &inside)?,
            ":intents" => about_intents(&root),
            _ => HashMap::new(),
        };
        if place != ":root" {
            out.push(top(place));
        }
        let shown_in: Vec<Option<String>> = images
            .iter()
            .map(|i| known.get(i["note"].as_str()?)?.title.clone())
            .collect();
        for e in inside {
            let mut about = known.remove(&e.path).unwrap_or_default();
            about.made_by = about.made_by.or(e.made_by.map(Some));
            out.push(Place {
                path: format!("{place}/{}", e.path),
                kind: e.kind,
                size: e.size,
                mtime: e.mtime,
                about,
            });
        }
        if !images.is_empty() {
            out.push(top(":notes/.attachments"));
        }
        for (i, shown_in) in images.iter().zip(shown_in) {
            out.push(Place {
                path: format!(":notes/.attachments/{}", i["name"].as_str().unwrap_or_default()),
                kind: Kind::File,
                size: i["size"].as_u64().unwrap_or(0),
                mtime: i["mtime"].as_f64().unwrap_or(0.0),
                about: About {
                    note: i["note"].as_str().map(Into::into),
                    shown_in,
                    ..About::default()
                },
            });
        }
    }
    if !code_roots(home, id)?.is_empty() {
        out.push(top(":code"));
    }
    Ok(out)
}

fn about_notes(home: &Path, id: &str) -> Result<HashMap<String, About>> {
    let all = notes::list(home, id)?.entries.into_iter().filter(|e| e.kind == "note");
    let about = |e: notes::Entry| About {
        title: e.title.filter(|t| !t.is_empty()),
        made_by: Some(e.made_by),
        ..About::default()
    };
    Ok(all.map(|e| (e.path.clone(), about(e))).collect())
}

/// The title of each intent, by its folder.
fn about_intents(work: &Path) -> HashMap<String, About> {
    let title = |folder: &String| {
        let slug = re!("^[0-9]{4,6}-([a-z0-9][a-z0-9-]{0,63})$").captures(folder)?;
        let file = work.join(folder).join("intent.yaml");
        file.exists().then(|| match read_yaml(&file).get("title") {
            Some(Value::String(t)) if !t.is_empty() => t.clone(),
            _ => slug[1].to_string(), // broken by hand
        })
    };
    let with = |title| About {
        title: Some(title),
        ..About::default()
    };
    disk::names(work)
        .into_iter()
        .filter_map(|f| Some((title(&f)?, f)))
        .map(|(title, f)| (f, with(title)))
        .collect()
}

/// Which task each file of `tasks/` is, or is about, with its title.
fn about_tasks(home: &Path, id: &str, root: &Path, inside: &[Entry]) -> Result<HashMap<String, About>> {
    let board = tasks::board(home, id)?;
    let tasks: HashMap<&str, &tasks::Task> = board.tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let owners = comment_owners(root);
    let owner: HashMap<&str, &str> = owners
        .iter()
        .flat_map(|(task, dirs)| dirs.iter().map(|d| (d.as_str(), task.as_str())))
        .collect();
    let named = |task: &str| About {
        title: tasks.get(task).map(|t| task_label(&t.title, &t.body, 120)),
        task: Some(task.into()),
        ..About::default()
    };
    let about = |path: &str| {
        let mut parts = path.split('/');
        match (parts.next()?, parts.next(), parts.next()) {
            ("comments", Some(folder), None) => Some(named(owner.get(folder)?)),
            ("comments", Some(folder), Some(name)) => {
                let task = Some(owner.get(folder)?.to_string());
                let text = disk::text(&root.join(path));
                let comment = id_of(name, &text, is_comment_id);
                Some(About {
                    task,
                    made_by: comment.as_ref().map(|_| maker_in(&text)),
                    comment,
                    ..About::default()
                })
            }
            (file, None, _) if file.ends_with(".md") => {
                let task = id_of(file, &disk::text(&root.join(file)), is_task_id)?;
                Some(About {
                    made_by: Some(tasks.get(task.as_str()).and_then(|t| t.made_by.clone())),
                    ..named(&task)
                })
            }
            _ => None,
        }
    };
    Ok(inside
        .iter()
        .filter_map(|e| Some((e.path.clone(), about(&e.path)?)))
        .collect())
}
fn maker_in(text: &str) -> Option<String> {
    maker::made_by_in(yaml::parse(front_matter(text)?.0).ok()?.get("made_by"))
}

/// Where a path of the implementation folder is; what leads out of it, by ".." or by a link, is not there.
fn code_at(home: &Path, id: &str, path: &str) -> Result<PathBuf> {
    let all = code_roots(home, id)?;
    let named = |name: &str| all.iter().find(|(n, _)| n == name).map(|(_, p)| p);
    let mut parts = path.split('/').skip(1);
    let at = named("").or_else(|| named(parts.next()?)).and_then(|root| {
        let mut at = root.clone();
        for p in parts {
            if ["", ".", ".."].contains(&p) || HIDDEN.contains(&p) {
                return None;
            }
            at.push(p);
        }
        real(&at).filter(|at| at.starts_with(root))
    });
    at.map_or_else(|| not_found(format!("no \"{path}\" in the implementation folder")), Ok)
}

/// One folder of it at a time: a repo can have more files than anyone would look at.
pub fn code(home: &Path, id: &str, dir: &Value) -> Result<Vec<Place>> {
    let path = dir
        .as_str()
        .filter(|d| *d == ":code" || d.starts_with(":code/"))
        .unwrap_or(":code");
    let all = code_roots(home, id)?;
    let inside: Vec<(String, PathBuf)> = if path == ":code" && !all.iter().any(|(name, _)| name.is_empty()) {
        all
    } else {
        let at = code_at(home, id, path)?;
        if !at.is_dir() {
            return invalid("not a folder");
        }
        let names = disk::names(&at).into_iter().filter(|n| !HIDDEN.contains(&n.as_str()));
        names.map(|n| (n.clone(), at.join(n))).collect()
    };
    let one = |(name, at): (String, PathBuf)| {
        let (kind, size, mtime) = look(&at)?;
        Some(Place {
            path: format!("{path}/{name}"),
            kind,
            size,
            mtime,
            about: About::default(),
        })
    };
    Ok(inside.into_iter().take(DIR_MAX).filter_map(one).collect())
}

/// The file or folder behind a path that starts with ":".
fn place_at(home: &Path, id: &str, path: &str) -> Result<PathBuf> {
    let (place, rest) = path.split_once('/').unwrap_or((path, ""));
    if place == ":code" {
        return code_at(home, id, path);
    }
    let Some((_, root)) = roots(home, id)?.into_iter().find(|(p, _)| *p == place) else {
        return no_file(path);
    };
    if place == path {
        return Ok(root);
    }
    let hidden = |(i, p): (usize, &str)| {
        p.is_empty() || p.starts_with('.') && !(i == 0 && place == ":notes" && p == notes::ATTACHMENTS)
    };
    let at = root.join(rest);
    let through_link = || at.exists() && real(&at) != real(&root).map(|r| r.join(rest));
    if rest.split('/').enumerate().any(hidden) || !system::holds(&root, &at) || through_link() {
        return no_file(path);
    }
    Ok(at)
}

pub fn file_at(home: &Path, id: &str, path: &str) -> Result<PathBuf> {
    let at = place_at(home, id, path)?;
    match look(&at) {
        Some((Kind::File, ..)) => Ok(at),
        _ => no_file(path),
    }
}

/// What the page shows at `path`, on the disk, to open it outside Forge, and what it is: "" is the project's folder,
/// ":files" the one for its files. A place with nothing yet may have no folder: then it is the project's.
pub fn on_disk(home: &Path, id: &str, path: &str) -> Result<(PathBuf, Kind)> {
    let own = scope(home, id)?;
    let or_own = |p: PathBuf| if p.exists() { p } else { own.clone() };
    let at = match path {
        "" => Some(own.clone()),
        ":files" => Some(or_own(own.join("files"))),
        p if p == ":code" || p.starts_with(':') && p.contains('/') => Some(place_at(home, id, p)?),
        p if p.starts_with(':') => Some(or_own(place_at(home, id, p)?)),
        p => files::kept_at(home, id, &json!(p))?,
    };
    match at.and_then(|at| Some((look(&at)?.0, at))) {
        Some((kind, at)) => Ok((at, kind)),
        None => not_found(format!("no \"{path}\"")),
    }
}
