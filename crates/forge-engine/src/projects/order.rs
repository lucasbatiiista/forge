//! The order the user gave to what is in each folder, in `.order.json` at the top: `{ "<folder>": ["<name>", …] }`, ""
//! being the top. What is not in it was added later.

use std::{fs, path::Path};

use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::{disk, error::Result};

const FILE: &str = ".order.json";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Order(Vec<(String, Vec<String>)>);

impl Serialize for Order {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.collect_map(self.0.iter().map(|(k, v)| (k, v)))
    }
}

pub fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}
pub fn base(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}
pub fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_string()
    } else {
        format!("{dir}/{name}")
    }
}
/// The path of something at `path` once `from`, which it is or is in, is called `to`; none when it is elsewhere.
pub fn follow(path: &str, from: &str, to: &str) -> Option<String> {
    let rest = path.strip_prefix(from)?;
    (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
}

fn clean(names: impl Iterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in names.filter(|n| !n.is_empty() && !n.contains('/')) {
        if !out.contains(&n) {
            out.push(n);
        }
    }
    out
}

impl Order {
    pub fn read(root: &Path) -> Self {
        let Ok(Value::Object(o)) = serde_json::from_str(&disk::text(&root.join(FILE))) else {
            return Self::default();
        };
        let names = |v: Value| match v {
            Value::Array(a) => clean(a.into_iter().filter_map(|x| x.as_str().map(str::to_string))),
            _ => Vec::new(),
        };
        Self(
            o.into_iter()
                .map(|(k, v)| (k, names(v)))
                .filter(|(_, v)| !v.is_empty())
                .collect(),
        )
    }

    /// Empty folders are not kept, nor is a file with nothing in it.
    pub fn write(self, root: &Path) -> Result<Self> {
        let kept = self
            .0
            .into_iter()
            .map(|(k, v)| (k, clean(v.into_iter())))
            .filter(|(_, v)| !v.is_empty());
        let kept = Self(kept.collect());
        let file = root.join(FILE);
        if kept.is_empty() {
            let _ = fs::remove_file(file);
        } else {
            fs::create_dir_all(root)?;
            fs::write(
                file,
                format!("{}\n", serde_json::to_string_pretty(&kept).unwrap_or_default()),
            )?;
        }
        Ok(kept)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn get(&self, dir: &str) -> Option<&Vec<String>> {
        self.0.iter().find(|(k, _)| k == dir).map(|(_, v)| v)
    }
    pub fn get_mut(&mut self, dir: &str) -> Option<&mut Vec<String>> {
        self.0.iter_mut().find(|(k, _)| k == dir).map(|(_, v)| v)
    }
    pub fn set(&mut self, dir: &str, names: Vec<String>) {
        match self.get_mut(dir) {
            Some(v) => *v = names,
            None => self.0.push((dir.to_string(), names)),
        }
    }
    pub fn rename_folders(&mut self, from: &str, to: &str) {
        for (dir, _) in &mut self.0 {
            if let Some(now) = follow(dir, from, to) {
                *dir = now;
            }
        }
    }
    /// Takes out what is said of a folder and of those in it.
    pub fn take(&mut self, from: &str, to: &str) -> Vec<(String, Vec<String>)> {
        let mut out = Vec::new();
        self.0.retain(|(dir, names)| match follow(dir, from, to) {
            Some(now) => {
                out.push((now, names.clone()));
                false
            }
            None => true,
        });
        out
    }
}
