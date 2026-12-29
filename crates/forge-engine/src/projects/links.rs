//! The project's own files a note shows. The note links the file itself, relative to where the note is, as any markdown
//! editor expects: `![](../files/refs/map%20(1).png)`, one more "../" for each folder the note is in. So a file or a note
//! that moves needs its links pointed again; nothing is copied.

use std::{
    fs::{self, File, FileTimes},
    path::Path,
    time::Duration,
};

use regex::{Captures, Regex};

use crate::{
    disk,
    error::Result,
    re,
    text::{decode_path, encode_path},
};

fn link() -> &'static Regex {
    re!(r"(\]\()((?:\.\./)+)files/([^)\s]+)")
}

pub fn depth_of(note: &str) -> usize {
    note.matches('/').count()
}
fn ups(m: &Captures) -> usize {
    m[2].len() / 3
}

/// The kept files a text links, from a note `depth` folders deep.
pub fn files_in(text: &str, depth: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for m in link().captures_iter(text).filter(|m| ups(m) == depth + 1) {
        let path = decode_path(&m[3]);
        if !out.contains(&path) {
            out.push(path);
        }
    }
    out
}

/// The text with its links to kept files as they are for a note at depth `to`; `now` says where each file is: another
/// path of `files/`, or, starting with "./", one inside the notes.
pub fn repoint(text: &str, from: usize, to: usize, mut now: impl FnMut(&str) -> String) -> String {
    link()
        .replace_all(text, |m: &Captures| {
            if ups(m) != from + 1 {
                return m[0].to_string(); // not the project's files
            }
            let old = decode_path(&m[3]);
            let now = now(&old);
            if now == old && from == to {
                return m[0].to_string();
            }
            match now.strip_prefix("./") {
                Some(inside) => format!("{}{}{}", &m[1], "../".repeat(to), encode_path(inside)),
                None => format!("{}{}files/{}", &m[1], "../".repeat(to + 1), encode_path(&now)),
            }
        })
        .into_owned()
}

/// A change of ours, not of the user: the note is not "changed last" for it. `seen`: an open page has to read it again,
/// which it does when the date is another.
pub fn rewrite(file: &Path, text: &str, seen: bool) -> Result<()> {
    let meta = fs::metadata(file)?;
    fs::write(file, text)?;
    let changed = meta.modified()? + Duration::from_millis(if seen { 5 } else { 0 });
    let read = meta.accessed().unwrap_or(changed);
    File::options()
        .write(true)
        .open(file)?
        .set_times(FileTimes::new().set_accessed(read).set_modified(changed))?;
    Ok(())
}

pub fn is_note(name: &str) -> bool {
    re!(r"(?i)\.md$").is_match(name)
}

/// The notes of a folder, by path; links are not followed.
pub fn notes_under(root: &Path) -> Vec<String> {
    fn walk(root: &Path, prefix: &str, depth: usize, out: &mut Vec<String>) {
        if depth > 8 {
            return;
        }
        for name in disk::names(&root.join(prefix))
            .into_iter()
            .filter(|n| !n.starts_with('.'))
        {
            let path = super::order::join(prefix, &name);
            match fs::symlink_metadata(root.join(&path)) {
                Ok(m) if m.is_dir() => walk(root, &path, depth + 1, out),
                Ok(m) if m.is_file() && is_note(&name) => out.push(path),
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    walk(root, "", 1, &mut out);
    out.sort();
    out
}

/// Every note of the folder, its links to kept files pointed again.
pub fn repoint_all(notes: &Path, mut now: impl FnMut(&str) -> String) -> Result<()> {
    for note in notes_under(notes) {
        let file = notes.join(&note);
        let text = disk::read(&file)?;
        let next = repoint(&text, depth_of(&note), depth_of(&note), &mut now);
        if next != text {
            rewrite(&file, &next, true)?;
        }
    }
    Ok(())
}
