//! File names a person can read, for what Forge writes in a project's folder. A task's file is called like the task, and
//! its id, which every link uses, is inside it.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

use regex::Regex;
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

use crate::{disk, error::Result, formats::yaml, re, text::*};

const PART_MAX: usize = 120;

pub fn is_task_id(id: &str) -> bool {
    re!("^t[a-z0-9]{4,24}$").is_match(id)
}
pub fn is_comment_id(id: &str) -> bool {
    re!("^c[a-z0-9]{4,32}$").is_match(id)
}
/// Characters some system refuses in a file's name.
pub fn is_bad(c: char) -> bool {
    c < ' ' || r#"<>:"|?*\/"#.contains(c)
}
/// Names Windows keeps for itself.
pub fn is_reserved(name: &str) -> bool {
    re!(r"(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)").is_match(name)
}

pub fn ext_of(name: &str) -> &str {
    // counted from the end: the last dot, with 1 to 12 characters after it
    name.rfind('.').map_or("", |at| {
        if (1..=12).contains(&len(&name[at + 1..])) {
            &name[at..]
        } else {
            ""
        }
    })
}

/// Any file name, made one that every system takes.
pub fn safe_name(raw: &str) -> String {
    let name: String = raw.nfc().map(|c| if is_bad(c) { '-' } else { c }).collect();
    let name = name.trim_matches(|c| c == '.' || is_space(c));
    let ext = ext_of(name);
    let stem = trim(cut(&name[..name.len() - ext.len()], PART_MAX - 8 - len(ext)));
    let stem = if stem.is_empty() { "file" } else { stem };
    format!("{}{stem}{ext}", if is_reserved(name) { "_" } else { "" })
}

/// A name nobody has there, whatever its case: "map.png", "map (2).png"…
pub fn free_name(dir: &Path, name: &str) -> String {
    let taken: Vec<String> = disk::names(dir).iter().map(|n| n.to_lowercase()).collect();
    let ext = ext_of(name);
    let stem = &name[..name.len() - ext.len()];
    let free = |n: &String| !taken.contains(&n.to_lowercase());
    std::iter::once(name.to_string())
        .chain((2..).map(|n| format!("{stem} ({n}){ext}")))
        .find(free)
        .expect("endless")
}

/// "map", "map-2"…; `ext` is ".md", or nothing for a folder.
pub fn free_slug(dir: &Path, slug: &str, ext: &str) -> String {
    std::iter::once(format!("{slug}{ext}"))
        .chain((2..).map(|n| format!("{slug}-{n}{ext}")))
        .find(|n| !dir.join(n).exists())
        .expect("endless")
}

/// "map-2" is still called "map".
pub fn is_called(name: &str, slug: &str) -> bool {
    name.strip_prefix(slug)
        .is_some_and(|rest| re!(r"^(-[0-9]+)?\.md$").is_match(rest))
}

// ---------- ids inside the files ----------

/// A key of the frontmatter, without reading the whole of it.
fn key_in(text: &str, key: &str) -> Option<String> {
    let (head, _) = front_matter(text)?;
    let key = Regex::new(&format!(r#"(?m)^{key}: *"?([a-z0-9]+)"? *\r?$"#)).expect("a valid pattern");
    Some(key.captures(head)?[1].to_string())
}

/// The id inside; in files from before (and those of an older Forge), the file's name.
pub fn id_of(name: &str, text: &str, is_id: fn(&str) -> bool) -> Option<String> {
    let stem = name.strip_suffix(".md").unwrap_or(name).to_string();
    [key_in(text, "id"), Some(stem)]
        .into_iter()
        .flatten()
        .find(|id| is_id(id))
}

fn find_in(dir: &Path, id: &str, is_id: fn(&str) -> bool) -> Option<PathBuf> {
    let old = format!("{id}.md");
    std::iter::once(old)
        .chain(disk::markdown(dir))
        .map(|name| (dir.join(&name), name))
        .find_map(|(file, name)| {
            (file.exists() && id_of(&name, &disk::text(&file), is_id).as_deref() == Some(id)).then_some(file)
        })
}

pub fn find_task_file(tasks: &Path, id: &str) -> Option<PathBuf> {
    is_task_id(id).then(|| find_in(tasks, id, is_task_id)).flatten()
}

pub fn find_comment_file(dirs: &[PathBuf], id: &str) -> Option<PathBuf> {
    is_comment_id(id)
        .then(|| dirs.iter().find_map(|d| find_in(d, id, is_comment_id)))
        .flatten()
}

// ---------- tasks ----------

/// What a task's file is called, without the .md: its title, or how its description starts.
pub fn task_slug(title: &str, body: &str) -> String {
    Some(slug_of(&task_label(title, body, 300)))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "task".into())
}

/// The file, and the folder of its comments, follow the task's name; `changed`: it has a new one. Returns whether
/// anything was renamed.
pub fn name_task(tasks: &Path, name: &str, id: &str, title: &str, body: &str, changed: bool) -> Result<bool> {
    let slug = task_slug(title, body);
    let mut now = name.to_string();
    if if changed {
        name != format!("{slug}.md")
    } else {
        !is_called(name, &slug)
    } {
        now = free_slug(tasks, &slug, ".md");
        fs::rename(tasks.join(name), tasks.join(&now))?;
    }
    let root = tasks.join("comments");
    let stem = now.strip_suffix(".md").unwrap_or(&now);
    let folders = comment_folders(tasks, id);
    let moves = matches!(&folders[..], [one] if one != stem) && !root.join(stem).exists();
    if moves {
        fs::rename(root.join(&folders[0]), root.join(stem))?;
    }
    Ok(moves || now != name)
}

// ---------- comments: comments/<the task's file name>/<when>-<who>.md, each with its id and its task's ----------

fn owner_of(dir: &Path, folder: &str) -> Option<String> {
    disk::markdown(dir)
        .iter()
        .filter_map(|f| key_in(&disk::text(&dir.join(f)), "task"))
        .find(|id| is_task_id(id))
        .or_else(|| is_task_id(folder).then(|| folder.to_string()))
}

/// Whose each folder of comments is; two machines can leave a task with two.
pub fn comment_owners(tasks: &Path) -> BTreeMap<String, Vec<String>> {
    let root = tasks.join("comments");
    let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for folder in disk::folders(&root) {
        if let Some(id) = owner_of(&root.join(&folder), &folder) {
            out.entry(id).or_default().push(folder);
        }
    }
    out
}

pub fn comment_folders(tasks: &Path, id: &str) -> Vec<String> {
    comment_owners(tasks).remove(id).unwrap_or_default()
}

/// Without the .md: "2026-12-22-1939-joao".
pub fn comment_slug(created: &str, author: &str) -> String {
    let when = re!(r"^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}):([0-9]{2})")
        .captures(created)
        .map(|m| format!("{} {}{}", &m[1], &m[2], &m[3]))
        .unwrap_or_default();
    Some(slug_of(&format!("{when} {author}")))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "comment".into())
}

// ---------- files from before, called by their ids ----------

fn titles_in(activity: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for f in disk::names(activity).iter().filter(|n| n.ends_with(".jsonl")) {
        for line in disk::text(&activity.join(f)).lines() {
            let Ok(ev) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if let (Some(task), Some(title)) = (ev["ref"]["task"].as_str(), ev["ref"]["title"].as_str())
                && !title.is_empty()
            {
                out.insert(task.to_string(), title.to_string());
            }
        }
    }
    out
}

fn with_keys(file: &Path, text: &str, keys: &[(&str, &str)]) -> Result<()> {
    let missing: String = keys
        .iter()
        .filter(|(k, _)| key_in(text, k).is_none())
        .map(|(k, v)| format!("{k}: \"{v}\"\n"))
        .collect();
    if let Some(start) = re!(r"\A---\r?\n").find(text).filter(|_| !missing.is_empty()) {
        fs::write(file, format!("{}{missing}{}", start.as_str(), &text[start.end()..]))?;
    }
    Ok(())
}

/// Gives every file the name it should have: nothing else in them changes but the id written inside. In order, so two
/// machines that do it on their own come to the same names. Returns how many changed; the next time, none.
pub fn name_old_files(tasks: &Path) -> Result<usize> {
    let mut n = 0;
    let root = tasks.join("comments");
    for (task, folders) in comment_owners(tasks) {
        for dir in folders.iter().map(|f| root.join(f)) {
            for f in disk::markdown(&dir) {
                let text = disk::text(&dir.join(&f));
                let (Some((head, _)), Some(id)) = (front_matter(&text), id_of(&f, &text, is_comment_id)) else {
                    continue;
                };
                let line = |k: &str| {
                    let re = Regex::new(&format!(r#"(?m)^{k}: *"?(.*?)"? *\r?$"#)).expect("a valid pattern");
                    re.captures(head).map(|m| m[1].to_string()).unwrap_or_default()
                };
                let slug = comment_slug(&line("created"), &line("author"));
                with_keys(&dir.join(&f), &text, &[("id", &id), ("task", &task)])?;
                if !is_called(&f, &slug) {
                    fs::rename(dir.join(&f), dir.join(free_slug(&dir, &slug, ".md")))?;
                    n += 1;
                }
            }
        }
    }
    // the comments of a task deleted since: the activity remembers its title
    let left: Vec<String> = comment_owners(tasks)
        .into_iter()
        .filter(|(task, folders)| folders.contains(task) && find_task_file(tasks, task).is_none())
        .map(|(task, _)| task)
        .collect();
    if !left.is_empty() {
        let titles = titles_in(&tasks.with_file_name("activity"));
        for task in left {
            let Some(title) = titles.get(&task) else { continue };
            if disk::markdown(&root.join(&task)).is_empty() {
                continue;
            }
            fs::rename(root.join(&task), root.join(free_slug(&root, &task_slug(title, ""), "")))?;
            n += 1;
        }
    }
    for f in disk::markdown(tasks) {
        let text = disk::text(&tasks.join(&f));
        let (Some((head, body)), Some(id)) = (front_matter(&text), id_of(&f, &text, is_task_id)) else {
            continue;
        };
        let Ok(head) = yaml::parse(head) else { continue }; // left as it is, to be fixed by hand
        let title = match &head["title"] {
            Value::Null => "",
            Value::String(s) => s,
            _ => continue,
        };
        with_keys(&tasks.join(&f), &text, &[("id", &id)])?;
        n += usize::from(name_task(tasks, &f, &id, title, body, false)?);
    }
    Ok(n)
}
