//! A project's notes, in Forge's own open format: plain markdown files in real folders, `notes/<folder>/<name>.md`. The file
//! is called like the note, in kebab-case, and the title as the user wrote it is the `title` of its frontmatter; a file
//! without one is called by its name. Paths are relative to `notes/`, with "/" between parts, and checked part by part, so a
//! synced folder works on every machine. Deleting moves to `local/trash/notes/<project>/<stamp>/`, and restore brings back.

use std::{
    collections::{HashMap, hash_map},
    fs::{self, File, FileTimes},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, PoisonError},
    time::SystemTime,
};

use regex::{NoExpand, Regex};
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{
    activity,
    areas::scope,
    links::{depth_of, files_in, is_note, notes_under, repoint, repoint_all, rewrite},
    names::{ext_of, free_name, free_slug, is_called},
    order::{Order, base, follow, join, parent},
};
use crate::{
    clock, disk,
    error::*,
    formats::yaml,
    ids::stamp,
    maker, re,
    text::{cut, is_mark, len, one_line, quoted, slug_of, slug_words, trim},
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub kind: &'static str,
    pub mtime: f64,
    /// A note's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_by: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub path: String,
    pub title: String,
    pub body: String,
    pub mtime: f64,
    pub made_by: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub title: String,
    pub line: usize,
    pub snippet: String,
    pub in_title: bool,
}

const PART_MAX: usize = 120;
const DEPTH_MAX: usize = 8;
const BODY_MAX: usize = 500_000;
pub const ATTACHMENTS: &str = ".attachments";

pub fn notes_dir(home: &Path, id: &str) -> Result<PathBuf> {
    Ok(scope(home, id)?.join("notes"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Note,
    Folder,
}
impl Kind {
    fn of(path: &str) -> Self {
        if is_note(path) { Self::Note } else { Self::Folder }
    }
    fn as_str(self) -> &'static str {
        if self == Self::Note { "note" } else { "folder" }
    }
}

/// Checked parts; a note ends in .md, a folder does not.
fn clean(path: &Value, kind: Kind) -> Result<String> {
    let Some(path) = path.as_str() else {
        return invalid("a path is needed");
    };
    let parts: Vec<&str> = path.split('/').map(trim).collect();
    if parts.len() > DEPTH_MAX {
        return invalid("invalid path");
    }
    for p in &parts {
        let stem = if is_note(p) { &p[..p.len() - 3] } else { p };
        let bad = |c: char| c < ' ' || r#"<>:"|?*\"#.contains(c);
        // Windows refuses names ending in a dot
        if p.is_empty() || p.starts_with('.') || p.contains(bad) || len(p) > PART_MAX || stem.ends_with('.') {
            return invalid("a name cannot be empty, start with a dot or use < > : \" | ? * \\");
        }
    }
    let last = parts.last().copied().unwrap_or_default();
    match kind {
        Kind::Note if !is_note(last) || last.len() <= 3 => invalid("a note is a .md file"),
        Kind::Folder if is_note(last) => invalid("a folder name cannot end in .md"),
        _ => Ok(parts.join("/")),
    }
}

// ---------- the title, in the file ----------

fn stem_of(path: &str) -> &str {
    let name = base(path);
    if is_note(name) { &name[..name.len() - 3] } else { name }
}

struct Parts<'a> {
    head: &'a str,
    title: Option<String>,
    made_by: Option<String>,
    body: &'a str,
}

fn head() -> &'static Regex {
    re!(r"\A---\r?\n((?s:.*?))\r?\n---[ \t]*(?:\r?\n|\z)")
}
fn title_line() -> &'static Regex {
    re!(r"(?m)^title:[^\r\n]*")
}

/// The frontmatter is Forge's to keep only when it has a title: other text between "---" is the user's.
fn parts_of(text: &str) -> Parts<'_> {
    let ours = || {
        let m = head().captures(text)?;
        let keys = &m[1];
        if !title_line().is_match(keys) {
            return None;
        }
        let keys = yaml::parse(keys).ok()?;
        let title = match keys.get("title")? {
            Value::Null | Value::Array(_) | Value::Object(_) => return None,
            Value::String(s) => trim(s).to_string(),
            v => crate::text::json(v),
        };
        let (head, body) = text.split_at(m[0].len());
        let title = Some(title).filter(|t| !t.is_empty());
        Some(Parts {
            head,
            title,
            made_by: maker::made_by_in(keys.get("made_by")),
            body,
        })
    };
    ours().unwrap_or(Parts {
        head: "",
        title: None,
        made_by: None,
        body: text,
    })
}

fn with_title(text: &str, title: &str) -> String {
    let line = format!("title: {}", quoted(title));
    let Parts { head: ours, body, .. } = parts_of(text);
    if !ours.is_empty() {
        return format!("{}{body}", title_line().replace(ours, NoExpand(&line)));
    }
    // frontmatter of another program stays, with the title in it
    if let Some(m) = head().captures(text)
        && yaml::parse(&m[1]).is_ok_and(|k| k.is_object())
    {
        let start = text.find('\n').map_or(0, |at| at + 1);
        return format!("{}{line}\n{}", &text[..start], &text[start..]);
    }
    format!("---\n{line}\n---\n{text}")
}

fn title_in(raw: &str) -> Result<String> {
    let title = one_line(raw);
    if title.is_empty() || len(&title) > PART_MAX || title.contains(|c| c < ' ') {
        return invalid("a title cannot be empty");
    }
    Ok(title)
}

#[derive(Clone)]
struct Known {
    at: (Option<SystemTime>, i128, u64),
    title: String,
    made_by: Option<String>,
}

/// Read again only when the file changed.
fn known(file: &Path) -> Result<Known> {
    static KNOWN: LazyLock<Mutex<HashMap<PathBuf, Known>>> = LazyLock::new(Mutex::default);
    let meta = fs::metadata(file)?;
    #[cfg(unix)]
    let made = {
        use std::os::unix::fs::MetadataExt;
        i128::from(meta.ctime()) * 1_000_000_000 + i128::from(meta.ctime_nsec())
    };
    #[cfg(not(unix))]
    let made = 0;
    let at = (meta.modified().ok(), made, meta.len());
    if let Some(k) = KNOWN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(file)
        .filter(|k| k.at == at)
    {
        return Ok(k.clone());
    }
    let text = disk::read(file)?;
    let Parts { title, made_by, .. } = parts_of(&text);
    let title = title.unwrap_or_else(|| stem_of(&file.file_name().unwrap_or_default().to_string_lossy()).to_string());
    let now = Known { at, title, made_by };
    KNOWN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(file.to_path_buf(), now.clone());
    Ok(now)
}
pub fn title_at(file: &Path) -> Result<String> {
    Ok(known(file)?.title)
}

fn or_note(slug: String) -> String {
    if slug.is_empty() { "note".into() } else { slug }
}

/// The file for a note called `title` in a folder: a free name, unless another note there is already called that.
fn file_for(root: &Path, dir: &str, title: &str, own: &str) -> Result<String> {
    let folder = root.join(dir);
    for name in disk::names(&folder)
        .iter()
        .filter(|n| is_note(n) && *n != own && !n.starts_with('.'))
    {
        if title_at(&folder.join(name))?.to_lowercase() == title.to_lowercase() {
            return Err(Error::new(Code::Exists, "a note with this name already exists here"));
        }
    }
    let slug = or_note(slug_of(title));
    if !own.is_empty() && is_called(own, &slug) {
        return Ok(own.to_string());
    }
    Ok(free_slug(&folder, &slug, ".md"))
}

/// A link from before the names were in kebab-case still finds its note.
fn found(root: &Path, path: String) -> String {
    if root.join(&path).exists() {
        return path;
    }
    let now = join(parent(&path), &format!("{}.md", or_note(slug_of(stem_of(&path)))));
    if root.join(&now).exists() { now } else { path }
}

/// Notes from when the file name was the title: once, when Forge starts. Nothing in them changes but the title written
/// inside, nor their dates; in order, so two machines that do it on their own come to the same names.
pub fn name_old(home: &Path, ids: &[String]) {
    for id in ids {
        if let Err(e) = notes_dir(home, id).and_then(|root| name_old_in(&root)) {
            eprintln!("notes of {id}: {e}");
        }
    }
}

fn name_old_in(root: &Path) -> Result<()> {
    let mut order = Order::read(root);
    let mut ordered = false;
    for path in notes_under(root) {
        let file = root.join(&path);
        let (dir, name, stem) = (parent(&path), base(&path), stem_of(&path));
        if stem == slug_words(stem, PART_MAX) && name.ends_with(".md") {
            continue;
        }
        let text = disk::read(&file)?;
        if parts_of(&text).title.is_none() {
            rewrite(&file, &with_title(&text, stem), false)?;
        }
        let now = free_slug(&root.join(dir), &or_note(slug_of(&title_at(&file)?)), ".md");
        fs::rename(&file, root.join(dir).join(&now))?;
        for n in order.get_mut(dir).into_iter().flatten().filter(|n| *n == name) {
            n.clone_from(&now);
            ordered = true;
        }
    }
    if ordered {
        order.write(root)?;
    }
    Ok(())
}

// ---------- reading ----------

#[derive(Debug, Clone, Serialize)]
pub struct List {
    pub entries: Vec<Entry>,
    pub order: Order,
    /// The paths that are there and could not be read; an empty one is the whole folder of notes.
    pub unread: Vec<String>,
}

pub fn list(home: &Path, id: &str) -> Result<List> {
    fn walk(root: &Path, rel: &str, depth: usize, out: &mut Vec<Entry>, unread: &mut Vec<String>) {
        if depth > DEPTH_MAX {
            return;
        }
        let Ok(names) = disk::listed(&root.join(rel)) else {
            unread.push(rel.into());
            return;
        };
        for name in names.into_iter().filter(|n| !n.starts_with('.')) {
            let path = join(rel, &name);
            let file = root.join(&path);
            let meta = match fs::metadata(&file) {
                Ok(meta) => meta,
                Err(e) => {
                    // removed meanwhile is not a failure
                    if e.kind() != ErrorKind::NotFound {
                        unread.push(path);
                    }
                    continue;
                }
            };
            let mtime = clock::mtime(&meta);
            if meta.is_dir() {
                out.push(Entry {
                    path: path.clone(),
                    kind: "folder",
                    mtime,
                    title: None,
                    made_by: None,
                });
                walk(root, &path, depth + 1, out, unread);
            } else if is_note(&name) {
                match known(&file) {
                    Ok(Known { title, made_by, .. }) => out.push(Entry {
                        path,
                        kind: "note",
                        mtime,
                        title: Some(title),
                        made_by,
                    }),
                    Err(_) if !file.exists() => {}
                    Err(_) => unread.push(path),
                }
            }
        }
    }
    let root = notes_dir(home, id)?;
    let (mut entries, mut unread) = (Vec::new(), Vec::new());
    walk(&root, "", 1, &mut entries, &mut unread);
    Ok(List {
        entries,
        order: Order::read(&root),
        unread,
    })
}

fn notes_of(home: &Path, id: &str) -> Result<impl Iterator<Item = Entry>> {
    Ok(list(home, id)?.entries.into_iter().filter(|e| e.kind == "note"))
}

pub fn read(home: &Path, id: &str, path: &Value) -> Result<Note> {
    let root = notes_dir(home, id)?;
    let path = found(&root, clean(path, Kind::Note)?);
    let file = root.join(&path);
    if !file.exists() {
        return not_found("no such note");
    }
    let text = disk::read(&file)?;
    let Parts {
        title, made_by, body, ..
    } = parts_of(&text);
    let title = title.unwrap_or_else(|| stem_of(&path).to_string());
    Ok(Note {
        title,
        body: body.to_string(),
        made_by,
        mtime: disk::mtime(&file),
        path,
    })
}

// ---------- writing ----------

/// Creates it in the folder of `path`, called `title` or else like the path's last part (refused when a note there already
/// is); the path it gets is in the answer.
pub fn create(home: &Path, id: &str, input: &Value) -> Result<Note> {
    let root = notes_dir(home, id)?;
    let asked = clean(&input["path"], Kind::Note)?;
    let title = match &input["title"] {
        Value::Null => title_in(stem_of(&asked))?,
        v => title_in(v.as_str().unwrap_or_default())?,
    };
    let dir = parent(&asked);
    let path = join(dir, &file_for(&root, dir, &title, "")?);
    let body = input["body"].as_str().unwrap_or_default();
    if len(body) > BODY_MAX {
        return invalid("the note is too long");
    }
    fs::create_dir_all(root.join(dir))?;
    let made_by = maker::agent_now();
    let mut text = with_title(body, &title);
    if let Some(agent) = &made_by {
        // in the lines on top, which a save, a rename and a move keep
        text = title_line()
            .replace(&text, |m: &regex::Captures| {
                format!("{}\nmade_by: {}", &m[0], quoted(agent))
            })
            .into_owned();
    }
    let file = root.join(&path);
    fs::write(&file, text)?;
    activity::log(
        home,
        id,
        json!({ "kind": "note.created", "ref": { "path": path, "title": title } }),
    );
    Ok(Note {
        path,
        title,
        body: body.to_string(),
        made_by,
        mtime: disk::mtime(&file),
    })
}

/// `base` is the date the page read, so a change made elsewhere is never overwritten silently.
pub fn save(home: &Path, id: &str, input: &Value) -> Result<Value> {
    let root = notes_dir(home, id)?;
    let path = found(&root, clean(&input["path"], Kind::Note)?);
    let file = root.join(&path);
    let Some(body) = input["body"].as_str() else {
        return invalid("a body is needed");
    };
    if len(body) > BODY_MAX {
        return invalid("the note is too long");
    }
    if !file.exists() {
        return not_found("no such note");
    }
    if input["base"]
        .as_f64()
        .is_some_and(|b| (disk::mtime(&file) - b).abs() > 1.0)
    {
        return Err(Error::new(Code::Stale, "the note changed elsewhere"));
    }
    let text = disk::read(&file)?;
    let Parts { head, body: old, .. } = parts_of(&text);
    fs::write(&file, format!("{head}{body}"))?;
    if old != body {
        let r = json!({ "path": path, "title": title_at(&file)? });
        activity::log(home, id, json!({ "kind": "note.edited", "ref": r }));
    }
    Ok(json!({ "path": path, "mtime": disk::mtime(&file) }))
}

pub fn create_folder(home: &Path, id: &str, path: &Value) -> Result<String> {
    let path = clean(path, Kind::Folder)?;
    let dir = notes_dir(home, id)?.join(&path);
    if dir.exists() {
        return Err(Error::new(Code::Exists, "a folder with this name already exists here"));
    }
    fs::create_dir_all(dir)?;
    activity::log(home, id, json!({ "kind": "folder.created", "ref": { "path": path } }));
    Ok(path)
}

pub fn reorder(home: &Path, id: &str, dir: &Value, names: &Value) -> Result<Order> {
    let root = notes_dir(home, id)?;
    let dir = match trim(dir.as_str().unwrap_or_default()) {
        "" => String::new(),
        d => clean(&json!(d), Kind::Folder)?,
    };
    let names: Option<Vec<&str>> = names.as_array().and_then(|l| l.iter().map(Value::as_str).collect());
    let Some(names) = names else {
        return invalid("order must be a list of names");
    };
    let there = disk::names(&root.join(&dir));
    let known = names
        .into_iter()
        .filter(|n| !n.starts_with('.') && there.iter().any(|t| t == n));
    let mut order = Order::read(&root);
    order.set(&dir, known.map(Into::into).collect());
    order.write(&root)
}

fn point_attachments(text: &str, depth: usize) -> String {
    let to = format!("]({}{ATTACHMENTS}/", "../".repeat(depth));
    re!(r"\]\((?:\.\./)*\.attachments/")
        .replace_all(text, NoExpand(&to))
        .into_owned()
}

/// Renames or moves a note or a folder (never over something that exists, never a folder into itself). A note is renamed by
/// its `title`, or by a `to` with another name; its file follows. The path it has now is in the answer.
pub fn rename(home: &Path, id: &str, input: &Value) -> Result<String> {
    let root = notes_dir(home, id)?;
    let kind = Kind::of(input["from"].as_str().unwrap_or_default());
    let asked = clean(&input["from"], kind)?;
    let from = if kind == Kind::Note {
        found(&root, asked.clone())
    } else {
        asked.clone()
    };
    let mut to = clean(&input["to"], kind)?;
    let mut renamed_from = None;
    let src = root.join(&from);
    let titled = input.get("title").is_some();
    if kind == Kind::Note && (titled || base(&to) != base(&asked)) {
        if !src.exists() {
            return not_found("nothing to move");
        }
        let old = title_at(&src)?;
        let title = match &input["title"] {
            Value::Null => title_in(stem_of(&to))?,
            v => title_in(v.as_str().unwrap_or_default())?,
        };
        let own = if parent(&to) == parent(&from) { base(&from) } else { "" };
        let name = file_for(&root, parent(&to), &title, own)?;
        to = join(parent(&to), &name);
        if title != old {
            rewrite(&src, &with_title(&disk::read(&src)?, &title), false)?;
            if from == to {
                touch(&src); // the open pages see it: what they watch is the newest change
                let r = json!({ "path": to, "title": title });
                activity::log(
                    home,
                    id,
                    json!({ "kind": "note.renamed", "ref": r, "from": old, "to": title }),
                );
            }
        }
        renamed_from = Some(old);
    } else if from != asked {
        to = join(parent(&to), base(&from));
    }
    let ordered = input["order"].is_array();
    let place = |dir: &str| {
        if ordered {
            reorder(home, id, &json!(dir), &input["order"]).map(|_| ())
        } else {
            Ok(())
        }
    };
    if from == to {
        place(parent(&to))?;
        return Ok(to);
    }
    if kind == Kind::Folder && follow(&to, &from, "").is_some() {
        return invalid("a folder cannot go inside itself");
    }
    if !src.exists() {
        return not_found("nothing to move");
    }
    let dst = root.join(&to);
    let only_case = from.to_lowercase() == to.to_lowercase();
    if dst.exists() && !only_case {
        return Err(Error::new(
            Code::Exists,
            "something with this name already exists there",
        ));
    }
    fs::create_dir_all(root.join(parent(&to)))?;
    if only_case {
        // the same file on some systems: it goes through another name
        let aside = root.join(format!("{from}.~move"));
        fs::rename(&src, &aside)?;
        fs::rename(&aside, &dst)?;
    } else {
        fs::rename(&src, &dst)?;
    }
    // images are linked relative to the note: a note at another depth needs its links pointed again
    for note in moved(home, id, kind, &to)? {
        let file = root.join(&note);
        let text = disk::read(&file)?;
        let depth = depth_of(&note);
        let before = depth + depth_of(&from) - depth_of(&to);
        let next = point_attachments(&repoint(&text, before, depth, str::to_string), depth);
        if next != text {
            rewrite(&file, &next, false)?;
        }
    }
    // the saved order follows
    let mut order = Order::read(&root);
    let (old_dir, new_dir) = (parent(&from), parent(&to));
    let (old_name, new_name) = (base(&from), base(&to));
    if old_dir == new_dir {
        for n in order.get_mut(old_dir).into_iter().flatten().filter(|n| *n == old_name) {
            *n = new_name.into();
        }
    } else {
        if let Some(names) = order.get_mut(old_dir) {
            names.retain(|n| n != old_name);
        }
        if let Some(names) = order.get_mut(new_dir).filter(|_| !ordered) {
            names.retain(|n| n != new_name);
            names.push(new_name.into());
        }
    }
    if kind == Kind::Folder {
        order.rename_folders(&from, &to);
    }
    if order != Order::read(&root) {
        order.write(&root)?;
    }
    place(new_dir)?;
    let here = old_dir == new_dir;
    let was = renamed_from
        .filter(|t| here && !t.is_empty())
        .unwrap_or_else(|| from.clone());
    let title = if kind == Kind::Note {
        Some(title_at(&dst)?)
    } else {
        None
    };
    let what = format!("{}.{}", kind.as_str(), if here { "renamed" } else { "moved" });
    activity::log(
        home,
        id,
        json!({ "kind": what, "ref": { "path": to, "title": title }, "from": was, "to": to }),
    );
    Ok(to)
}

/// The folder of a file as changed now.
fn touch(file: &Path) {
    let now = SystemTime::now();
    let mut how = File::options();
    how.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000; // a folder opens only with it
        how.access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
    }
    let times = FileTimes::new().set_accessed(now).set_modified(now);
    if let Some(Err(e)) = file.parent().map(|dir| how.open(dir).and_then(|d| d.set_times(times))) {
        eprintln!("the folder of {} keeps its date: {e}", file.display());
    }
}

/// The notes that moved: the one now at `to`, or those in that folder.
fn moved(home: &Path, id: &str, kind: Kind, to: &str) -> Result<Vec<String>> {
    if kind == Kind::Note {
        return Ok(vec![to.to_string()]);
    }
    Ok(notes_of(home, id)?
        .map(|e| e.path)
        .filter(|p| follow(p, to, "").is_some())
        .collect())
}

/// Moves a note or a folder to another project, or to none, with the images it has; the files of the project it shows are
/// copied to the other one, since both may use them.
pub fn transfer(home: &Path, input: &Value) -> Result<String> {
    let (Some(from_id), Some(to_id)) = (input["fromProject"].as_str(), input["toProject"].as_str()) else {
        return invalid("source and destination projects are required");
    };
    if from_id == to_id {
        let mut same = Map::new();
        for k in ["from", "to", "order"] {
            same.insert(k.into(), input[k].clone());
        }
        return rename(home, from_id, &Value::Object(same));
    }
    let (from_root, to_root) = (notes_dir(home, from_id)?, notes_dir(home, to_id)?);
    let kind = Kind::of(input["from"].as_str().unwrap_or_default());
    let (from, to) = (clean(&input["from"], kind)?, clean(&input["to"], kind)?);
    let (src, dst) = (from_root.join(&from), to_root.join(&to));
    if !src.exists() {
        return not_found("nothing to move");
    }
    if dst.exists() {
        return Err(Error::new(
            Code::Exists,
            "something with this name already exists there",
        ));
    }
    fs::create_dir_all(to_root.join(parent(&to)))?;
    fs::rename(&src, &dst)?;

    let mut brought: HashMap<String, String> = HashMap::new();
    for note in moved(home, to_id, kind, &to)? {
        let file = to_root.join(&note);
        let text = disk::read(&file)?;
        for m in re!(r"\]\((?:\.\./)*\.attachments/([a-z0-9][a-z0-9-]*\.(?:png|jpg|webp|gif))").captures_iter(&text) {
            let (old, new) = (
                from_root.join(ATTACHMENTS).join(&m[1]),
                to_root.join(ATTACHMENTS).join(&m[1]),
            );
            if old.exists() && !new.exists() {
                fs::create_dir_all(to_root.join(ATTACHMENTS))?;
                fs::copy(old, new)?;
            }
        }
        let depth = depth_of(&note);
        let before = depth + depth_of(&from) - depth_of(&to);
        for f in files_in(&text, before) {
            if let hash_map::Entry::Vacant(e) = brought.entry(f) {
                let now = bring(home, to_id, &from_root, &to_root, e.key())?;
                e.insert(now);
            }
        }
        let now = |f: &str| brought.get(f).cloned().unwrap_or_else(|| f.to_string());
        let next = point_attachments(&repoint(&text, before, depth, now), depth);
        if next != text {
            rewrite(&file, &next, false)?;
        }
    }

    // what is said of its order goes with it
    let (mut old, mut new) = (Order::read(&from_root), Order::read(&to_root));
    if let Some(names) = old.get_mut(parent(&from)) {
        names.retain(|n| n != base(&from));
    }
    if kind == Kind::Folder {
        for (dir, names) in old.take(&from, &to) {
            new.set(&dir, names);
        }
    }
    let ordered = input["order"].is_array();
    if let Some(names) = new.get_mut(parent(&to)).filter(|_| !ordered) {
        names.retain(|n| n != base(&to));
        names.push(base(&to).into());
    }
    if old != Order::read(&from_root) {
        old.write(&from_root)?;
    }
    if new != Order::read(&to_root) {
        new.write(&to_root)?;
    }
    if ordered {
        reorder(home, to_id, &json!(parent(&to)), &input["order"])?;
    }
    // both sides keep a trace: where it went, and where it came from
    let what = format!("{}.moved", kind.as_str());
    for (id, path, other, way) in [(from_id, &from, to_id, "to"), (to_id, &to, from_id, "from")] {
        let r = json!({ "path": path, "project": other, "way": way });
        activity::log(home, id, json!({ "kind": what, "ref": r, "from": from, "to": to }));
    }
    Ok(to)
}

/// A kept file, copied to another project unless the same one is there; where it is now.
fn bring(home: &Path, to_id: &str, from_notes: &Path, to_notes: &Path, f: &str) -> Result<String> {
    let (from, to) = (from_notes.with_file_name("files"), to_notes.with_file_name("files"));
    let is_file = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.is_file());
    let at = from.join(f);
    if f.split('/').any(|p| p.is_empty() || p.starts_with('.')) || !is_file(&at) {
        return Ok(f.to_string());
    }
    let there = to.join(f);
    if is_file(&there) && fs::read(&there)? == fs::read(&at)? {
        return Ok(f.to_string());
    }
    let name = free_name(&to, base(f));
    fs::create_dir_all(&to)?;
    fs::copy(&at, to.join(&name))?;
    activity::log(home, to_id, json!({ "kind": "file.added", "ref": { "path": name } }));
    Ok(name)
}

// ---------- the trash ----------

fn image_in(path: &str) -> Option<&str> {
    path.strip_prefix(".attachments/")
        .filter(|n| !n.is_empty() && !n.contains('/'))
}
fn is_image(name: &str) -> bool {
    re!(r"^[a-z0-9][a-z0-9-]{0,80}\.(png|jpg|webp|gif)$").is_match(name)
}

/// What can be deleted: a note, a folder of them, or an image of the notes (where the note shows it stays in its text, so
/// that Undo brings it back).
fn deletable(root: Option<&Path>, raw: &Value) -> Result<String> {
    let path = raw.as_str().unwrap_or_default();
    if let Some(image) = image_in(path) {
        return if is_image(image) {
            Ok(path.to_string())
        } else {
            invalid("no such image")
        };
    }
    let kind = Kind::of(path);
    let path = clean(&json!(path), kind)?;
    Ok(match root {
        Some(root) if kind == Kind::Note => found(root, path),
        _ => path,
    })
}

/// The image is, in the activity, the file it is in the Files tab.
fn event_of(path: &str, at: &Path) -> Result<(&'static str, Value)> {
    Ok(if image_in(path).is_some() {
        ("file", json!({ "path": format!(":notes/{path}") }))
    } else if is_note(path) {
        ("note", json!({ "path": path, "title": title_at(at)? }))
    } else {
        ("folder", json!({ "path": path }))
    })
}

fn trash_of(home: &Path, id: &str) -> PathBuf {
    home.join("local").join("trash").join("notes").join(id)
}

pub fn is_stamp(s: &str) -> bool {
    re!("^[a-z0-9]{6,20}$").is_match(s)
}

pub fn delete(home: &Path, id: &str, path: &Value) -> Result<Value> {
    let root = notes_dir(home, id)?;
    let path = deletable(Some(&root), path)?;
    let src = root.join(&path);
    if !src.exists() {
        return not_found("nothing to delete");
    }
    let (what, r) = event_of(&path, &src)?;
    let stamp = stamp();
    let dst = trash_of(home, id).join(&stamp).join(&path);
    fs::create_dir_all(dst.parent().unwrap_or(&dst))?;
    fs::rename(src, dst)?;
    activity::log(home, id, json!({ "kind": format!("{what}.deleted"), "ref": r }));
    Ok(json!({ "trash": stamp, "path": path }))
}

pub fn restore(home: &Path, id: &str, input: &Value) -> Result<String> {
    let root = notes_dir(home, id)?;
    let Some(stamp) = input["trash"].as_str().filter(|t| is_stamp(t)) else {
        return invalid("nothing to restore");
    };
    let path = deletable(None, &input["path"])?;
    let trash = trash_of(home, id).join(stamp);
    let (src, dst) = (trash.join(&path), root.join(&path));
    if !src.exists() {
        return not_found("nothing to restore");
    }
    if dst.exists() {
        return Err(Error::new(Code::Exists, "something with this name is there again"));
    }
    fs::create_dir_all(dst.parent().unwrap_or(&dst))?;
    fs::rename(src, &dst)?;
    let _ = fs::remove_dir_all(trash); // one deletion per stamp: only the folders that led to it are left
    let (what, r) = event_of(&path, &dst)?;
    activity::log(home, id, json!({ "kind": format!("{what}.restored"), "ref": r }));
    Ok(path)
}

// ---------- finding ----------

/// Title and content, case and accents ignored; one hit per note (the title, else the first matching line).
pub fn search(home: &Path, id: &str, query: &str) -> Result<Vec<Hit>> {
    use unicode_normalization::UnicodeNormalization;
    let norm = |s: &str| s.nfd().filter(|c| !is_mark(*c)).collect::<String>().to_lowercase();
    let query = norm(trim(query));
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let root = notes_dir(home, id)?;
    let mut hits = Vec::new();
    for e in notes_of(home, id)? {
        let title = e.title.unwrap_or_default();
        let in_title = norm(&title).contains(&query);
        let text = disk::text(&root.join(&e.path));
        let hit = parts_of(&text)
            .body
            .split('\n')
            .enumerate()
            .find(|(_, l)| norm(l).contains(&query));
        let (line, snippet) = hit.map_or((0, String::new()), |(i, l)| (i + 1, cut(trim(l), 160).to_string()));
        if in_title || line > 0 {
            hits.push(Hit {
                path: e.path,
                title,
                line,
                snippet,
                in_title,
            });
        }
        if hits.len() >= 50 {
            break;
        }
    }
    hits.sort_by_key(|h| !h.in_title);
    Ok(hits)
}

/// For the live updates: changes anywhere under `notes/`, the saved order included.
pub fn signature(scope: &Path) -> String {
    fn walk(dir: &Path, depth: usize, n: &mut usize, newest: &mut f64) {
        if depth > DEPTH_MAX {
            return;
        }
        *newest = newest.max(disk::mtime(dir));
        for name in disk::names(dir).iter().filter(|n| !n.starts_with('.')) {
            let Ok(meta) = fs::metadata(dir.join(name)) else {
                continue;
            };
            *n += 1;
            *newest = newest.max(clock::mtime(&meta));
            if meta.is_dir() {
                walk(&dir.join(name), depth + 1, n, newest);
            }
        }
    }
    let dir = scope.join("notes");
    if !dir.exists() {
        return String::new();
    }
    let (mut n, mut newest) = (0, disk::mtime(&dir.join(".order.json")));
    walk(&dir, 1, &mut n, &mut newest);
    format!("{n}:{newest}")
}

#[derive(Debug, Clone, Serialize)]
pub struct Recent {
    pub project: String,
    pub path: String,
    pub title: String,
    pub mtime: f64,
    pub snippet: String,
}

/// The notes changed last across projects, each with a first line of text, and how many each project has.
pub fn recent(home: &Path, ids: &[String], limit: usize) -> (Vec<Recent>, Map<String, Value>) {
    let mut all = Vec::new();
    let mut counts = Map::new();
    for id in ids {
        let Ok(notes) = notes_of(home, id) else { continue };
        let before = all.len();
        all.extend(notes.map(|e| Recent {
            project: id.clone(),
            path: e.path,
            title: e.title.unwrap_or_default(),
            mtime: e.mtime,
            snippet: String::new(),
        }));
        counts.insert(id.clone(), json!(all.len() - before));
    }
    all.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    all.truncate(limit);
    for n in &mut all {
        let Ok(root) = notes_dir(home, &n.project) else {
            continue;
        };
        let text = disk::text(&root.join(&n.path));
        let skipped = re!(r"^(#{1,6}\s|---|\|?\s*-{3}|!\[)");
        let line = parts_of(&text)
            .body
            .split('\n')
            .map(trim)
            .find(|l| !l.is_empty() && !skipped.is_match(l));
        let line = re!(r"^([-*+]|[0-9]+\.|>)\s+").replace(line.unwrap_or_default(), "");
        let line = re!(r"(?i)^\[[ x]\]\s+").replace(&line, "");
        let line = re!(r"[*_`~\\]").replace_all(&line, "");
        let line = re!(r"\[([^\]]*)\]\([^)]*\)").replace_all(&line, "$1");
        n.snippet = cut(&line, 140).to_string();
    }
    (all, counts)
}

// ---------- images ----------
// Files in `notes/.attachments/`, linked from the markdown with a path relative to the note, as any editor expects. Kept
// as uploaded; deleting a note keeps its images.

const IMAGE_TYPES: [(&str, &str); 4] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/webp", "webp"),
    ("image/gif", "gif"),
];
const IMAGE_MAX: usize = 10 * 1024 * 1024;

/// `note`: the one it is for, which names it.
pub fn save_image(home: &Path, id: &str, kind: &str, bytes: &[u8], note: &str) -> Result<Value> {
    let kind = trim(kind.split(';').next().unwrap_or_default()).to_lowercase();
    let Some((_, ext)) = IMAGE_TYPES.iter().find(|(t, _)| *t == kind) else {
        return invalid("only PNG, JPEG, WebP or GIF images");
    };
    if bytes.is_empty() || bytes.len() > IMAGE_MAX {
        return invalid("the image must be under 10 MB");
    }
    let dir = notes_dir(home, id)?.join(ATTACHMENTS);
    fs::create_dir_all(&dir)?;
    let slug = Some(slug_words(stem_of(note), 40))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "image".into());
    let stem = format!("{slug}-{}", clock::now().strftime("%Y-%m-%d-%H%M"));
    let name = free_slug(&dir, &stem, &format!(".{ext}"));
    fs::write(dir.join(&name), bytes)?;
    Ok(json!({ "name": name, "path": format!("{ATTACHMENTS}/{name}") }))
}

pub fn image_file(home: &Path, id: &str, name: &str) -> Result<PathBuf> {
    if !is_image(name) {
        return invalid("no such image");
    }
    let file = notes_dir(home, id)?.join(ATTACHMENTS).join(name);
    if file.exists() {
        Ok(file)
    } else {
        not_found("no such image")
    }
}

/// The notes that show each of the project's files, by the file's path: one of them, by its title.
pub fn files_shown(home: &Path, id: &str) -> Result<HashMap<String, String>> {
    let root = notes_dir(home, id)?;
    let mut out = HashMap::new();
    for note in notes_under(&root) {
        let file = root.join(&note);
        for f in files_in(&disk::read(&file)?, depth_of(&note)) {
            if let hash_map::Entry::Vacant(e) = out.entry(f) {
                e.insert(title_at(&file)?);
            }
        }
    }
    Ok(out)
}

/// Files that go to another project leave a copy in the notes that show them. `going`: where each is now, none when it stays.
pub fn keep_shown(home: &Path, id: &str, going: impl Fn(&str) -> Option<PathBuf>) -> Result<()> {
    let root = notes_dir(home, id)?;
    let dir = root.join(ATTACHMENTS);
    let mut kept: HashMap<String, String> = HashMap::new();
    // copied before any note changes: a copy that fails leaves everything as it was
    for note in notes_under(&root) {
        for f in files_in(&disk::read(&root.join(&note))?, depth_of(&note)) {
            let ext = ext_of(&f).trim_start_matches('.').to_lowercase().replace("jpeg", "jpg");
            let Some(at) = going(&f) else { continue };
            if kept.contains_key(&f) || !IMAGE_TYPES.iter().any(|(_, e)| *e == ext) {
                continue;
            }
            let name = base(&f);
            let slug = slug_of(&name[..name.len() - ext_of(name).len()]);
            let name = free_slug(&dir, if slug.is_empty() { "image" } else { &slug }, &format!(".{ext}"));
            fs::create_dir_all(&dir)?;
            fs::copy(at, dir.join(&name))?;
            kept.insert(f, format!("./{ATTACHMENTS}/{name}"));
        }
    }
    repoint_all(&root, |f| kept.get(f).cloned().unwrap_or_else(|| f.to_string()))
}

/// The images the notes keep, each with the note that shows it (none when it no longer does).
pub fn images(home: &Path, id: &str) -> Result<Vec<Value>> {
    let root = notes_dir(home, id)?;
    let dir = root.join(ATTACHMENTS);
    let mut shown: HashMap<String, String> = HashMap::new();
    for e in notes_of(home, id)? {
        for m in re!(r"\.attachments/([a-z0-9-]+\.[a-z]+)").captures_iter(&disk::text(&root.join(&e.path))) {
            shown.entry(m[1].to_string()).or_insert_with(|| e.path.clone());
        }
    }
    let one = |name: String| {
        let meta = fs::metadata(dir.join(&name)).ok()?;
        let note = shown.get(&name);
        Some(json!({ "name": name, "size": meta.len(), "mtime": clock::mtime(&meta), "note": note }))
    };
    Ok(disk::names(&dir)
        .into_iter()
        .filter(|n| is_image(n))
        .filter_map(one)
        .collect())
}
