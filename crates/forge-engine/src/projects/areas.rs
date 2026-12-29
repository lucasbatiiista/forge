//! Areas: the user's own groups above projects. A filter with settings of its own, not a wall: project ids stay unique
//! across areas, and moving a project to another area changes one field.
//! - The list lives in `config.toml` `[areas] list` (synced). Without it there is one area, "personal".
//! - A project's area is `area:` in its `project.yaml`; missing or unknown means the first area.
//! - Tasks and notes without a project belong to an area: scope id `_<area>` (`_general` for "personal"), stored at the
//!   home's root for "personal" and in `areas/<id>/` for the others.
//! - The area shown on this machine is `[areas] current` in `local/machine.toml` (never synced): an id, or "all".

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{activity, project::pulse_file};
use crate::{
    config::{self, LIMITS, Limits, config_file, machine_file, write_section},
    disk,
    error::*,
    formats::yaml,
    re,
    text::{cut, len, one_line, quoted, slug_cut, trim},
};

pub const DEFAULT_AREA: &str = "personal";
pub const ALL_AREAS: &str = "all";
pub const COLORS: [&str; 8] = ["blue", "green", "amber", "violet", "rose", "teal", "orange", "slate"];
pub const ICONS: [&str; 10] = [
    "user",
    "briefcase",
    "graduation-cap",
    "heart",
    "house",
    "rocket",
    "book",
    "dumbbell",
    "palette",
    "users",
];
pub const AREAS_MAX: usize = 12;
pub const AREA_NAME_MAX: usize = 30;

fn is_reserved(id: &str) -> bool {
    id == ALL_AREAS || id == "general"
}
pub fn is_area_id(id: &str) -> bool {
    re!("^[a-z0-9][a-z0-9-]{0,31}$").is_match(id)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Area {
    pub id: String,
    /// Empty: the default name in the page's language (the first area, before the user names it).
    pub name: String,
    pub color: String,
    pub icon: String,
    /// Its own limits: how many active projects, when one cools, how far ahead deadlines show.
    pub focus: Limits,
}

/// From the file's keys or the page's (`focus`); anything out of range keeps the base.
fn clean_focus(o: &Value, base: Limits) -> Limits {
    let mut out = base;
    for (page, file, _) in LIMITS {
        let v = &o["focus"][page];
        out.set(page, if v.is_null() { &o[file] } else { v });
    }
    out
}

fn clean_area(o: &Value, base: Limits) -> Option<Area> {
    let id = o["id"].as_str().filter(|id| is_area_id(id) && !is_reserved(id))?;
    let one_of = |k: &str, all: &[&str]| {
        let v = o[k].as_str().unwrap_or_default();
        if all.contains(&v) {
            v.to_string()
        } else {
            all[0].to_string()
        }
    };
    Some(Area {
        id: id.to_string(),
        name: cut(&one_line(o["name"].as_str().unwrap_or_default()), AREA_NAME_MAX).to_string(),
        color: one_of("color", &COLORS),
        icon: one_of("icon", &ICONS),
        focus: clean_focus(o, base),
    })
}

/// Never empty.
pub fn read(home: &Path) -> Vec<Area> {
    let base = config::limits(home);
    let mut out: Vec<Area> = Vec::new();
    for area in config::read(&config_file(home))["areas"]["list"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| clean_area(x, base))
    {
        if !out.iter().any(|a| a.id == area.id) {
            out.push(area);
        }
    }
    if out.is_empty() {
        out.push(Area {
            id: DEFAULT_AREA.into(),
            name: String::new(),
            color: "blue".into(),
            icon: "user".into(),
            focus: base,
        });
    }
    out
}

fn write_list(home: &Path, areas: &[Area]) -> Result<()> {
    let row = |a: &Area| {
        format!(
            "  {{ id = {}, name = {}, color = {}, icon = {}, {} }},",
            quoted(&a.id),
            quoted(&a.name),
            quoted(&a.color),
            quoted(&a.icon),
            a.focus.lines().join(", ")
        )
    };
    let rows: Vec<String> = areas.iter().map(row).collect();
    write_section(
        &config_file(home),
        "areas",
        &format!("list = [\n{}\n]", rows.join("\n")),
    )
}

// ---------- tasks and notes without a project ----------

pub fn loose_id(area: &str) -> String {
    format!("_{}", if area == DEFAULT_AREA { "general" } else { area })
}
pub fn is_loose(id: &str) -> bool {
    id.starts_with('_')
}
pub fn loose_area(id: &str) -> Result<&str> {
    let area = if id == "_general" {
        DEFAULT_AREA
    } else {
        id.get(1..).unwrap_or_default()
    };
    if is_area_id(area) {
        Ok(area)
    } else {
        not_found(format!("no area \"{area}\""))
    }
}
/// Every loose scope that has an area.
pub fn loose_ids(home: &Path) -> Vec<String> {
    read(home).iter().map(|a| loose_id(&a.id)).collect()
}

/// The folder of a project, or the one that holds an area's loose tasks, notes and files.
pub fn scope_root(home: &Path, id: &str) -> Result<PathBuf> {
    if !is_loose(id) {
        return Ok(home.join("projects").join(id));
    }
    let area = loose_area(id)?;
    Ok(if area == DEFAULT_AREA {
        home.to_path_buf()
    } else {
        home.join("areas").join(area)
    })
}

/// The same, refused for a project that does not exist.
pub fn scope(home: &Path, id: &str) -> Result<PathBuf> {
    if !is_loose(id) && !pulse_file(home, id)?.exists() {
        return not_found(format!("no project \"{id}\""));
    }
    scope_root(home, id)
}

// ---------- a project's area ----------

pub fn project_yaml(home: &Path, id: &str) -> PathBuf {
    home.join("projects").join(id).join("project.yaml")
}

/// A YAML file that holds keys; empty when it is missing, broken or something else.
pub fn read_yaml(file: &Path) -> Map<String, Value> {
    match disk::read(file).map(|t| yaml::parse(&t)) {
        Ok(Ok(Value::Object(o))) => o,
        _ => Map::new(),
    }
}
pub fn write_yaml(file: &Path, data: &Map<String, Value>) -> Result<()> {
    Ok(fs::write(
        file,
        format!("{}\n", yaml::stringify(&Value::Object(data.clone()))),
    )?)
}

pub fn of_project(home: &Path, id: &str, areas: &[Area]) -> String {
    read_yaml(&project_yaml(home, id))
        .get("area")
        .and_then(Value::as_str)
        .filter(|a| areas.iter().any(|x| x.id == *a))
        .unwrap_or(&areas[0].id)
        .to_string()
}

pub fn set_of_project(home: &Path, id: &str, area: &Value) -> Result<String> {
    if !pulse_file(home, id)?.exists() {
        return not_found(format!("no project \"{id}\""));
    }
    let areas = read(home);
    let Some(area) = area.as_str().filter(|a| areas.iter().any(|x| x.id == *a)) else {
        return invalid("no such area");
    };
    let file = project_yaml(home, id);
    let mut data = read_yaml(&file);
    let from = of_project(home, id, &areas);
    data.insert("area".into(), json!(area));
    write_yaml(&file, &data)?;
    if from != area {
        activity::log(home, id, json!({ "kind": "project.area", "from": from, "to": area }));
    }
    Ok(area.to_string())
}

// ---------- this machine's choice ----------

pub fn current(home: &Path, areas: &[Area]) -> String {
    let file = config::read(&machine_file(home));
    let chosen = file["areas"]["current"].as_str().unwrap_or_default();
    if chosen == ALL_AREAS || areas.iter().any(|a| a.id == chosen) {
        chosen.to_string()
    } else if areas.len() > 1 {
        ALL_AREAS.to_string()
    } else {
        areas[0].id.clone()
    }
}

pub fn set_current(home: &Path, area: &Value) -> Result<String> {
    let areas = read(home);
    let Some(area) = area
        .as_str()
        .filter(|a| *a == ALL_AREAS || areas.iter().any(|x| x.id == *a))
    else {
        return invalid("no such area");
    };
    write_section(&machine_file(home), "areas", &format!("current = {}", quoted(area)))?;
    Ok(area.to_string())
}

// ---------- what an area holds ----------

#[derive(Debug, Clone, Default, Serialize)]
pub struct Counts {
    pub projects: usize,
    pub tasks: usize,
    pub notes: usize,
    pub files: usize,
}

pub(crate) fn count_files(dir: &Path, ext: &str) -> usize {
    disk::names(dir)
        .iter()
        .filter(|n| !n.starts_with('.') && !(ext == ".md" && *n == "comments"))
        .map(|n| {
            let path = dir.join(n);
            let is_dir = fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir());
            if is_dir {
                count_files(&path, ext)
            } else {
                usize::from(n.ends_with(ext))
            }
        })
        .sum()
}

/// In the order of the areas.
pub fn counts(home: &Path, projects: &[String]) -> Result<Vec<(String, Counts)>> {
    let areas = read(home);
    let mut out = Vec::new();
    for a in &areas {
        let root = scope_root(home, &loose_id(&a.id))?;
        out.push((
            a.id.clone(),
            Counts {
                projects: projects
                    .iter()
                    .filter(|id| of_project(home, id, &areas) == a.id)
                    .count(),
                tasks: count_files(&root.join("tasks"), ".md"),
                notes: count_files(&root.join("notes"), ".md"),
                files: count_files(&root.join("files"), ""),
            },
        ));
    }
    Ok(out)
}

/// The page sends the whole list: new areas come without an id (one is made from the name). An area can be removed only
/// when it holds nothing; at least one stays. Ids never change.
pub fn save(home: &Path, input: &Value, projects: &[String]) -> Result<Vec<Area>> {
    let Some(input) = input.as_array().filter(|l| !l.is_empty()) else {
        return invalid("keep at least one area");
    };
    if input.len() > AREAS_MAX {
        return invalid(format!("up to {AREAS_MAX} areas"));
    }
    let before = read(home);
    let base = config::limits(home);
    let mut taken: HashSet<String> = input
        .iter()
        .filter_map(|x| x["id"].as_str().map(str::to_string))
        .collect();
    let mut next: Vec<Area> = Vec::new();
    for raw in input {
        let mut o = raw.as_object().cloned().unwrap_or_default();
        let name = trim(raw["name"].as_str().unwrap_or_default());
        let id = match raw["id"].as_str().filter(|id| !id.is_empty()) {
            Some(id) if before.iter().any(|b| b.id == id) => id.to_string(),
            Some(id) => return invalid(format!("no area \"{id}\"")),
            None if !raw["id"].is_null() && raw["id"] != "" => return invalid(format!("no area \"{}\"", raw["id"])),
            None if name.is_empty() => return invalid("a new area needs a name"),
            None => {
                let mut stem = slug_cut(name, 28);
                if stem.is_empty() || stem == "project" {
                    stem = "area".into();
                }
                let first = if is_reserved(&stem) {
                    format!("{stem}-2")
                } else {
                    stem.clone()
                };
                let id = std::iter::once(first)
                    .chain((2..).map(|n| format!("{stem}-{n}")))
                    .find(|id| !taken.contains(id) && !is_reserved(id))
                    .expect("endless");
                taken.insert(id.clone());
                id
            }
        };
        if len(name) > AREA_NAME_MAX {
            return invalid(format!("an area's name takes up to {AREA_NAME_MAX} characters"));
        }
        if name.is_empty() && id != DEFAULT_AREA {
            return invalid("every area needs a name");
        }
        for (page, file, _) in LIMITS {
            if let Some(v) = raw["focus"].get(page)
                && !Limits::default().set(page, v)
            {
                return invalid(format!("{file} is out of range"));
            }
        }
        // a new area starts from the defaults
        let was = before.iter().find(|b| b.id == id).map_or(base, |b| b.focus);
        o.insert("id".into(), json!(id));
        let Some(area) = clean_area(&Value::Object(o), was) else {
            return invalid("an area is not valid");
        };
        if next.iter().any(|a| a.id == area.id) {
            return invalid("an area is listed twice");
        }
        next.push(area);
    }
    for (id, c) in counts(home, projects)? {
        if !next.iter().any(|a| a.id == id) && c.projects + c.tasks + c.notes + c.files > 0 {
            return invalid("move this area's projects, tasks, notes and files to another area before removing it");
        }
    }
    write_list(home, &next)?;
    // projects of the old first area that never wrote `area:` must stay where they were
    if before[0].id != next[0].id {
        for id in projects {
            let written = read_yaml(&project_yaml(home, id));
            let written = written.get("area").and_then(Value::as_str);
            if !written.is_some_and(|a| before.iter().any(|b| b.id == a)) {
                set_of_project(home, id, &json!(before[0].id))?;
            }
        }
    }
    Ok(next)
}
