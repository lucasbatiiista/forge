//! The work plan as a list: what is wrong with it, and where the repos it creates go.

use std::collections::HashSet;

use super::{
    graph::cycle_in,
    types::{Criterion, PlanRepo, PlanUnit},
};
use crate::{re, text::trim};

pub fn uncovered<'a>(units: &[PlanUnit], criteria: &'a [Criterion]) -> Vec<&'a Criterion> {
    let covered = |c: &&Criterion| units.iter().any(|u| u.criteria.contains(&c.id));
    criteria.iter().filter(|c| !covered(c)).collect()
}

fn is_bad_part(p: &str) -> bool {
    trim(p).is_empty() || matches!(p, "." | "..") || p.eq_ignore_ascii_case(".git")
}
fn has_control(s: &str) -> bool {
    s.chars().any(|c| c < ' ')
}

/// A folder inside the project's, as it is written: "." is that one. None when it is not one.
pub fn clean_folder(v: &str) -> Option<String> {
    let v = trim(v);
    if re!("^[/~]|^[A-Za-z]:").is_match(v) {
        return None;
    }
    let path = v.replace('\\', "/");
    let path = path.trim_end_matches('/');
    let path = path.strip_prefix("./").unwrap_or(path);
    let bad = |p: &str| is_bad_part(p) || p.contains([':', '*', '?', '"', '<', '>', '|']) || has_control(p);
    (path == "." || !path.split('/').any(bad)).then(|| path.into())
}
/// Anywhere on this machine, as only the user says it: "/data/shop", "~/code/shop", "D:\code".
pub fn is_place(v: &str) -> bool {
    re!(r"^(/|~/|[A-Za-z]:[\\/])").is_match(v)
}
const SLASHES: [char; 2] = ['\\', '/'];
fn clean_place(v: &str) -> Option<String> {
    let s = trim(v).trim_end_matches(SLASHES);
    let mut parts = s.split(SLASHES).skip(1).peekable();
    (parts.peek().is_some() && !parts.any(is_bad_part) && !has_control(s)).then(|| s.into())
}
/// Where a repo goes, as it is kept: from the project's folder when it is in there, so that it holds on any machine.
pub fn folder_of(v: &str, root: Option<&str>) -> Option<String> {
    if !is_place(trim(v)) {
        return clean_folder(v);
    }
    let full = clean_place(v)?;
    let Some(base) = root.map(|r| r.trim_end_matches(SLASHES)).filter(|b| !b.is_empty()) else {
        return Some(full);
    };
    match full.strip_prefix(base) {
        Some("") => Some(".".into()),
        Some(rest) if rest.starts_with(SLASHES) => clean_folder(&rest[1..]),
        _ => Some(full),
    }
}
/// Empty when the project has no folder here.
pub fn full_path(folder: &str, root: Option<&str>) -> String {
    match root.filter(|r| !r.is_empty()).map(|r| r.trim_end_matches(SLASHES)) {
        _ if is_place(folder) => folder.into(),
        None => String::new(),
        Some(base) if folder == "." => base.into(),
        Some(base) => format!("{base}/{folder}"),
    }
}

/// One from the project's folder and one from elsewhere are told apart when the paths are known.
fn within(a: &str, b: &str) -> bool {
    let under = || a.replace('\\', "/").starts_with(&format!("{}/", b.replace('\\', "/")));
    a != b && is_place(a) == is_place(b) && (b == "." || under())
}

/// What is wrong with the repos to create; `known`: the project's.
pub fn check_repos(repos: &[PlanRepo], known: &[String], units: &[PlanUnit]) -> Vec<String> {
    let mut out = Vec::new();
    for (n, r) in repos.iter().enumerate() {
        let PlanRepo { name, folder, .. } = r;
        if !re!("^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$").is_match(name) || name.ends_with(".git") {
            out.push(format!(
                "\"{name}\" cannot be the name of a repo: use letters, numbers, dots and hyphens"
            ));
        }
        let twice = |x: &PlanRepo| x.name.to_lowercase() == name.to_lowercase();
        if repos[..n].iter().any(twice) || known.contains(name) {
            out.push(format!("there are two repos named \"{name}\""));
        }
        let clean = if is_place(folder) {
            clean_place(folder)
        } else {
            clean_folder(folder)
        };
        if clean.as_ref() != Some(folder) {
            out.push(format!(
                "the folder of \"{name}\" is a full path, or one inside the project's folder, like \"web\", or \".\" for that one"
            ));
        }
        for (m, x) in repos.iter().enumerate().filter(|(m, _)| *m != n) {
            if within(folder, &x.folder) || (*folder == x.folder && m < n) {
                out.push(format!(
                    "the folder of \"{name}\" is inside the one of \"{}\"; one repo cannot be inside another",
                    x.name
                ));
            }
        }
        if !units.iter().any(|u| u.repos.contains(name)) {
            out.push(format!("no work unit touches the repo \"{name}\""));
        }
    }
    out
}

/// Every problem at once, for whoever wrote the plan; `repos`: the names there are, in the project and in the plan.
pub fn check_plan(units: &[PlanUnit], criteria: &[Criterion], repos: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let keys: HashSet<&String> = units.iter().map(|u| &u.key).collect();
    if keys.len() != units.len() {
        out.push("two work units have the same key".to_string());
    }
    let names = repos.join(", ");
    for u in units {
        let key = &u.key;
        for c in u.criteria.iter().filter(|c| !criteria.iter().any(|x| x.id == **c)) {
            out.push(format!(
                "\"{key}\" covers {c}, which is not a criterion of the requirements"
            ));
        }
        for r in u.repos.iter().filter(|r| !repos.contains(r)) {
            let there = if repos.is_empty() {
                ", which has none: leave repos empty".into()
            } else {
                format!(" ({names})")
            };
            out.push(format!(
                "\"{key}\" touches the repo \"{r}\", which is not in the project{there}"
            ));
        }
        if u.repos.is_empty() && !repos.is_empty() {
            out.push(format!("\"{key}\" says no repo: name what it touches ({names})"));
        }
        for d in u.depends_on.iter().filter(|d| !keys.contains(d)) {
            out.push(format!("\"{key}\" depends on \"{d}\", which is not in the list"));
        }
    }
    let left = uncovered(units, criteria);
    if !left.is_empty() {
        let name = |c: &&Criterion| {
            if c.text.is_empty() {
                c.id.clone()
            } else {
                format!("{} ({})", c.id, c.text)
            }
        };
        let left: Vec<String> = left.iter().map(name).collect();
        out.push(format!("no work unit covers {}", left.join("; ")));
    }
    if let Some(cycle) = cycle_in(units) {
        out.push(format!("the dependencies go around in a circle: {}", cycle.join(" → ")));
    }
    out
}

/// A project that has no repo gets one, in its own folder, when the plan names none: where the code goes is always said.
pub fn placed(
    project: &str,
    known: &[String],
    mut repos: Vec<PlanRepo>,
    mut units: Vec<PlanUnit>,
) -> (Vec<PlanRepo>, Vec<PlanUnit>) {
    let names_one = units.iter().any(|u| !u.repos.is_empty());
    if !known.is_empty() || repos.len() > 1 || (repos.is_empty() && names_one) {
        return (repos, units);
    }
    if repos.is_empty() {
        repos.push(PlanRepo {
            name: project.into(),
            folder: ".".into(),
            host: None,
        });
    }
    for u in units.iter_mut().filter(|u| u.repos.is_empty()) {
        u.repos.push(repos[0].name.clone());
    }
    (repos, units)
}
