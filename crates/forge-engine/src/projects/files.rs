//! A project's own files (reference images, documents, models…), as they are, in real folders: `files/<folder>/<name>`. Any
//! program can open the folder, and a file put there by hand shows too. Names are checked so that a synced folder works on
//! every machine, and links are never followed. Who saved a file, when an agent did, is in a hidden one beside it
//! (`.<name>.made-by`). Sync goes through git, which keeps every version forever: a file above `SYNC_MAX` stays on this
//! machine. Deleting moves to `local/trash/files/<project>/<stamp>/`, so it can be undone.

use std::{
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io::{Read, Write},
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Value, json};

use super::{
    activity,
    areas::scope,
    links::repoint_all,
    names::{ext_of, free_name, is_bad, is_reserved, safe_name},
    notes::{is_stamp, keep_shown},
    order::{Order, base, follow, join, parent},
};
use crate::{
    clock, disk,
    error::*,
    ids::{new_id, stamp},
    maker,
    text::{encode_part, len, trim},
};

pub const SYNC_MAX: u64 = 10 * 1024 * 1024;
pub const FILE_MAX: u64 = 500 * 1024 * 1024;
const PART_MAX: usize = 120;
const DEPTH_MAX: usize = 8;
const LIST_MAX: usize = 5000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Folder,
}
impl Kind {
    fn as_str(self) -> &'static str {
        if self == Self::File { "file" } else { "folder" }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub kind: Kind,
    pub size: u64,
    pub mtime: f64,
    /// The agent that saved it, where it is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_by: Option<String>,
    /// Too big to sync: only on this machine.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub local: bool,
}

pub fn files_dir(home: &Path, id: &str) -> Result<PathBuf> {
    Ok(scope(home, id)?.join("files"))
}

/// "a/b/c.png", checked; "" is the top, where the caller allows it.
fn clean(path: &Value, top: bool) -> Result<String> {
    let path = match path {
        Value::Null if top => "",
        Value::String(p) => p,
        _ => return invalid("a path is needed"),
    };
    if top && path.is_empty() {
        return Ok(String::new());
    }
    let parts: Vec<&str> = path.split('/').map(trim).collect();
    if parts.len() > DEPTH_MAX {
        return invalid("too many folders inside each other");
    }
    let wrong = |p: &&str| {
        p.is_empty()
            || p.starts_with('.')
            || p.ends_with('.')
            || p.contains(is_bad)
            || len(p) > PART_MAX
            || is_reserved(p)
    };
    if parts.iter().any(wrong) {
        return invalid("a name cannot be empty, start or end with a dot or use < > : \" | ? * \\");
    }
    Ok(parts.join("/"))
}

fn is_taken(root: &Path, path: &str) -> bool {
    free_name(&root.join(parent(path)), base(path)) != base(path)
}
fn taken<T>(where_: &str) -> Result<T> {
    Err(Error::new(Code::Exists, format!("something with this name {where_}")))
}

/// Where a checked path is; none when it is not there, or is or passes through a link.
fn place_of(root: &Path, path: &str) -> Option<(PathBuf, Kind)> {
    let mut at = root.to_path_buf();
    let mut kind = Kind::Folder;
    for part in path.split('/').filter(|p| !p.is_empty()) {
        at.push(part);
        let meta = fs::symlink_metadata(&at).ok()?;
        kind = if meta.is_file() {
            Kind::File
        } else if meta.is_dir() {
            Kind::Folder
        } else {
            return None;
        };
    }
    Some((at, kind))
}

fn need_folder(root: &Path, folder: &str) -> Result<()> {
    match place_of(root, folder) {
        Some((_, Kind::Folder)) => Ok(()),
        _ => not_found(format!("no folder \"{folder}\"")),
    }
}

// ---------- which agent saved it ----------

fn mark_of(at: &Path) -> PathBuf {
    at.with_file_name(format!(
        ".{}.made-by",
        at.file_name().unwrap_or_default().to_string_lossy()
    ))
}
fn mark(at: &Path, agent: Option<&str>) -> Result<()> {
    match agent {
        Some(agent) => fs::write(mark_of(at), format!("{agent}\n"))?,
        None => drop(fs::remove_file(mark_of(at))),
    }
    Ok(())
}
/// To where the file went; one left there by a file that is gone does not stay.
fn move_mark(kind: Kind, from: &Path, to: &Path) {
    if kind == Kind::File && fs::rename(mark_of(from), mark_of(to)).is_err() {
        let _ = fs::remove_file(mark_of(to));
    }
}
fn mark_at(at: &Path) -> Option<String> {
    maker::made_by_in(Some(&json!(trim(&disk::read(&mark_of(at)).ok()?))))
}

// ---------- reading ----------

pub fn walk(root: &Path) -> Vec<Entry> {
    fn go(root: &Path, prefix: &str, depth: usize, out: &mut Vec<Entry>) {
        if depth > DEPTH_MAX {
            return;
        }
        let names = disk::names(&root.join(prefix));
        for name in names.iter().filter(|n| !n.starts_with('.')) {
            if out.len() >= LIST_MAX {
                return;
            }
            let path = join(prefix, name);
            let Ok(meta) = fs::symlink_metadata(root.join(&path)) else {
                continue;
            };
            let mtime = clock::mtime(&meta);
            if meta.is_dir() {
                out.push(Entry {
                    path: path.clone(),
                    kind: Kind::Folder,
                    size: 0,
                    mtime,
                    made_by: None,
                    local: false,
                });
                go(root, &path, depth + 1, out);
            } else if meta.is_file() {
                let marked = names.binary_search(&format!(".{name}.made-by")).is_ok();
                let made_by = marked.then(|| mark_at(&root.join(&path))).flatten();
                let size = meta.len();
                out.push(Entry {
                    path,
                    kind: Kind::File,
                    size,
                    mtime,
                    made_by,
                    local: size > SYNC_MAX,
                });
            }
        }
    }
    let mut out = Vec::new();
    go(root, "", 1, &mut out);
    out
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct List {
    pub entries: Vec<Entry>,
    pub order: Order,
    /// Whether files travel to other machines at all.
    pub synced: bool,
    pub sync_max: u64,
}

pub fn list(home: &Path, id: &str) -> Result<List> {
    let root = files_dir(home, id)?;
    let synced = home.join(".git").exists();
    Ok(List {
        entries: walk(&root),
        order: Order::read(&root),
        synced,
        sync_max: SYNC_MAX,
    })
}

/// What the sync leaves out, relative to the scope's folder.
pub fn too_big_to_sync(scope: &Path) -> Vec<String> {
    let mut out: Vec<String> = walk(&scope.join("files"))
        .iter()
        .filter(|e| e.local)
        .map(|e| format!("files/{}", e.path))
        .collect();
    out.sort();
    out
}

/// Changes when a file or folder is added, changed, renamed or removed.
pub fn signature(scope: &Path) -> String {
    let root = scope.join("files");
    let Ok(top) = fs::symlink_metadata(&root) else {
        return String::new();
    };
    let all = walk(&root);
    let mut hash = DefaultHasher::new();
    for e in &all {
        (&e.path, e.mtime.to_bits(), e.size, &e.made_by).hash(&mut hash);
    }
    json!(Order::read(&root)).to_string().hash(&mut hash);
    format!("{}:{}:{:x}", all.len(), clock::mtime(&top), hash.finish())
}

pub fn file_at(home: &Path, id: &str, path: &Value) -> Result<(PathBuf, String)> {
    let path = clean(path, false)?;
    match place_of(&files_dir(home, id)?, &path) {
        Some((at, Kind::File)) => Ok((at, path)),
        _ => not_found(format!("no file \"{path}\"")),
    }
}

/// A kept file or folder, or none when it is not there; "" is the top.
pub fn kept_at(home: &Path, id: &str, path: &Value) -> Result<Option<PathBuf>> {
    Ok(place_of(&files_dir(home, id)?, &clean(path, true)?).map(|(at, _)| at))
}

// ---------- adding ----------

/// A file that arrived whole, waiting in `local/uploads/` for its place, so a broken upload never shows. It goes away if it
/// never gets one.
pub struct Arrived {
    at: PathBuf,
    size: u64,
}
impl Drop for Arrived {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.at);
    }
}

/// `size`: what was announced, when it was.
pub fn receive(home: &Path, from: &mut dyn Read, size: Option<u64>) -> Result<Arrived> {
    let waiting = home.join("local").join("uploads");
    fs::create_dir_all(&waiting)?;
    let mut arrived = Arrived {
        at: waiting.join(new_id('u')),
        size: 0,
    };
    let mut out = File::create_new(&arrived.at)?;
    let mut piece = vec![0; 256 * 1024];
    loop {
        let n = from.read(&mut piece)?;
        if n == 0 {
            break;
        }
        arrived.size += n as u64;
        if arrived.size > FILE_MAX {
            return invalid("the file is over 500 MB");
        }
        out.write_all(&piece[..n])?;
    }
    if arrived.size == 0 {
        return invalid("the file is empty");
    }
    if size.is_some_and(|s| s > 0 && s != arrived.size) {
        return invalid("the file did not arrive whole");
    }
    Ok(arrived)
}

/// Checks where a file would go, before it is sent: its folder and its name.
pub fn check_place(home: &Path, id: &str, folder: &Value, name: &Value) -> Result<(String, String)> {
    let root = files_dir(home, id)?;
    let folder = clean(folder, true)?;
    let Some(name) = name.as_str().filter(|n| !trim(n).is_empty()) else {
        return invalid("the file needs a name");
    };
    if !folder.is_empty() {
        need_folder(&root, &folder)?;
    }
    Ok((folder, safe_name(name)))
}

/// Gives it its place, under a free name.
pub fn add(home: &Path, id: &str, folder: &Value, name: &Value, arrived: Arrived) -> Result<Value> {
    let (folder, name) = check_place(home, id, folder, name)?;
    let dir = files_dir(home, id)?.join(&folder);
    fs::create_dir_all(&dir)?;
    let free = free_name(&dir, &name);
    let at = dir.join(&free);
    fs::rename(&arrived.at, &at)?;
    mark(&at, maker::agent_now().as_deref())?;
    let path = join(&folder, &free);
    activity::log(home, id, json!({ "kind": "file.added", "ref": { "path": path } }));
    Ok(json!({ "path": path, "size": arrived.size }))
}

/// A copy of a file of this machine, waiting for its place; the original stays where it is.
pub fn copy_in(home: &Path, source: &Path) -> Result<Arrived> {
    if !fs::symlink_metadata(source).is_ok_and(|m| m.is_file()) {
        return not_found(format!("no file at \"{}\"", source.display()));
    }
    receive(home, &mut File::open(source)?, None)
}

pub fn add_folder(home: &Path, id: &str, path: &Value) -> Result<String> {
    let root = files_dir(home, id)?;
    let path = clean(path, false)?;
    if !parent(&path).is_empty() {
        need_folder(&root, parent(&path))?;
    }
    if is_taken(&root, &path) {
        return taken("already exists here");
    }
    fs::create_dir_all(root.join(&path))?;
    activity::log(home, id, json!({ "kind": "folder.created", "ref": { "path": path } }));
    Ok(path)
}

// ---------- moving ----------

/// The order of a folder's items, by name; an empty list goes back to none.
pub fn reorder(home: &Path, id: &str, dir: &Value, names: &Value) -> Result<Order> {
    let root = files_dir(home, id)?;
    let dir = clean(dir, true)?;
    let names: Option<Vec<&str>> = names.as_array().and_then(|l| l.iter().map(Value::as_str).collect());
    let Some(names) = names else {
        return invalid("order must be a list of names");
    };
    need_folder(&root, &dir)?;
    let there = disk::names(&root.join(&dir));
    let known = names
        .into_iter()
        .filter(|n| !n.starts_with('.') && there.iter().any(|t| t == n));
    let mut order = Order::read(&root);
    order.set(&dir, known.map(Into::into).collect());
    order.write(&root)
}

/// Renames or moves, never over something that exists, never a folder into itself. `order`: the names of the folder it
/// lands in, when it lands in a place of it.
pub fn rename(home: &Path, id: &str, input: &Value) -> Result<String> {
    let root = files_dir(home, id)?;
    let (from, to) = (clean(&input["from"], false)?, clean(&input["to"], false)?);
    let Some((src, kind)) = place_of(&root, &from) else {
        return not_found("nothing to move");
    };
    let dir = parent(&to);
    let place = || match input.get("order") {
        Some(order) => reorder(home, id, &json!(dir), order).map(|_| ()),
        None => Ok(()),
    };
    if from == to {
        place()?;
        return Ok(to);
    }
    if kind == Kind::Folder && follow(&to, &from, "").is_some() {
        return invalid("a folder cannot go inside itself");
    }
    need_folder(&root, dir)?;
    let dst = root.join(&to);
    if from.to_lowercase() == to.to_lowercase() {
        // the same file on some systems: it goes through another name
        let aside = src.with_file_name(format!(".{}", new_id('m')));
        fs::rename(&src, &aside)?;
        fs::rename(&aside, &dst)?;
    } else {
        if is_taken(&root, &to) {
            return taken("already exists there");
        }
        fs::rename(&src, &dst)?;
    }
    move_mark(kind, &src, &dst);

    let mut order = Order::read(&root);
    if !order.is_empty() {
        if let Some(names) = order.get_mut(parent(&from)) {
            if parent(&from) == dir {
                for n in names.iter_mut().filter(|n| *n == base(&from)) {
                    *n = base(&to).into();
                }
            } else {
                names.retain(|n| n != base(&from));
            }
        }
        order.rename_folders(&from, &to);
        order.write(&root)?;
    }
    // the notes that show it, or something in it, follow
    repoint_all(&root.with_file_name("notes"), |f| {
        follow(f, &from, &to).unwrap_or_else(|| f.to_string())
    })?;
    place()?;
    let what = format!(
        "{}.{}",
        kind.as_str(),
        if parent(&from) == dir { "renamed" } else { "moved" }
    );
    activity::log(
        home,
        id,
        json!({ "kind": what, "ref": { "path": to }, "from": from, "to": to }),
    );
    Ok(to)
}

/// To another project, or to none; both sides keep a trace.
pub fn transfer(home: &Path, input: &Value) -> Result<String> {
    let (Some(from_id), Some(to_id)) = (input["fromProject"].as_str(), input["toProject"].as_str()) else {
        return invalid("source and destination projects are required");
    };
    if from_id == to_id {
        return rename(home, from_id, input);
    }
    let (root, to_root) = (files_dir(home, from_id)?, files_dir(home, to_id)?);
    let (from, to) = (clean(&input["from"], false)?, clean(&input["to"], false)?);
    let Some((src, kind)) = place_of(&root, &from) else {
        return not_found("nothing to move");
    };
    if !parent(&to).is_empty() {
        need_folder(&to_root, parent(&to))?;
    }
    if is_taken(&to_root, &to) {
        return taken("already exists there");
    }
    keep_shown(home, from_id, |f| {
        follow(f, &from, "")?;
        place_of(&root, f).filter(|(_, k)| *k == Kind::File).map(|(at, _)| at)
    })?;
    let dst = to_root.join(&to);
    fs::create_dir_all(dst.parent().unwrap_or(&dst))?;
    fs::rename(&src, &dst)?;
    move_mark(kind, &src, &dst);
    // the order inside a folder goes with it; its own place in the old one is dropped
    let (mut old, mut new) = (Order::read(&root), Order::read(&to_root));
    if let Some(names) = old.get_mut(parent(&from)) {
        names.retain(|n| n != base(&from));
    }
    for (dir, names) in old.take(&from, &to) {
        new.set(&dir, names);
    }
    old.write(&root)?;
    new.write(&to_root)?;
    if let Some(order) = input.get("order") {
        reorder(home, to_id, &json!(parent(&to)), order)?;
    }
    let what = format!("{}.moved", kind.as_str());
    for (id, path, other, way) in [(from_id, &from, to_id, "to"), (to_id, &to, from_id, "from")] {
        let r = json!({ "path": path, "project": other, "way": way });
        activity::log(home, id, json!({ "kind": what, "ref": r, "from": from, "to": to }));
    }
    Ok(to)
}

// ---------- the trash ----------

fn trash_of(home: &Path, id: &str) -> PathBuf {
    home.join("local").join("trash").join("files").join(id)
}

pub fn delete(home: &Path, id: &str, path: &Value) -> Result<Value> {
    let path = clean(path, false)?;
    let Some((src, kind)) = place_of(&files_dir(home, id)?, &path) else {
        return not_found("nothing to delete");
    };
    let stamp = stamp();
    let dst = trash_of(home, id).join(&stamp).join(&path);
    fs::create_dir_all(dst.parent().unwrap_or(&dst))?;
    fs::rename(&src, &dst)?;
    move_mark(kind, &src, &dst);
    activity::log(
        home,
        id,
        json!({ "kind": format!("{}.deleted", kind.as_str()), "ref": { "path": path } }),
    );
    Ok(json!({ "trash": stamp, "path": path }))
}

pub fn restore(home: &Path, id: &str, input: &Value) -> Result<String> {
    let root = files_dir(home, id)?;
    let Some(stamp) = input["trash"].as_str().filter(|t| is_stamp(t)) else {
        return invalid("nothing to restore");
    };
    let path = clean(&input["path"], false)?;
    let Some((src, kind)) = place_of(&trash_of(home, id).join(stamp), &path) else {
        return not_found("nothing to restore");
    };
    if is_taken(&root, &path) {
        return taken("is there again");
    }
    let dst = root.join(&path);
    fs::create_dir_all(dst.parent().unwrap_or(&dst))?;
    fs::rename(&src, &dst)?;
    move_mark(kind, &src, &dst);
    activity::log(
        home,
        id,
        json!({ "kind": format!("{}.restored", kind.as_str()), "ref": { "path": path } }),
    );
    Ok(path)
}

// ---------- to the interface ----------

const TYPES: [(&str, &str); 16] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("avif", "image/avif"),
    ("bmp", "image/bmp"),
    ("svg", "image/svg+xml"),
    ("mp4", "video/mp4"),
    ("webm", "video/webm"),
    ("mov", "video/quicktime"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("ogg", "audio/ogg"),
    ("m4a", "audio/mp4"),
    ("pdf", "application/pdf"),
];

/// How a file goes to the interface: its headers, and the part of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Served {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub from: u64,
    pub size: u64,
}

/// A file can come from anywhere, so none may run as part of Forge: only known kinds are shown, an SVG without scripts, and
/// everything else is text or a download. `lasting`: its address says which version it is.
pub fn serve(file: &Path, range: Option<&str>, download: bool, lasting: bool) -> Result<Served> {
    let meta = fs::metadata(file)?;
    let size = meta.len();
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let ext = ext_of(&name).trim_start_matches('.').to_lowercase();
    let known = TYPES.iter().find(|(e, _)| *e == ext).map(|(_, t)| *t);
    let changed = jiff::Timestamp::from_millisecond(clock::mtime(&meta) as i64).unwrap_or_default();
    let mut headers = vec![
        ("Content-Type", known.unwrap_or("text/plain; charset=utf-8").to_string()),
        ("X-Content-Type-Options", "nosniff".to_string()),
        (
            "Cache-Control",
            if lasting {
                "private, max-age=31536000, immutable"
            } else {
                "private, no-cache"
            }
            .to_string(),
        ),
        ("Accept-Ranges", "bytes".to_string()),
        (
            "Last-Modified",
            changed.strftime("%a, %d %b %Y %H:%M:%S GMT").to_string(),
        ),
    ];
    // the viewer of PDFs does not open in a sandbox; it runs apart from the page by itself
    if known != Some("application/pdf") {
        let rule = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
        headers.push(("Content-Security-Policy", rule.to_string()));
    }
    if download {
        let name = encode_part(&name)
            .replace('\'', "%27")
            .replace('(', "%28")
            .replace(')', "%29")
            .replace('*', "%2a");
        headers.push(("Content-Disposition", format!("attachment; filename*=UTF-8''{name}")));
    }
    // a video asks for the part it plays
    let part = crate::re!("^bytes=([0-9]+)-([0-9]*)$").captures(range.unwrap_or_default());
    let Some(part) = part else {
        return Ok(Served {
            status: 200,
            headers,
            from: 0,
            size,
        });
    };
    let from: u64 = part[1].parse().unwrap_or(u64::MAX);
    let last = size.saturating_sub(1);
    let to = part[2].parse().unwrap_or(last).min(last);
    if size == 0 || from > to {
        return Ok(Served {
            status: 416,
            headers: vec![("Content-Range", format!("bytes */{size}"))],
            from: 0,
            size: 0,
        });
    }
    headers.push(("Content-Range", format!("bytes {from}-{to}/{size}")));
    Ok(Served {
        status: 206,
        headers,
        from,
        size: to - from + 1,
    })
}
