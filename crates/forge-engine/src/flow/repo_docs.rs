//! The documents (requirements and Spec) in one of the project's repos: each version is a commit on the intent's own
//! branch, written straight into git's database. The user's branch, files and index are never touched, nothing is fetched
//! or pushed, and the repo's hooks do not run. Which version is which stays in `intent.yaml`, with its commit.

use std::{
    cell::{OnceCell, RefCell},
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    rc::Rc,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use serde_json::Value;

use super::{types::*, units::held};
use crate::{
    error::*,
    ids,
    projects::{
        documents::Documents,
        settings::{self, expand, tilde},
    },
    re,
    system::{self, Env, Options, Ran},
    text::trim,
};

impl DocKind {
    pub fn file(self) -> &'static str {
        match self {
            Self::Prd => "prd.md",
            Self::Spec => "spec.md",
        }
    }
    /// Inside a sentence.
    pub fn name(self) -> &'static str {
        match self {
            Self::Prd => "the requirements",
            Self::Spec => "the Spec",
        }
    }
}

pub fn is_branch(s: &str) -> bool {
    re!("^[a-z]+/[0-9]{4,6}-[a-z0-9-]+/intent$").is_match(s)
}
pub fn is_commit(s: &str) -> bool {
    re!("^[0-9a-f]{40,64}$").is_match(s)
}
/// What a synced file says is checked before it gets to git.
pub fn is_location(v: &Value) -> bool {
    let bad = |p: &str| matches!(p, "" | "." | "..") || p.eq_ignore_ascii_case(".git");
    v["repo"].is_string()
        && v["branch"].as_str().is_some_and(is_branch)
        && v["path"].as_str().is_some_and(|p| !p.split('/').any(bad))
}

// ---------- git ----------

/// The environment of a git command, or of a program that runs git. Forge may itself run inside a git hook, whose GIT_DIR
/// would send these commands to another repo.
pub fn git_env(extra: &[(&str, &str)]) -> Env {
    let mut env = (*system::env()).clone();
    // where this Forge has its data is not for the hooks of a push, which may run the tests of Forge itself
    env.retain(|k, _| !k.starts_with("GIT_") && !k.starts_with("FORGE_"));
    let own = [
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GIT_OPTIONAL_LOCKS", "0"),
        // a partial clone would reach the network to read a file
        ("GIT_NO_LAZY_FETCH", "1"),
        ("LC_ALL", "C"),
    ];
    env.extend(own.iter().chain(extra).map(|(k, v)| (k.to_string(), v.to_string())));
    Arc::new(env)
}

fn git_with(dir: &Path, args: &[&str], input: Option<&str>, extra: &[(&str, &str)]) -> Ran {
    let dir = dir.to_string_lossy();
    let all = [&["-C", &*dir, "-c", "core.hooksPath=/dev/null"], args].concat();
    let options = Options {
        input: input.map(str::as_bytes),
        timeout: Some(Duration::from_secs(15)),
        ..Options::default()
    };
    system::with_env(git_env(extra), || system::run("git", &all, &options))
}
fn git(dir: &Path, args: &[&str]) -> Ran {
    git_with(dir, args, None, &[])
}
fn must(dir: &Path, args: &[&str], input: Option<&str>, extra: &[(&str, &str)]) -> Result<String> {
    let r = git_with(dir, args, input, extra);
    if r.ok {
        return Ok(trim(&r.out).into());
    }
    let why = if r.why.is_empty() { args[0] } else { &r.why };
    invalid(format!("git could not record the document: {why}"))
}

// ---------- the project's repos, read once for each time the intents are read ----------

const LOCAL: &str = "refs/heads/";
const REMOTE: &str = "refs/remotes/origin/";

#[derive(Debug)]
pub struct Repo {
    pub key: String,
    pub name: String,
    pub dir: PathBuf,
    /// The intents' branches, here and as last fetched, and where each is.
    refs: RefCell<HashMap<String, String>>,
}
impl Repo {
    fn at(&self, name: &str) -> Option<String> {
        self.refs.borrow().get(name).cloned()
    }
    fn has(&self, commit: &str) -> bool {
        self.refs.borrow().values().any(|c| c == commit)
            || git(&self.dir, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).ok
    }
    fn is_ancestor(&self, a: &str, b: &str) -> bool {
        a == b || git(&self.dir, &["merge-base", "--is-ancestor", a, b]).ok
    }
}

pub struct Repos {
    home: PathBuf,
    project: String,
    known: OnceCell<Vec<settings::Repo>>,
    seen: RefCell<HashMap<String, Option<Rc<Repo>>>>,
}
impl Repos {
    pub fn new(home: &Path, project: &str) -> Self {
        Self {
            home: home.into(),
            project: project.into(),
            known: OnceCell::new(),
            seen: RefCell::default(),
        }
    }
    fn find(&self, key: &str) -> Result<Option<&settings::Repo>> {
        let known = match self.known.get() {
            Some(known) => known,
            None => {
                let repos = settings::read(&self.home, &self.project)?.repos;
                self.known.get_or_init(|| repos)
            }
        };
        Ok(known.iter().find(|r| r.key == key))
    }
    pub fn name(&self, key: &str) -> Result<String> {
        let last = || key.rsplit('/').next().unwrap_or(key).to_string();
        Ok(self.find(key)?.map_or_else(last, |r| r.name.clone()))
    }
    /// None when it has no folder on this machine, or git cannot read it.
    pub fn get(&self, key: &str) -> Result<Option<Rc<Repo>>> {
        if let Some(had) = self.seen.borrow().get(key) {
            return Ok(had.clone());
        }
        let known = self.find(key)?.filter(|r| r.found);
        let repo = known
            .and_then(|r| Some((r, expand(r.path.as_deref()?))))
            .and_then(|(r, dir)| {
                let (local, remote) = (format!("{LOCAL}*/*/intent"), format!("{REMOTE}*/*/intent"));
                let refs = git(
                    &dir,
                    &["for-each-ref", "--format=%(refname) %(objectname)", &local, &remote],
                );
                let pair = |l: &str| l.split_once(' ').map(|(k, v)| (k.to_string(), v.to_string()));
                refs.ok.then(|| {
                    Rc::new(Repo {
                        key: key.into(),
                        name: r.name.clone(),
                        dir,
                        refs: RefCell::new(refs.out.lines().filter_map(pair).collect()),
                    })
                })
            });
        self.seen.borrow_mut().insert(key.into(), repo.clone());
        Ok(repo)
    }
    /// The repo to write in, or why it cannot be.
    pub fn need(&self, key: &str) -> Result<Rc<Repo>> {
        match self.get(key)? {
            Some(repo) => Ok(repo),
            None => invalid(format!(
                "the requirements of this project go to the repo {}, which is not on this machine; set its folder in the project's settings",
                self.name(key)?
            )),
        }
    }
}

/// None when that commit, or the file in it, is not here.
pub fn text_at(repo: &Repo, commit: &str, path: &str, kind: DocKind) -> Option<String> {
    // a commit never changes, so what was read from it stays read
    static TEXTS: LazyLock<Mutex<HashMap<(PathBuf, String), String>>> = LazyLock::new(Mutex::default);
    let key = (repo.dir.clone(), format!("{commit}:{path}/{}", kind.file()));
    if let Some(had) = held(&TEXTS).get(&key) {
        return Some(had.clone());
    }
    let r = git(&repo.dir, &["show", &key.1]);
    // not here today can be here after a fetch
    if !r.ok {
        return None;
    }
    let text = r.out.replace("\r\n", "\n");
    let mut texts = held(&TEXTS);
    if texts.len() > 300 {
        texts.clear();
    }
    texts.insert(key, text.clone());
    Some(text)
}

/// The one that has the others behind it: the two documents of an intent are commits of the same branch.
pub fn newest_of<'a>(repo: &Repo, commits: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    commits.into_iter().reduce(|a, b| {
        if repo.has(a) && repo.has(b) && repo.is_ancestor(a, b) {
            b
        } else {
            a
        }
    })
}

/// Where the intent's branch is: this machine's, or what was last fetched when that is all there is or is ahead.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Head {
    pub tip: Option<String>,
    pub local: Option<String>,
    pub diverged: bool,
}
pub fn head_of(repo: &Repo, branch: &str) -> Head {
    let (local, remote) = (
        repo.at(&format!("{LOCAL}{branch}")),
        repo.at(&format!("{REMOTE}{branch}")),
    );
    let mut diverged = false;
    let tip = match (&local, &remote) {
        (Some(l), Some(r)) if l != r && !repo.is_ancestor(r, l) => {
            diverged = !repo.is_ancestor(l, r);
            if diverged { &local } else { &remote }
        }
        (Some(_), _) => &local,
        (None, _) => &remote,
    };
    Head {
        tip: tip.clone(),
        local,
        diverged,
    }
}

#[derive(Debug, Clone, Default)]
pub struct RepoDoc {
    pub repo: Option<Rc<Repo>>,
    pub head: Head,
    pub missing: Option<MissingWhy>,
    /// The text, when it is not what the latest version recorded.
    pub outside: Option<String>,
}

/// What the branch says of the latest recorded version. `intent.yaml` can arrive (through the sync) before the commit
/// does: a text that is only old or not here yet is never taken for a change, which would drop an approval.
pub fn doc_in_repo(
    repos: &Repos,
    at: &DocLocation,
    kind: DocKind,
    last: &DocVersion,
    hash_of: impl Fn(&str) -> String,
) -> Result<RepoDoc> {
    let Some(repo) = repos.get(&at.repo)? else {
        return Ok(RepoDoc {
            missing: Some(MissingWhy::Repo),
            ..RepoDoc::default()
        });
    };
    let mut doc = RepoDoc {
        head: head_of(&repo, &at.branch),
        repo: Some(repo.clone()),
        ..RepoDoc::default()
    };
    let tip = doc.head.tip.clone();
    if tip.is_some() && tip == last.commit {
        return Ok(doc);
    }
    let text = tip.as_ref().and_then(|tip| text_at(&repo, tip, &at.path, kind));
    if text.as_ref().is_some_and(|t| hash_of(t) == last.hash) {
        return Ok(doc);
    }
    match (last.commit.as_ref().filter(|c| repo.has(c)), tip, text) {
        (None, ..) => doc.missing = Some(MissingWhy::Commit),
        (Some(commit), Some(tip), Some(text)) if !repo.is_ancestor(&tip, commit) => doc.outside = Some(text),
        _ => {}
    }
    Ok(doc)
}

pub fn missing_text(kind: DocKind, at: &DocLocation, name: &str, m: &Missing) -> String {
    let (doc, branch) = (kind.name(), &at.branch);
    match m.why {
        MissingWhy::Repo => format!(
            "the text of {doc} is in the repo {name}, branch {branch}, and that repo has no folder on this machine; set it in the project's settings"
        ),
        MissingWhy::Commit => format!(
            "the text of {doc} is not on this machine: it is in the repo {name}, branch {branch}, last written on {}. Push that branch there and fetch it here",
            m.machine
        ),
    }
}

// ---------- writing ----------

/// The default branch, as last fetched. Never the one the user happens to be on.
fn base_of(repo: &Repo) -> Option<String> {
    let head = git(&repo.dir, &["symbolic-ref", "-q", &format!("{REMOTE}HEAD")]).out;
    let others = [REMOTE, LOCAL].map(|at| ["main", "master"].map(|b| format!("{at}{b}")));
    let all = std::iter::once(trim(&head).to_string()).chain(others.into_iter().flatten());
    all.filter(|name| !name.is_empty()).find_map(|name| {
        let r = git(
            &repo.dir,
            &["rev-parse", "-q", "--verify", &format!("{name}^{{commit}}")],
        );
        r.ok.then(|| trim(&r.out).to_string())
    })
}

fn checked_out_at(repo: &Repo, branch: &str) -> Result<Option<PathBuf>> {
    let list = must(&repo.dir, &["worktree", "list", "--porcelain"], None, &[])?;
    let mut dir = "";
    for l in list.lines() {
        dir = l.strip_prefix("worktree ").unwrap_or(dir);
        if l.strip_prefix("branch ").and_then(|b| b.strip_prefix(LOCAL)) == Some(branch) {
            return Ok(Some(dir.into()));
        }
    }
    Ok(None)
}

/// Where a new version goes on from.
#[derive(Debug, Clone, Copy)]
pub struct Start<'a> {
    pub head: &'a Head,
    /// The last commit Forge made on the branch, for one that was deleted.
    pub before: Option<&'a str>,
    /// This document has no version yet.
    pub first: bool,
}

/// One version as a commit on the intent's branch, created from the default branch the first time. The branch moves only
/// if nobody moved it meanwhile.
pub fn commit_text(
    repo: &Repo,
    at: &DocLocation,
    kind: DocKind,
    text: &str,
    message: &str,
    from: Start,
) -> Result<String> {
    let Start { head, before, first } = from;
    let (dir, name, branch) = (&repo.dir, &repo.name, &at.branch);
    let stale = |message: String| Err(Error::new(Code::Stale, message));
    if head.diverged {
        return stale(format!(
            "the branch {branch} of {name} went two ways, here and on its remote; join them in git first"
        ));
    }
    if let Some(busy) = checked_out_at(repo, branch)? {
        return invalid(format!(
            "the branch {branch} is checked out in {}; switch that folder to another branch, so that Forge can write {} without changing its files",
            tilde(&busy),
            kind.name()
        ));
    }
    let tip = head.tip.as_deref();
    // a branch left behind the last version goes on from it, so that no version is lost
    let behind = before.filter(|b| tip.is_none_or(|tip| repo.has(b) && repo.is_ancestor(tip, b)));
    let main = if first || (before.is_none() && tip.is_none()) {
        base_of(repo)
    } else {
        None
    };
    let Some(parent) = behind.or(tip).or(main.as_deref()) else {
        return invalid(format!(
            "{name} has no main or master branch with a commit to start from; make its first commit, or fetch it"
        ));
    };
    let file = format!("{}/{}", at.path, kind.file());
    if let Some(main) = main.as_ref().filter(|_| first)
        && git(dir, &["cat-file", "-e", &format!("{main}:{file}")]).ok
    {
        return Err(Error::new(
            Code::Exists,
            format!("{name} already has {file}, from something else"),
        ));
    }
    if !["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]
        .iter()
        .all(|who| git(dir, &["var", who]).ok)
    {
        return invalid("git does not know who you are; set user.name and user.email in git's config");
    }

    let index = Index::new();
    let own = [("GIT_INDEX_FILE", index.0.as_str())];
    let blob = must(dir, &["hash-object", "-w", "--stdin"], Some(text), &[])?;
    must(dir, &["read-tree", parent], None, &own)?;
    let entry = format!("100644,{blob},{file}");
    must(dir, &["update-index", "--add", "--cacheinfo", &entry], None, &own)?;
    let tree = must(dir, &["write-tree"], None, &own)?;
    let commit = must(
        dir,
        &["commit-tree", &tree, "-p", parent, "-F", "-"],
        Some(message),
        &[],
    )?;
    let why = match kind {
        DocKind::Prd => "forge: requirements",
        DocKind::Spec => "forge: spec",
    };
    let local = format!("{LOCAL}{branch}");
    let was = head.local.as_deref().unwrap_or_default();
    let moved = git(dir, &["update-ref", "-m", why, &local, &commit, was]);
    if !moved.ok {
        return stale(format!(
            "the branch {branch} of {name} could not move: {}; try again",
            moved.why
        ));
    }
    repo.refs.borrow_mut().insert(local, commit.clone());
    Ok(commit)
}

/// An index of its own for one commit, gone with it.
struct Index(String);
impl Index {
    fn new() -> Self {
        let file = std::env::temp_dir().join(format!("forge-index-{}", ids::stamp()));
        Self(file.to_string_lossy().into_owned())
    }
}
impl Drop for Index {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let _ = fs::remove_file(format!("{}.lock", self.0));
    }
}

// ---------- where new ones go ----------

/// The numbers a repo already uses: its folders in the default branch, and the intents' branches.
pub fn numbers_in(repos: &Repos, place: &Documents) -> Result<Vec<u32>> {
    let Some(repo) = repos.get(&place.repo)? else {
        return Ok(Vec::new());
    };
    let number = |of: &regex::Regex, s: &str| of.captures(s).and_then(|m| m[1].parse().ok());
    let branch = re!("/([0-9]{4,6})-[^/]+/intent$");
    let mut out: Vec<u32> = repo.refs.borrow().keys().filter_map(|r| number(branch, r)).collect();
    let parts: Vec<&str> = place.path.split('/').collect();
    let at = parts.iter().position(|p| p.contains("{id}"));
    if let (Some(at), Some(base)) = (at, base_of(&repo)) {
        let folder = format!("{base}:{}", parts[..at].join("/"));
        let names = git(&repo.dir, &["ls-tree", "--name-only", &folder]).out;
        let (before, after) = parts[at].split_once("{id}").unwrap_or_default();
        let start = before.split("{slug}").next().unwrap_or_default();
        let id = if after.is_empty() {
            re!("(?:^|[^0-9])([0-9]{4,6})$")
        } else {
            re!("(?:^|[^0-9])([0-9]{4,6})(?:[^0-9]|$)")
        };
        out.extend(
            names
                .lines()
                .filter(|f| f.starts_with(start))
                .filter_map(|f| number(id, f)),
        );
    }
    Ok(out)
}
