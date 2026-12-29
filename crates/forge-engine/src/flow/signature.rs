//! What the live updates watch of a project's intents. Only file dates and sizes, no parsing: it runs every second.

use std::{fs, path::Path};

use crate::{clock, disk};

const FILES: [&str; 5] = ["intent.yaml", "interview.yaml", "prd.md", "spec.md", "reviews.yaml"];

pub fn intents(project: &Path) -> String {
    let dir = project.join("work");
    let mut parts = Vec::new();
    for name in disk::names(&dir) {
        for f in FILES {
            if let Ok(meta) = fs::metadata(dir.join(&name).join(f)) {
                parts.push(format!("{name}/{f}:{}:{}", clock::mtime(&meta), meta.len()));
            }
        }
        // each write replaces a unit's file, which changes the folder's date
        if let Ok(meta) = fs::metadata(dir.join(&name).join("units")) {
            parts.push(format!("{name}/units:{}", clock::mtime(&meta)));
        }
    }
    parts.join(",")
}
