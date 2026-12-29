//! The files of a project's implementation folder, for an agent inside the app that has no tool of its own to look at
//! them. Only what git knows and does not ignore, and only inside the project's folders.

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use globset::{GlobBuilder, GlobMatcher};
use serde::Serialize;

use crate::{
    disk,
    error::*,
    projects::settings::{self, expand},
    system::{self, Options, holds, within},
    text,
};

const LIST_MAX: usize = 400;
const FILES_MAX: usize = 20_000;
const MATCHES_MAX: usize = 80;
const SIZE_MAX: u64 = 1_000_000;
const LINES_MAX: usize = 600;
const CHARS_MAX: usize = 60_000;
/// Without git to say what is generated.
const SKIP: [&str; 9] = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    "target",
    "vendor",
    ".venv",
];

#[derive(Debug, Serialize)]
pub struct Files {
    pub folder: PathBuf,
    pub files: Vec<String>,
    pub total: usize,
}
#[derive(Debug, Serialize)]
pub struct Part {
    pub folder: PathBuf,
    pub file: String,
    pub from: usize,
    pub lines: usize,
    pub text: String,
}
#[derive(Debug, Serialize)]
pub struct Match {
    pub file: String,
    pub line: usize,
    pub text: String,
}
#[derive(Debug, Serialize)]
pub struct Found {
    pub folder: PathBuf,
    pub matches: Vec<Match>,
    pub more: bool,
}

/// Without the prefix that Windows puts in a path it resolved, which git does not take.
fn real(path: &Path) -> std::io::Result<PathBuf> {
    let path = path.canonicalize()?;
    let shown = path.to_string_lossy();
    let plain = shown.strip_prefix(r"\\?\").filter(|p| !p.starts_with("UNC"));
    Ok(plain.map_or_else(|| path.clone(), PathBuf::from))
}

/// The project's implementation folder, then its clones outside it.
fn folders(home: &Path, project: &str) -> Result<Vec<PathBuf>> {
    let s = settings::read(home, project)?;
    let own = s.folder.filter(|f| f.exists).map(|f| f.path);
    let repos = s.repos.into_iter().filter(|r| r.found).filter_map(|r| r.path);
    let mut all: Vec<PathBuf> = Vec::new();
    for p in own.into_iter().chain(repos) {
        let p = real(&expand(&p)).or_else(|e| invalid(format!("cannot open {p}: {e}")))?;
        if !all.contains(&p) {
            all.push(p);
        }
    }
    Ok(all)
}

/// The folder, and what is asked for in it; a link that leads out of the project's folders is out.
fn place(home: &Path, project: &str, path: Option<&str>) -> Result<(PathBuf, PathBuf)> {
    let folders = folders(home, project)?;
    if folders.is_empty() {
        return invalid("this project has no implementation folder on this machine");
    }
    for folder in folders {
        // an absolute path takes the place of the folder
        if let Ok(at) = real(&folder.join(path.unwrap_or(".")))
            && holds(&folder, &at)
        {
            return Ok((folder, at));
        }
    }
    not_found(format!(
        "no \"{}\" in the project's implementation folders",
        path.unwrap_or("undefined")
    ))
}

fn files_in(path: &Path) -> Vec<PathBuf> {
    let is_folder = path.is_dir();
    let at = if is_folder { path } else { path.parent().unwrap_or(path) };
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let what = if is_folder {
        ".".to_string()
    } else {
        format!(":(literal){name}")
    };
    let folder = at.to_string_lossy();
    let git = system::run(
        "git",
        &[
            "-C",
            &folder,
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            &what,
        ],
        &Options {
            timeout: Some(Duration::from_secs(10)),
            ..Options::default()
        },
    );
    if git.ok {
        let mut seen = BTreeSet::new();
        let names = git.out.split('\0').filter(|f| !f.is_empty() && seen.insert(*f));
        return names.take(FILES_MAX).map(|f| at.join(f)).collect();
    }
    if !is_folder {
        return vec![path.into()];
    }
    let mut files = Vec::new();
    walk(at, &mut files);
    files
}
fn walk(dir: &Path, files: &mut Vec<PathBuf>) {
    for name in disk::names(dir) {
        let at = dir.join(&name);
        let Ok(kind) = fs::symlink_metadata(&at) else { continue };
        if name.starts_with('.') || SKIP.contains(&name.as_str()) || files.len() >= FILES_MAX {
            continue;
        }
        if kind.is_dir() {
            walk(&at, files);
        } else if kind.is_file() {
            files.push(at);
        }
    }
}

fn glob(pattern: Option<&str>) -> Result<Option<GlobMatcher>> {
    let made = pattern.map(|p| GlobBuilder::new(p).literal_separator(true).build());
    match made.transpose() {
        Ok(g) => Ok(g.map(|g| g.compile_matcher())),
        Err(e) => invalid(format!("not a pattern of names: {e}")),
    }
}
/// Its path or only its name.
fn fits(glob: Option<&GlobMatcher>, name: &str) -> bool {
    glob.is_none_or(|g| g.is_match(name) || g.is_match(name.rsplit('/').next().unwrap_or(name)))
}

pub fn list(home: &Path, project: &str, path: Option<&str>, pattern: Option<&str>) -> Result<Files> {
    let (folder, at) = place(home, project, path)?;
    let glob = glob(pattern)?;
    let mut files: Vec<String> = files_in(&at).iter().map(|f| within(&folder, f)).collect();
    files.retain(|f| fits(glob.as_ref(), f));
    files.sort();
    let total = files.len();
    files.truncate(LIST_MAX);
    Ok(Files { folder, files, total })
}

pub fn read(home: &Path, project: &str, path: &str, from: usize, count: usize) -> Result<Part> {
    let (folder, at) = place(home, project, Some(path))?;
    let Some(meta) = fs::metadata(&at).ok().filter(fs::Metadata::is_file) else {
        return invalid(format!("\"{path}\" is not a file; use list_files"));
    };
    if files_in(&at).is_empty() {
        return invalid(format!("git ignores \"{path}\", so it is not shown"));
    }
    if meta.len() > SIZE_MAX {
        return invalid(format!("\"{path}\" is too big to read here"));
    }
    let body = disk::read(&at).or_else(|e| invalid(format!("cannot read \"{path}\": {e}")))?;
    if body.contains('\0') {
        return invalid(format!("\"{path}\" is not text"));
    }
    let lines: Vec<&str> = body.split('\n').collect();
    let start = from.saturating_sub(1).min(lines.len());
    let end = (start + count.min(LINES_MAX)).min(lines.len());
    Ok(Part {
        file: within(&folder, &at),
        folder,
        from,
        lines: lines.len(),
        text: text::cut(&lines[start..end].join("\n"), CHARS_MAX).into(),
    })
}

/// Ignoring case.
pub fn search(home: &Path, project: &str, wanted: &str, path: Option<&str>, pattern: Option<&str>) -> Result<Found> {
    let (folder, at) = place(home, project, path)?;
    let (glob, wanted) = (glob(pattern)?, wanted.to_lowercase());
    let mut matches = Vec::new();
    for file in files_in(&at) {
        let name = within(&folder, &file);
        // one that is gone meanwhile, or cannot be read, has nothing to show
        let small = |m: &fs::Metadata| m.is_file() && m.len() <= SIZE_MAX;
        if !fits(glob.as_ref(), &name) || !fs::symlink_metadata(&file).is_ok_and(|m| small(&m)) {
            continue;
        }
        let Ok(body) = disk::read(&file) else { continue };
        if body.contains('\0') {
            continue;
        }
        for (n, line) in body.split('\n').enumerate() {
            if !line.to_lowercase().contains(&wanted) {
                continue;
            }
            if matches.len() >= MATCHES_MAX {
                return Ok(Found {
                    folder,
                    matches,
                    more: true,
                });
            }
            matches.push(Match {
                file: name.clone(),
                line: n + 1,
                text: text::cut(text::trim(line), 240).into(),
            });
        }
    }
    Ok(Found {
        folder,
        matches,
        more: false,
    })
}
