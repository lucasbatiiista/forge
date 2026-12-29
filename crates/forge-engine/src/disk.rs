//! Small helpers over folders and files, with the same order on every system.

use std::{fs, path::Path};

use crate::clock;

/// Names in a folder, sorted; none when it is not there.
pub fn names(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    out.sort();
    out
}

pub fn folders(dir: &Path) -> Vec<String> {
    names(dir)
        .into_iter()
        .filter(|n| fs::symlink_metadata(dir.join(n)).is_ok_and(|m| m.is_dir()))
        .collect()
}

pub fn markdown(dir: &Path) -> Vec<String> {
    names(dir).into_iter().filter(|n| n.ends_with(".md")).collect()
}

/// A file someone may have saved in another encoding still reads.
pub fn read(file: &Path) -> std::io::Result<String> {
    fs::read(file).map(|b| String::from_utf8(b).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

/// Empty when it was removed meanwhile.
pub fn text(file: &Path) -> String {
    read(file).unwrap_or_default()
}

pub fn mtime(file: &Path) -> f64 {
    fs::metadata(file).map_or(0.0, |m| clock::mtime(&m))
}
