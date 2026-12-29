//! Where an intent is built: the project's repos its work units name, and those the approved plan asks for and that do not
//! exist yet. These are made at the start of the construction, each with a first commit, and linked to the project.

use std::path::{Path, PathBuf};

use serde_json::json;

use super::{
    build_git::{self as git, Folder, Standing},
    checks, hosts,
    plan_list::full_path,
    types::*,
    units,
};
use crate::{
    actions::writing,
    disk,
    error::*,
    projects::settings::{self, expand, local_key, origin_of, repo_key, tilde, user_dir},
    re,
    system::{holds, normal},
    text::slug_cut,
};

/// A repo that is there, with a folder on this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub key: String,
    pub name: String,
    pub dir: PathBuf,
    pub remote: String,
}

/// Why there is no place to build in, by a name the app knows.
#[derive(Debug)]
pub struct NoPlace {
    pub code: &'static str,
    pub error: Error,
}
impl NoPlace {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        let error = Error::new(Code::Invalid, message);
        Self { code, error }
    }
}
impl From<Error> for NoPlace {
    fn from(error: Error) -> Self {
        Self { code: "other", error }
    }
}
impl From<NoPlace> for Error {
    fn from(no: NoPlace) -> Self {
        no.error
    }
}
impl From<NoPlace> for Problem {
    fn from(no: NoPlace) -> Self {
        Self {
            code: no.code.into(),
            message: no.error.message,
        }
    }
}

/// The repos to create: as the user chose when starting, or as the plan they approved says.
pub fn asked_repos(i: &IntentView) -> &[PlanRepo] {
    let chosen = i.construction.as_ref().and_then(|c| c.own.repos.as_deref());
    chosen.unwrap_or_else(|| i.plan.as_ref().map_or(&[], |p| &p.repos))
}
/// The plan does not say, and there is only one place it can be: the project's own folder.
fn implied_repo(i: &IntentView, known: usize) -> Option<PlanRepo> {
    (known == 0 && asked_repos(i).is_empty()).then(|| PlanRepo {
        name: i.project.clone(),
        folder: ".".into(),
        host: None,
    })
}
/// The names of the repos a unit touches; the only one there is, when it does not say.
pub fn repos_of_unit(repos: &[String], all: &[&str]) -> Vec<String> {
    match all {
        _ if !repos.is_empty() => repos.to_vec(),
        [one] => vec![one.to_string()],
        _ => Vec::new(),
    }
}

/// What nobody wrote yet: a README and the like say nothing of how it is tested.
fn is_empty(files: &[String]) -> bool {
    let of_none = re!(r"(?i)^(readme|license|licence|changelog|\.git|\.editorconfig|docs?/)");
    files.iter().all(|f| of_none.is_match(f))
}

/// `given`: the repos as the user is choosing them now.
pub fn places_of(
    home: &Path,
    i: &IntentView,
    given: Option<&[PlanRepo]>,
) -> std::result::Result<Vec<BuildRepo>, NoPlace> {
    let settings::Settings { repos, folder, .. } = settings::read(home, &i.project)?;
    let asked: Vec<PlanRepo> = match given {
        Some(given) => given.to_vec(),
        None => asked_repos(i)
            .iter()
            .cloned()
            .chain(implied_repo(i, repos.len()))
            .collect(),
    };
    let mut there: Vec<&str> = repos.iter().map(|r| r.name.as_str()).collect();
    for a in &asked {
        if !repos.iter().any(|r| r.name == a.name) {
            there.push(&a.name);
        }
    }
    let mut names: Vec<String> = Vec::new();
    for name in i.units().iter().flat_map(|u| repos_of_unit(&u.repos, &there)) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    if names.is_empty() {
        return Err(NoPlace::new(
            "which-repo",
            "the project has more than one repo and the work units do not say which they touch; say it in the plan",
        ));
    }
    let root = folder.filter(|f| f.exists).map(|f| expand(&f.path));
    let all = names.into_iter().map(|name| {
        let wanted = asked.iter().find(|a| a.name == name);
        match (repos.iter().find(|r| r.name == name), wanted) {
            (Some(own), _) => Ok(own_repo(home, &i.project, own, wanted)?),
            (None, Some(r)) => Ok(new_repo(home, &i.project, r, root.as_deref())?),
            (None, None) => Err(NoPlace::new(
                "no-such-repo",
                format!("the plan names the repo \"{name}\", which is not in the project any more"),
            )),
        }
    });
    let all = all.collect::<std::result::Result<Vec<_>, _>>()?;
    // one in the folder of another, which is not a repo yet
    let at: Vec<PathBuf> = all.iter().map(|r| normal(&expand(&r.path))).collect();
    let is_in = |n: usize, m: usize| {
        m != n && !all[m].path.is_empty() && holds(&at[m], &at[n]) && (!holds(&at[n], &at[m]) || m < n)
    };
    let inside: Vec<bool> = (0..all.len())
        .map(|n| all[n].folder.is_some() && !all[n].path.is_empty() && (0..all.len()).any(|m| is_in(n, m)))
        .collect();
    let mut all = all;
    for (r, _) in all.iter_mut().zip(inside).filter(|(_, inside)| *inside) {
        r.state = RepoState::Inside;
        r.files.clear();
        r.out.clear();
    }
    Ok(all)
}
/// One of the project's.
fn own_repo(home: &Path, project: &str, own: &settings::Repo, wanted: Option<&PlanRepo>) -> Result<BuildRepo> {
    let base = BuildRepo {
        key: Some(own.key.clone()),
        name: own.name.clone(),
        path: own.path.clone().unwrap_or_default(),
        state: RepoState::Missing,
        ..BuildRepo::default()
    };
    let path = own.path.as_deref().filter(|p| own.found && !p.is_empty());
    let Some(dir) = path.map(|p| git::top_of(&expand(p))).transpose()?.flatten() else {
        return Ok(base);
    };
    let r = BuildRepo {
        path: tilde(&dir),
        // asked for there, and it did not get there yet
        host: wanted.and_then(|a| a.host).filter(|_| own.remote.is_empty()),
        state: RepoState::Ready,
        ..base
    };
    with_checks(home, project, &own.key, &dir, r)
}
/// One the project does not have yet.
fn new_repo(home: &Path, project: &str, r: &PlanRepo, root: Option<&Path>) -> Result<BuildRepo> {
    let base = BuildRepo {
        name: r.name.clone(),
        folder: Some(r.folder.clone()),
        host: r.host,
        state: RepoState::Nowhere,
        ..BuildRepo::default()
    };
    let full = full_path(&r.folder, root.map(Path::to_string_lossy).as_deref());
    if full.is_empty() {
        return Ok(base);
    }
    let path = normal(&expand(&full));
    // the user's whole home, what is above it and Forge's own folder are never a repo
    let at = if holds(&path, &user_dir()) || holds(home, &path) {
        Folder::from(Standing::Cannot)
    } else {
        git::folder_state(&path, root.filter(|root| holds(root, &path)))
    };
    let mut as_is = BuildRepo {
        path: tilde(&path),
        ..base
    };
    as_is.state = match at.state {
        Standing::Repo => {
            as_is.state = RepoState::Link;
            let known = origin_of(&path).and_then(|o| repo_key(&o));
            let key = known.unwrap_or_else(|| local_key(project, &r.name));
            return with_checks(home, project, &key, &path, as_is);
        }
        Standing::New => RepoState::New,
        Standing::Files => RepoState::Files,
        Standing::Inside => RepoState::Inside,
        Standing::Cannot => RepoState::Cannot,
    };
    if as_is.state == RepoState::Files {
        as_is.commands = checks::suggest(&path);
    }
    Ok(BuildRepo {
        empty: is_empty(&at.files),
        files: at.files,
        out: at.out,
        ..as_is
    })
}
/// With what checks it, as the user confirmed or as it suggests, and whether it has any code.
fn with_checks(home: &Path, project: &str, key: &str, dir: &Path, r: BuildRepo) -> Result<BuildRepo> {
    let saved = units::saved_commands(home, project, key);
    let empty = match git::code_of(dir) {
        Ok(code) => is_empty(&git::tracked_files(dir, &code.tip)?),
        Err(_) => false,
    };
    Ok(BuildRepo {
        confirmed: saved.is_some(),
        commands: saved.unwrap_or_else(|| checks::suggest(dir)),
        empty,
        ..r
    })
}

/// A repo that is ready, or was just made.
pub fn place_in(home: &Path, project: &str, r: &BuildRepo) -> Result<Place> {
    let all = settings::read(home, project)?.repos;
    let is_it = |x: &settings::Repo| Some(&x.key) == r.key.as_ref() || x.name == r.name;
    let Some(own) = all.into_iter().find(is_it) else {
        return invalid(format!("the repo {} is not in the project any more", r.name));
    };
    Ok(Place {
        dir: expand(own.path.as_deref().unwrap_or_default()),
        key: own.key,
        name: own.name,
        remote: own.remote,
    })
}

/// What keeps it from starting, said before anything is created.
pub fn problem_of(repos: &[BuildRepo]) -> Option<NoPlace> {
    let find = |state| repos.iter().find(|r| r.state == state);
    if let Some(r) = find(RepoState::Missing) {
        let what = format!(
            "the repo {} has no folder on this machine; set it in the project's settings",
            r.name
        );
        return Some(NoPlace::new("repo-folder", what));
    }
    if let Some(r) = find(RepoState::Nowhere) {
        let what = format!("say in which folder the repo {} is created", r.name);
        return Some(NoPlace::new("no-folder", what));
    }
    if let Some(BuildRepo { path, name, .. }) = find(RepoState::Cannot) {
        let what = format!("{path} cannot be a repo; choose a folder of its own for {name}");
        return Some(NoPlace::new("cannot", what));
    }
    find(RepoState::Inside).map(|BuildRepo { path, name, .. }| {
        let what = format!("{path} has another git repo in it or around it; choose another folder for the repo {name}");
        NoPlace::new("inside", what)
    })
}

/// Makes what is missing and links it. Each step is skipped when it is already there, so that one that failed in the middle
/// goes on from it. `say`: for the log, with the repo's name and what was done: created, linked or published. It asks for
/// the turn around each change of the settings: who calls does not have it.
pub fn prepare_repos(
    home: &Path,
    project: &str,
    repos: &[BuildRepo],
    say: impl Fn(&str, &str) -> Result<()>,
) -> Result<Vec<Place>> {
    if repos.iter().any(|r| r.state != RepoState::Ready) {
        git::need_identity(&user_dir())?;
    }
    for r in repos.iter().filter(|r| r.state != RepoState::Ready) {
        let path = expand(&r.path);
        let is_new = r.state != RepoState::Link;
        if is_new {
            git::start_repo(&path)?;
            say(&r.name, "created")?;
        }
        // linked before it is published: what is here holds, whatever happens there
        link(home, project, &r.name, &path)?;
        if !is_new {
            say(&r.name, "linked")?;
        }
    }
    for r in repos {
        let Some(host) = r.host else { continue };
        let path = expand(&r.path);
        if origin_of(&path).is_none() {
            publish(&path, host, &r.name)?;
        } else if r.state == RepoState::Ready {
            continue;
        }
        link(home, project, &r.name, &path)?;
        say(&r.name, "published")?;
    }
    repos.iter().map(|r| place_in(home, project, r)).collect()
}
fn slug(name: &str) -> String {
    let slug = slug_cut(name, 48);
    if slug.is_empty() { "project".into() } else { slug }
}
fn publish(path: &Path, host: Host, name: &str) -> Result<()> {
    let plain = slug(name);
    let there = if plain == name.to_lowercase() { name } else { &plain };
    hosts::create_there(path, host, there)?;
    if let Some(why) = git::push_to(path, "main")? {
        return invalid(format!(
            "the repo is on {}, but the push did not work: {why}",
            host.name()
        ));
    }
    Ok(())
}
fn link(home: &Path, project: &str, name: &str, path: &Path) -> Result<()> {
    let remote = origin_of(path).filter(|r| repo_key(r).is_some()).unwrap_or_default();
    let _turn = writing();
    let repos = settings::read(home, project)?.repos;
    let had = repos.iter().find(|r| r.name == name);
    if had.is_some_and(|r| !r.remote.is_empty() || remote.is_empty()) {
        return Ok(());
    }
    let others = repos.iter().filter(|r| r.name != name);
    let mut all: Vec<_> = others
        .map(|r| json!({ "name": r.name, "remote": r.remote, "key": r.key }))
        .collect();
    let mut own = json!({ "name": name, "remote": remote, "path": path });
    match had {
        Some(r) => own["key"] = json!(r.key),
        None if remote.is_empty() => own["key"] = json!(local_key(project, name)),
        None => {}
    }
    all.push(own);
    settings::write(home, project, &json!({ "repos": all }), &[]).map(drop)
}

/// The folder of each repo where an agent works: the unit's own, or one inside it for each of several.
pub fn folder_in(root: &Path, name: &str, several: bool) -> PathBuf {
    if several { root.join(slug(name)) } else { root.into() }
}
/// The worktrees under a folder.
pub fn worktrees_in(root: &Path) -> Vec<PathBuf> {
    if root.join(".git").exists() {
        return vec![root.into()];
    }
    let all = disk::folders(root);
    all.iter().flat_map(|n| worktrees_in(&root.join(n))).collect()
}
