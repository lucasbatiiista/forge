//! A project's settings, split by where each fact belongs:
//! - `projects/<id>/project.yaml`: description and repos (by remote; one that has none, or had none when it was created, by a
//!   key of its own: `local/<project>/<name>`), syncs with the project;
//! - `projects/<id>/config.yaml`: how much of it syncs; where the requirements of its intents go, when not in the home; how
//!   long its summary holds and which documents another agent reviews, when not as the general settings say;
//! - `local/machine.toml`: this machine's folder for the project and where each repo is cloned (never syncs).
//!
//! Other keys in these files are kept as they are.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{
    activity,
    areas::{read_yaml, write_yaml},
    documents::{self, Documents},
    project::existing,
    validity,
};
use crate::{
    config, disk,
    error::*,
    flow::review_settings::Own,
    formats::yaml,
    re, system,
    text::{cut, len, quoted, slug_cut, trim},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncLevel {
    Full,
    Index,
    None,
}
impl SyncLevel {
    pub fn of(v: &Value) -> Option<Self> {
        Some(match v.as_str()? {
            "full" => Self::Full,
            "index" => Self::Index,
            "none" => Self::None,
            _ => return None,
        })
    }
}

/// `remote`: empty in one that lives only on the user's machines. `key`: written down when the remote does not give it, and
/// from then on it stays, also if the repo gains a remote: what is kept by repo is found by it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Repo {
    pub name: String,
    pub remote: String,
    pub key: String,
    /// Where it is cloned on this machine.
    pub path: Option<String>,
    pub found: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Folder {
    pub path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub description: String,
    pub repos: Vec<Repo>,
    pub folder: Option<Folder>,
    pub sync: SyncLevel,
    /// Where new intents keep their requirements; none: in the home.
    pub documents: Option<Documents>,
    /// Minutes; none: the general setting.
    pub summary_ttl: Option<u32>,
    pub review: Own,
}

const DESCRIPTION_MAX: usize = 500;
const REPOS_MAX: usize = 30;

/// A remote's identity, whatever the transport: `git@github.com:a/b.git`, `https://github.com/a/b` and
/// `ssh://git@host:22/a/b` all become `host/owner/repo`.
pub fn repo_key(remote: &str) -> Option<String> {
    let r = trim(remote);
    if let Some(m) = re!(r"^[\w.-]+@([\w.-]+):(.+?)(?:\.git)?/?$").captures(r) {
        return Some(format!("{}/{}", &m[1], &m[2]).to_lowercase());
    }
    let u = url::Url::parse(r).ok()?;
    let path = u.path().trim_start_matches('/');
    let path = re!(r"\.git/?$").replace(path, "");
    let path = path.strip_suffix('/').unwrap_or(&path);
    let host = u.host_str().filter(|h| !h.is_empty())?;
    path.contains('/').then(|| format!("{host}/{path}").to_lowercase())
}

fn is_local(key: &str) -> bool {
    re!("^local/[a-z0-9][a-z0-9-]{0,63}/[a-z0-9][a-z0-9-]{0,63}$").is_match(key)
}
pub fn local_key(project: &str, name: &str) -> String {
    let slug = slug_cut(name, 48);
    format!("local/{project}/{}", if slug.is_empty() { "project" } else { &slug })
}
fn key_in(r: &Value) -> Option<String> {
    match r["key"].as_str().filter(|k| is_local(k)) {
        Some(key) => Some(key.into()),
        None => repo_key(r["remote"].as_str()?),
    }
}
fn last_part(key: &str) -> String {
    key.rsplit('/').next().unwrap_or(key).into()
}

/// The user's folder on this machine, as the entry that asks sees it.
pub fn user_dir() -> PathBuf {
    let said = system::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    let said = said.filter(|d| !d.is_empty()).map(PathBuf::from);
    said.or_else(std::env::home_dir).unwrap_or_default()
}
pub fn expand(p: &str) -> PathBuf {
    match p.strip_prefix("~/") {
        Some(rest) => user_dir().join(rest),
        None if p == "~" => user_dir(),
        None => of_windows(p).unwrap_or_else(|| p.into()),
    }
}
/// Inside WSL, whoever asks may be in Windows: its paths are found from here.
fn of_windows(p: &str) -> Option<PathBuf> {
    let is = p.starts_with(r"\\") || p.as_bytes().get(1..3).is_some_and(|b| b == b":\\" || b == b":/");
    if !is || !crate::places::is_wsl() {
        return None;
    }
    let distro = system::var("WSL_DISTRO_NAME").unwrap_or_default();
    forge_protocol::client::in_wsl(p, &distro).map(PathBuf::from)
}
/// With "~", so a file reads the same on any account.
pub fn tilde(p: &Path) -> String {
    let user = user_dir();
    if p == user {
        "~".into()
    } else if p.is_absolute() && system::holds(&user, p) {
        format!("~/{}", system::within(&user, p))
    } else {
        p.to_string_lossy().into_owned()
    }
}

/// Broken by hand, it is not written over.
fn read_yaml_strict(file: &Path) -> Result<Map<String, Value>> {
    if !file.exists() {
        return Ok(Map::new());
    }
    match yaml::parse(&disk::read(file)?) {
        Ok(Value::Object(o)) => Ok(o),
        Ok(_) => Ok(Map::new()),
        Err(_) => {
            let name = file.file_name().unwrap_or_default().to_string_lossy();
            invalid(format!("{name} is not valid YAML; fix it by hand first"))
        }
    }
}

pub fn read(home: &Path, id: &str) -> Result<Settings> {
    let dir = existing(home, id)?.with_file_name("");
    let project = Value::Object(read_yaml_strict(&dir.join("project.yaml"))?);
    let config = Value::Object(read_yaml_strict(&dir.join("config.yaml"))?);
    let machine = config::read(&config::machine_file(home));
    let one = |r: &Value| {
        let key = key_in(r)?;
        let path = machine["repos"][&key].as_str().map(str::to_string);
        Some(Repo {
            name: r["name"]
                .as_str()
                .filter(|n| !n.is_empty())
                .map_or_else(|| last_part(&key), Into::into),
            remote: r["remote"].as_str().unwrap_or_default().into(),
            found: path.as_ref().is_some_and(|p| !p.is_empty() && expand(p).is_dir()),
            path,
            key,
        })
    };
    let folder = machine["projects"][id]["folder"].as_str().filter(|f| !f.is_empty());
    let documents = &config["intents"]["documents"];
    Ok(Settings {
        description: project["description"].as_str().unwrap_or_default().into(),
        repos: project["repos"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(one)
            .collect(),
        folder: folder.map(|f| Folder {
            path: f.into(),
            exists: expand(f).is_dir(),
        }),
        sync: SyncLevel::of(&config["sync"]).unwrap_or(SyncLevel::Full),
        documents: documents["repo"]
            .as_str()
            .filter(|r| !r.is_empty())
            .map(|repo| Documents {
                repo: repo.into(),
                // changed by hand into something that cannot be used
                path: template_in(&documents["path"]).unwrap_or_else(|_| documents::PATH.into()),
            }),
        summary_ttl: validity::of(&config["summary"]["ttl_minutes"]),
        review: Own::of(&config["intents"]["review"]),
    })
}

fn template_in(v: &Value) -> Result<String> {
    match v {
        Value::Null => documents::check_template(None),
        v => documents::check_template(v.as_str().or(Some("/"))),
    }
}

/// A project's description is required (it is its line in the list) and short.
pub fn check_description(v: &Value) -> Result<String> {
    let text = match v {
        Value::Null => return invalid("the description is required"),
        Value::String(s) if len(s) <= DESCRIPTION_MAX => trim(s),
        _ => return invalid(format!("the description takes up to {DESCRIPTION_MAX} characters")),
    };
    if text.is_empty() {
        invalid("the description is required")
    } else {
        Ok(text.into())
    }
}

fn section(data: &Map<String, Value>, key: &str) -> Map<String, Value> {
    data.get(key).and_then(Value::as_object).cloned().unwrap_or_default()
}
fn put(data: &mut Map<String, Value>, key: &str, v: Option<Value>) {
    match v {
        Some(v) => drop(data.insert(key.into(), v)),
        None => drop(data.shift_remove(key)),
    }
}
/// None when there is nothing in it.
fn some(m: Map<String, Value>) -> Option<Value> {
    (!m.is_empty()).then_some(Value::Object(m))
}

/// Everything is checked first, then written: a refused input writes nothing. `agents`: those that can review.
pub fn write(home: &Path, id: &str, input: &Value, agents: &[&str]) -> Result<Settings> {
    let dir = existing(home, id)?.with_file_name("");
    let current = read(home, id)?;
    let has = |k: &str| input.get(k).is_some();
    let mut project = read_yaml(&dir.join("project.yaml"));
    let mut config = read_yaml(&dir.join("config.yaml"));

    if has("description") {
        project.insert("description".into(), json!(check_description(&input["description"])?));
    }

    let mut documents = current.documents.clone();
    if has("documents") {
        let d = &input["documents"];
        documents = match (d, d["repo"].as_str().filter(|r| !r.is_empty())) {
            (Value::Null, _) => None,
            (_, Some(repo)) => Some(Documents {
                repo: repo.into(),
                path: template_in(&d["path"])?,
            }),
            _ => return invalid("say which of the project's repos, or null to keep the requirements in Forge"),
        };
    }

    let mut paths: Vec<(String, Option<String>)> = Vec::new();
    if has("repos") {
        let Some(list) = input["repos"].as_array().filter(|l| l.len() <= REPOS_MAX) else {
            return invalid(format!("up to {REPOS_MAX} repos"));
        };
        let mut repos = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        for r in list {
            let remote = r["remote"].as_str().map(trim).unwrap_or_default();
            let own = key_in(r);
            let local = own.as_deref().is_some_and(is_local);
            let good = len(remote) <= 300 && repo_key(remote).is_some();
            let Some(key) = own.filter(|_| good || local && remote.is_empty()) else {
                return invalid(format!(
                    "\"{remote}\" is not a git remote (e.g. git@github.com:you/repo.git or https://github.com/you/repo)"
                ));
            };
            if seen.contains(&key) {
                return invalid(format!("{key} is listed twice"));
            }
            seen.push(key.clone());
            let mut repo = Map::new();
            let name = Some(trim(r["name"].as_str().unwrap_or_default())).filter(|n| !n.is_empty());
            repo.insert(
                "name".into(),
                json!(name.map_or_else(|| last_part(&key), |n| cut(n, 60).into())),
            );
            if !remote.is_empty() {
                repo.insert("remote".into(), json!(remote));
            }
            if local {
                repo.insert("key".into(), json!(key));
            }
            repos.push(Value::Object(repo));
            // not sent: this machine keeps what it has
            if let Some(path) = r.get("path") {
                paths.push((key, check_path(path, "repo")?));
            }
        }
        put(
            &mut project,
            "repos",
            (!repos.is_empty()).then_some(Value::Array(repos)),
        );
    }

    // checked against the repos as they will be, and only when one of the two changes
    if let Some(d) = documents.as_mut().filter(|_| has("documents") || has("repos")) {
        let now = json!(current.repos);
        let list = if has("repos") { &input["repos"] } else { &now };
        let is_it = |r: &&Value| key_in(r) == Some(d.repo.to_lowercase()) || r["name"].as_str() == Some(&d.repo);
        let Some(key) = list.as_array().into_iter().flatten().find(is_it).and_then(key_in) else {
            return invalid(if has("documents") {
                format!("\"{}\" is not one of the project's repos", d.repo)
            } else {
                format!(
                    "the requirements of this project go to {}; choose another place for them before removing it",
                    d.repo
                )
            });
        };
        d.repo = key;
    }
    let mut intents = section(&config, "intents");
    if has("documents") {
        put(&mut intents, "documents", documents.map(|d| json!(d)));
    }
    if has("review") {
        let none = json!({ "spec": null, "requirements": null, "agent": null });
        let wanted = if input["review"].is_null() {
            &none
        } else {
            &input["review"]
        };
        put(
            &mut intents,
            "review",
            some(current.review.clone().with(wanted, agents)?.set_only()),
        );
    }
    if has("documents") || has("review") {
        put(&mut config, "intents", some(intents));
    }
    if has("summaryTtl") {
        let mut summary = section(&config, "summary");
        let ttl = &input["summaryTtl"];
        let ttl = if ttl.is_null() {
            None
        } else {
            Some(json!(validity::check(ttl)?))
        };
        put(&mut summary, "ttl_minutes", ttl);
        put(&mut config, "summary", some(summary));
    }
    let folder = if has("folder") {
        Some(check_path(&input["folder"], "folder")?)
    } else {
        None
    };
    if has("sync") {
        let Some(level) = SyncLevel::of(&input["sync"]) else {
            return invalid("sync is full, index or none");
        };
        put(&mut config, "sync", (level != SyncLevel::Full).then(|| json!(level)));
    }

    if has("description") || has("repos") {
        write_yaml(&dir.join("project.yaml"), &project)?;
    }
    if ["documents", "review", "summaryTtl", "sync"].into_iter().any(has) {
        let file = dir.join("config.yaml");
        if !config.is_empty() || file.exists() {
            write_yaml(&file, &config)?;
        }
    }
    let machine = config::machine_file(home);
    fs::create_dir_all(home.join("local"))?;
    if let Some(folder) = folder {
        let body = folder.map(|f| format!("folder = {}", quoted(&f)));
        config::write_section(&machine, &format!("projects.{id}"), &body.unwrap_or_default())?;
    }
    if has("repos") {
        let mut map = config::read(&machine)["repos"].as_object().cloned().unwrap_or_default();
        for (key, path) in paths {
            put(&mut map, &key, path.map(Value::from));
        }
        let line = |(k, v): (&String, &Value)| Some(format!("{} = {}", quoted(k), quoted(v.as_str()?)));
        let body: Vec<String> = map.iter().filter_map(line).collect();
        config::write_section(&machine, "repos", &body.join("\n"))?;
    }

    let now = read(home, id)?;
    if now != current {
        let (now, was) = (json!(now), json!(current));
        let fields: Vec<&String> = now
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(k, v)| was[*k] != **v)
            .map(|(k, _)| k)
            .collect();
        activity::log(home, id, json!({ "kind": "project.settings", "fields": fields }));
    }
    Ok(now)
}

/// A local path: empty clears it; otherwise absolute (or `~/…`), and a folder that exists. Kept with "~".
pub fn check_path(p: &Value, what: &str) -> Result<Option<String>> {
    let p = match p {
        Value::Null => return Ok(None),
        Value::String(p) if p.is_empty() => return Ok(None),
        Value::String(p) if len(p) <= 1000 => expand(trim(p)),
        _ => return invalid(format!("invalid {what} path")),
    };
    if !p.is_absolute() {
        return invalid("use a full path, like ~/projects/forge");
    }
    let shown = tilde(&system::normal(&p));
    if p.is_dir() {
        Ok(Some(shown))
    } else {
        invalid(format!("{shown} is not a folder on this machine"))
    }
}

/// Git repos inside a folder (the folder itself, its children, and the container layout `<repo>/main`), with their origin
/// remote, or none (then by a key of `project`). Two levels deep at most, hidden folders and `node_modules` skipped.
pub fn detect_repos(folder: &Value, project: &str) -> Result<Vec<Value>> {
    fn visit(dir: &Path, depth: usize, project: &str, found: &mut Vec<Value>) {
        if dir.join(".git").exists() {
            let name = |d: &Path| d.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let own = name(dir);
            let name = if own == "main" {
                dir.parent().map_or(own, name)
            } else {
                own
            };
            let remote = origin_of(dir).filter(|r| repo_key(r).is_some()).unwrap_or_default();
            let key = repo_key(&remote).unwrap_or_else(|| local_key(project, &name));
            if !found.iter().any(|r| r["key"] == *key) {
                found.push(json!({ "name": name, "remote": remote, "key": key, "path": tilde(dir) }));
            }
            return;
        }
        if depth >= 2 {
            return;
        }
        for name in disk::names(dir)
            .iter()
            .filter(|n| !n.starts_with('.') && *n != "node_modules")
        {
            let path = dir.join(name);
            if path.is_dir() {
                visit(&path, depth + 1, project, found);
            }
        }
    }
    let mut found = Vec::new();
    if let Some(root) = check_path(folder, "folder")? {
        visit(&expand(&root), 0, project, &mut found);
    }
    found.truncate(REPOS_MAX);
    Ok(found)
}

pub fn origin_of(dir: &Path) -> Option<String> {
    let dir = dir.to_string_lossy();
    let r = system::run(
        "git",
        &["-C", &dir, "remote", "get-url", "origin"],
        &system::Options::default(),
    );
    Some(r.out.trim().to_string()).filter(|o| r.ok && !o.is_empty())
}
