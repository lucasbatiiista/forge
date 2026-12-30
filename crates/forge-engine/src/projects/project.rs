//! Managing projects (D181, D184): create a light project, edit its pulse, change its status or id. The id is the folder's
//! name; renaming moves the folder and updates what points at it. Nothing is deleted: archive instead.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde_json::{Value, json};

use super::{
    activity,
    pulse::{self, Patch, Pulse, Status},
    trash,
};
use crate::{
    clock,
    config::{self, machine_file, write_section},
    disk,
    error::*,
    re, sync,
    text::{len, one_line, quoted, slug_cut, trim},
};

pub fn is_project_id(id: &str) -> bool {
    re!("^[a-z0-9][a-z0-9-]{0,63}$").is_match(id)
}

fn check_id(input: &Value) -> Result<String> {
    match input.as_str().map(|s| trim(s).to_lowercase()) {
        Some(id) if is_project_id(&id) => Ok(id),
        _ => invalid("id must use lowercase letters, numbers and hyphens"),
    }
}

pub fn pulse_file(home: &Path, id: &str) -> Result<PathBuf> {
    if !is_project_id(id) {
        return not_found(format!("no project \"{id}\""));
    }
    Ok(home.join("projects").join(id).join("pulse.md"))
}

/// The pulse of a project that exists.
pub fn existing(home: &Path, id: &str) -> Result<PathBuf> {
    let file = pulse_file(home, id)?;
    if file.exists() {
        Ok(file)
    } else {
        not_found(format!("no project \"{id}\""))
    }
}

/// The project's image, a 256 px square. It syncs with the project, like the pulse (D185).
pub fn image_file(home: &Path, id: &str) -> Result<PathBuf> {
    Ok(existing(home, id)?.with_file_name("image.webp"))
}

#[derive(Debug, Clone)]
pub struct Raw {
    pub id: String,
    pub pulse: Pulse,
    pub mtime: f64,
}

pub fn list(home: &Path) -> Result<Vec<Raw>> {
    let dir = home.join("projects");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    fs::read_dir(&dir).map_err(|e| Error::new(Code::Home, format!("cannot read {}: {e}", dir.display())))?;
    let mut out = Vec::new();
    for id in disk::names(&dir) {
        let file = dir.join(&id).join("pulse.md");
        if file.exists() {
            let mtime = disk::mtime(&file);
            out.push(Raw {
                pulse: pulse::parse(&disk::read(&file)?),
                id,
                mtime,
            });
        }
    }
    Ok(out)
}

pub fn ids(home: &Path) -> Result<Vec<String>> {
    Ok(list(home)?.into_iter().map(|p| p.id).collect())
}

fn clean_patch(input: &Value) -> Result<Patch> {
    let Some(o) = input.as_object() else {
        return invalid("the change must be an object");
    };
    // None: not there; Some(None): to be removed
    let text = |k: &str, max: usize| -> Result<Option<Option<String>>> {
        match o.get(k) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(Value::String(s)) if len(s) > max => invalid(format!("{k} is too long")),
            Some(Value::String(s)) => Ok(Some(Some(trim(s).to_string()).filter(|s| !s.is_empty()))),
            Some(_) => invalid(format!("{k} must be text")),
        }
    };
    let name = match text("name", 80)? {
        Some(None) => return invalid("the project needs a name"),
        name => name.flatten().map(|n| one_line(&n)),
    };
    let status = match o.get("status") {
        None => None,
        Some(v) => match v.as_str().and_then(Status::of) {
            None => return invalid("unknown status"),
            status => status,
        },
    };
    Ok(Patch {
        name,
        status,
        headline: text("headline", 160)?.map(|h| one_line(&h.unwrap_or_default())),
        deadline: text("deadline", 10)?,
        waiting_on: text("waitingOn", 200)?,
        summary: text("summary", 20_000)?.map(Option::unwrap_or_default),
    })
}

/// Written only when it reads as a good pulse. Returns the file's new date.
fn write(home: &Path, file: &Path, previous: Option<&str>, patch: &Patch, auto: bool) -> Result<f64> {
    let text = pulse::render(
        previous,
        patch,
        &clock::iso_local(&clock::now()),
        &config::machine_name(home),
        auto,
    );
    if let Some(reason) = pulse::parse(&text).invalid {
        return invalid(reason);
    }
    disk::put(file, &text)?;
    Ok(disk::mtime(file))
}

pub fn update(home: &Path, id: &str, input: &Value, expected_mtime: Option<f64>) -> Result<f64> {
    let file = existing(home, id)?;
    // someone else (a hand edit, an agent, the other machine's sync) changed it since the page loaded it
    if expected_mtime.is_some_and(|m| (disk::mtime(&file) - m).abs() > 1.0) {
        return Err(Error::new(Code::Stale, "the project changed since you opened it"));
    }
    let previous = disk::read(&file)?;
    let patch = clean_patch(input)?;
    let mtime = write(home, &file, Some(&previous), &patch, false)?;
    log_change(home, id, &previous, &patch);
    Ok(mtime)
}

/// What the AI wrote. By itself (`auto`), it does not count as work on the project: neither its date nor the activity
/// log changes, or looking at a project would keep it from cooling.
pub fn save_summary(home: &Path, id: &str, headline: &str, summary: &str, auto: bool) -> Result<()> {
    let patch = json!({ "headline": headline, "summary": summary });
    if !auto {
        return update(home, id, &patch, None).map(|_| ());
    }
    let file = existing(home, id)?;
    write(home, &file, Some(&disk::read(&file)?), &clean_patch(&patch)?, true).map(|_| ())
}

/// One event per thing that changed; the summary is never typed by hand, so a new one means it was generated.
fn log_change(home: &Path, id: &str, previous: &str, patch: &Patch) {
    let was = Some(pulse::parse(previous)).filter(|p| p.invalid.is_none());
    let log = |ev: Value| activity::log(home, id, ev);
    // a pulse that could not be read has nothing to change from
    let from = |ev: Value, from: Option<Value>| {
        let mut ev = ev;
        if let (Some(o), Some(from)) = (ev.as_object_mut(), from) {
            let to = o.shift_remove("to");
            o.insert("from".into(), from);
            o.extend(to.map(|to| ("to".to_string(), to)));
        }
        ev
    };
    if let Some(name) = &patch.name {
        let old = was.as_ref().and_then(|w| w.name.clone());
        if old.as_ref() != Some(name) {
            log(from(
                json!({ "kind": "project.name", "to": name }),
                old.map(Value::from),
            ));
        }
    }
    if let Some(status) = patch.status {
        let old = was.as_ref().and_then(|w| w.status);
        if old != Some(status) {
            log(from(
                json!({ "kind": "project.status", "to": status }),
                old.map(|s| json!(s)),
            ));
        }
    }
    if let Some(deadline) = &patch.deadline {
        let old = was.as_ref().and_then(|w| w.deadline.clone());
        if old != *deadline {
            log(json!({ "kind": "project.deadline", "from": old, "to": deadline }));
        }
    }
    if let Some(Some(waiting)) = &patch.waiting_on
        && was.as_ref().and_then(|w| w.waiting_on.as_ref()) != Some(waiting)
    {
        log(json!({ "kind": "project.waiting", "to": waiting }));
    }
    let old = |f: fn(&Pulse) -> &String| was.as_ref().map(f);
    let changed = |new: &Option<String>, old: Option<&String>| new.is_some() && new.as_ref() != old;
    if changed(&patch.headline, old(|w| &w.headline)) || changed(&patch.summary, old(|w| &w.summary)) {
        log(json!({ "kind": "project.summary", "to": patch.headline.as_ref().or(old(|w| &w.headline)) }));
    }
}

pub fn create(home: &Path, input: &Value) -> Result<String> {
    let mut patch = clean_patch(input)?;
    let Some(name) = patch.name.clone() else {
        return invalid("the project needs a name");
    };
    patch.status.get_or_insert(Status::Active);
    let dir = home.join("projects");
    let id = if input["id"].as_str().is_some_and(|id| !trim(id).is_empty()) {
        let id = check_id(&input["id"])?;
        if dir.join(&id).exists() {
            return Err(Error::new(
                Code::Exists,
                format!("a project with id \"{id}\" already exists"),
            ));
        }
        id
    } else {
        let stem = Some(slug_cut(&name, 48))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "project".into());
        super::names::free_slug(&dir, &stem, "")
    };
    // checked before the folder exists, so a refused project leaves nothing behind
    let text = pulse::render(None, &patch, &clock::iso_local(&clock::now()), "-", false);
    if let Some(reason) = pulse::parse(&text).invalid {
        return invalid(reason);
    }
    fs::create_dir_all(dir.join(&id))?;
    write(home, &dir.join(&id).join("pulse.md"), None, &patch, false)?;
    activity::log(home, &id, json!({ "kind": "project.created", "to": name }));
    Ok(id)
}

/// Moves the project's folder and updates every reference in `config.toml`, `local/machine.toml`, the trash and the
/// sync's `.gitignore`. Everything is checked before anything changes.
pub fn rename(home: &Path, old: &str, new: &Value) -> Result<String> {
    existing(home, old)?;
    let new = check_id(new)?;
    if new == old {
        return Ok(new);
    }
    let dir = home.join("projects");
    if dir.join(&new).exists() {
        return Err(Error::new(
            Code::Exists,
            format!("a project with id \"{new}\" already exists"),
        ));
    }
    fs::rename(dir.join(old), dir.join(&new))?;

    let order = config::project_order(home);
    if order.iter().any(|id| id == old) {
        let mut next: Vec<String> = Vec::new();
        for id in order {
            let id = if id == old { new.clone() } else { id };
            if !next.contains(&id) {
                next.push(id);
            }
        }
        config::write_project_order(home, &next)?;
    }

    let file = machine_file(home);
    let machine = config::read(&file);
    if let Some(folder) = machine["projects"][old]["folder"].as_str().filter(|f| !f.is_empty()) {
        write_section(
            &file,
            &format!("projects.{new}"),
            &format!("folder = {}", quoted(folder)),
        )?;
        write_section(&file, &format!("projects.{old}"), "")?;
    }
    // the agent last opened on its intents
    if let Some(agents) = machine["intents"]["agents"].as_object().filter(|a| a.contains_key(old)) {
        let lines: Vec<String> = agents
            .iter()
            .map(|(k, v)| format!("{} = {}", quoted(if k == old { &new } else { k }), crate::text::json(v)))
            .collect();
        write_section(&file, "intents.agents", &lines.join("\n"))?;
    }

    // what was deleted on this machine and can still be restored
    for kind in trash::KINDS {
        let (from, to) = (trash::trash_of(home, kind, old), trash::trash_of(home, kind, &new));
        if from.exists() && !to.exists() {
            fs::rename(&from, &to)?;
        } else if from.exists() {
            for entry in disk::names(&from).iter().filter(|e| !to.join(e).exists()) {
                fs::rename(from.join(entry), to.join(entry))?;
            }
            let _ = fs::remove_dir(&from); // only when nothing is left in it
        }
    }
    sync::write_ignore(home)?;
    activity::log(home, &new, json!({ "kind": "project.renamed", "from": old, "to": new }));
    Ok(new)
}
