//! The construction's git: each work unit in a worktree of its own, under the home's `local`, on a branch made from the tip
//! of the intent's. The user's folder, branch and index are never touched, the intent's branch is never checked out (its
//! documents may be written there), nothing is fetched or pushed, and the repo's hooks do not run. Only the closing goes
//! further, when the user says so: into the main branch, and to the remote, then with the repo's hooks.

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

use serde_json::{Map, Value, json};

use super::{repo_docs::git_env, types::Size};
use crate::{
    disk,
    error::*,
    ids,
    projects::settings::user_dir,
    re,
    system::{self, Options, Ran, holds},
    text::{cut, len, trim},
};

const LOCAL: &str = "refs/heads/";
const REMOTE: &str = "refs/remotes/origin/";
const NO_HOOKS: [&str; 2] = ["-c", "core.hooksPath=/dev/null"];

fn git_with(dir: &Path, args: &[&str], input: Option<&str>, hooks: bool) -> Result<Ran> {
    if !system::has_program("git") {
        return Err(Error::new(
            Code::ToolMissing,
            "this needs git, which is not installed here",
        ));
    }
    let dir = dir.to_string_lossy();
    let quiet = if hooks { &[][..] } else { &NO_HOOKS };
    let all = [&["-C", &*dir], quiet, &["-c", "commit.gpgsign=false"], args].concat();
    let options = Options {
        input: input.map(str::as_bytes),
        ..Options::default()
    };
    Ok(system::with_env(git_env(&[]), || system::run("git", &all, &options)))
}
fn git(dir: &Path, args: &[&str]) -> Result<Ran> {
    git_with(dir, args, None, false)
}
fn must_with(dir: &Path, args: &[&str], input: Option<&str>) -> Result<String> {
    let r = git_with(dir, args, input, false)?;
    if !r.ok {
        return invalid(format!("git {} did not work: {}", args[0], cut(&r.why, 600)));
    }
    Ok(trim(&r.out).into())
}
fn must(dir: &Path, args: &[&str]) -> Result<String> {
    must_with(dir, args, None)
}
/// What git answers, when it does.
fn said(dir: &Path, args: &[&str]) -> Result<Option<String>> {
    let r = git(dir, args)?;
    Ok(r.ok.then(|| trim(&r.out).into()))
}
/// A list that git ends with NUL.
fn list(text: &str) -> Vec<String> {
    text.split('\0').filter(|x| !x.is_empty()).map(Into::into).collect()
}
/// The end of a long message, where the reason is.
pub(super) fn last(s: &str, max: usize) -> &str {
    &s[cut(s, len(s).saturating_sub(max)).len()..]
}

fn commit_of(dir: &Path, name: &str) -> Result<Option<String>> {
    said(dir, &["rev-parse", "-q", "--verify", &format!("{name}^{{commit}}")])
}
pub fn is_ancestor(dir: &Path, a: &str, b: &str) -> Result<bool> {
    Ok(a == b || git(dir, &["merge-base", "--is-ancestor", a, b])?.ok)
}

/// The repo's own folder, from any one inside it.
pub fn top_of(dir: &Path) -> Result<Option<PathBuf>> {
    Ok(said(dir, &["rev-parse", "--show-toplevel"])?.map(Into::into))
}
/// The repo a unit's folder belongs to.
pub fn main_of(path: &Path) -> Result<Option<PathBuf>> {
    let args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    Ok(said(path, &args)?.map(Into::into))
}
/// Where a branch left the project's code.
pub fn fork_of(dir: &Path, commit: &str) -> Result<String> {
    must(dir, &["merge-base", &code_of(dir)?.tip, commit])
}

/// The project's code as it is now: the default branch here, or as last fetched when that is ahead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tip {
    pub name: String,
    pub tip: String,
}
pub fn code_of(dir: &Path) -> Result<Tip> {
    let head = git(dir, &["symbolic-ref", "-q", "--short", &format!("{REMOTE}HEAD")])?.out;
    let head = trim(&head);
    let head = head.strip_prefix("origin/").unwrap_or(head);
    for name in [head, "main", "master"].into_iter().filter(|n| !n.is_empty()) {
        let at = |tip| Tip { name: name.into(), tip };
        let here = commit_of(dir, &format!("{LOCAL}{name}"))?;
        let there = commit_of(dir, &format!("{REMOTE}{name}"))?;
        let (here, there) = match (here, there) {
            (None, None) => continue,
            (Some(one), None) | (None, Some(one)) => return Ok(at(one)),
            (Some(here), Some(there)) => (here, there),
        };
        if is_ancestor(dir, &there, &here)? {
            return Ok(at(here));
        }
        if is_ancestor(dir, &here, &there)? {
            return Ok(at(there));
        }
        return Err(Error::new(
            Code::Stale,
            format!("the branch {name} went two ways, here and on its remote; join them in git first"),
        ));
    }
    invalid("the repo has no main or master branch with a commit to start from")
}

pub fn branch_tip(dir: &Path, branch: &str) -> Result<Option<String>> {
    commit_of(dir, &format!("{LOCAL}{branch}"))
}
fn need_tip(dir: &Path, branch: &str) -> Result<String> {
    branch_tip(dir, branch)?.map_or_else(|| not_found(format!("the branch {branch} is gone")), Ok)
}

/// Only if nobody moved it meanwhile.
fn move_from(dir: &Path, branch: &str, to: &str, from: Option<&str>) -> Result<()> {
    let nothing = "0".repeat(to.len());
    let name = format!("{LOCAL}{branch}");
    let args = [
        "update-ref",
        "-m",
        "forge: construction",
        &name,
        to,
        from.unwrap_or(&nothing),
    ];
    must(dir, &args).map(drop)
}

pub fn need_identity(dir: &Path) -> Result<()> {
    for who in ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"] {
        if !git(dir, &["var", who])?.ok {
            return invalid("git does not know who you are; set user.name and user.email in git's config");
        }
    }
    Ok(())
}

/// The intent's branch, made from the default one; what that one has of new comes in. Its documents may already be there.
pub fn intent_branch(dir: &Path, branch: &str) -> Result<String> {
    need_identity(dir)?;
    let code = code_of(dir)?.tip;
    let here = branch_tip(dir, branch)?;
    let from = match &here {
        Some(here) => Some(here.clone()),
        None => commit_of(dir, &format!("{REMOTE}{branch}"))?,
    };
    if here.is_none() {
        move_from(dir, branch, from.as_deref().unwrap_or(&code), None)?;
    }
    let Some(from) = from else { return Ok(code) };
    if is_ancestor(dir, &code, &from)? {
        return Ok(from);
    }
    let message = format!("Merge the latest code into {branch}");
    let Some(made) = joined(dir, branch, &code, &message)? else {
        return Err(Error::new(
            Code::Stale,
            format!("the branch {branch} conflicts with the latest code of the repo; join them in git first"),
        ));
    };
    move_to(dir, branch, &made)?;
    Ok(made)
}

/// `commit` with what the branch has, without checking it out nor moving it: with several repos, each is known to fit
/// before the first one moves. None: they conflict.
pub fn joined(dir: &Path, branch: &str, commit: &str, message: &str) -> Result<Option<String>> {
    let tip = need_tip(dir, branch)?;
    if is_ancestor(dir, commit, &tip)? {
        return Ok(Some(tip));
    }
    merge_of(dir, &tip, commit, message)
}
pub fn move_to(dir: &Path, branch: &str, to: &str) -> Result<()> {
    let tip = branch_tip(dir, branch)?;
    if tip.as_deref() == Some(to) {
        return Ok(());
    }
    move_from(dir, branch, to, tip.as_deref())
}
fn merge_of(dir: &Path, tip: &str, commit: &str, message: &str) -> Result<Option<String>> {
    let tree = git(dir, &["merge-tree", "--write-tree", "--no-messages", tip, commit])?;
    if !tree.ok {
        if re!("^[0-9a-f]{40,64}\n").is_match(&tree.out) {
            return Ok(None);
        }
        return invalid(format!("git could not merge: {}", cut(&tree.why, 600)));
    }
    let id = trim(&tree.out).split('\n').next().unwrap_or_default();
    let args = ["commit-tree", id, "-p", tip, "-p", commit, "-F", "-"];
    must_with(dir, &args, Some(message)).map(Some)
}

// ---------- a work unit's folder ----------

fn add_worktree(dir: &Path, path: &Path, args: &[&str]) -> Result<()> {
    if let Some(above) = path.parent() {
        fs::create_dir_all(above)?;
    }
    must(dir, &["worktree", "prune"])?;
    must(dir, &[&["worktree", "add", "-q"], args].concat()).map(drop)
}
/// There already when the construction was cut in the middle: what was committed stays. `anew`: nothing was, yet.
pub fn open_worktree(dir: &Path, path: &Path, branch: &str, from: &str, anew: bool) -> Result<()> {
    if path.exists() {
        let on = git(path, &["symbolic-ref", "-q", "--short", "HEAD"])?;
        if !anew && trim(&on.out) == branch {
            return Ok(());
        }
        close_worktree(dir, path)?;
    }
    let at = path.to_string_lossy();
    if !anew && branch_tip(dir, branch)?.is_some() {
        add_worktree(dir, path, &[&at, branch])
    } else {
        add_worktree(dir, path, &["-B", branch, &at, from])
    }
}
/// A folder with a commit in it, on no branch: where the whole is checked and tried.
pub fn open_at(dir: &Path, path: &Path, commit: &str) -> Result<()> {
    if path.exists() {
        if trim(&git(path, &["rev-parse", "HEAD"])?.out) == commit {
            return Ok(());
        }
        close_worktree(dir, path)?;
    }
    add_worktree(dir, path, &["--detach", &path.to_string_lossy(), commit])
}
pub fn close_worktree(dir: &Path, path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    if !git(dir, &["worktree", "remove", "--force", &path.to_string_lossy()])?.ok {
        clear(path)?;
    }
    git(dir, &["worktree", "prune"]).map(drop)
}
/// A file, a link or a folder with all it has; it may be gone already.
pub(crate) fn clear(path: &Path) -> Result<()> {
    let gone = match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) => Err(e),
    };
    gone.or_else(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            Ok(())
        } else {
            Err(e.into())
        }
    })
}

/// Whether something there is in no commit, a new file included. One that cannot be read counts: it may be.
pub(crate) fn has_unsaved(path: &Path) -> bool {
    git(path, &["status", "--porcelain"]).map_or(true, |s| !s.ok || !trim(&s.out).is_empty())
}

/// What is there and git neither has nor ignores; a folder with nothing of git in it is one entry.
pub fn untracked(path: &Path) -> Result<Vec<String>> {
    let args = [
        "ls-files",
        "-o",
        "-z",
        "--exclude-standard",
        "--directory",
        "--no-empty-directory",
    ];
    Ok(list(&must(path, &args)?))
}
/// After a command of the project: what it changed or left is not the agent's work, which is always committed by then.
/// `keep`: what the preparation left, which the tests may need. What git ignores stays (the dependencies).
pub fn tidy(path: &Path, keep: &[String]) -> Result<()> {
    must(path, &["reset", "-q", "--hard"])?;
    let left = untracked(path)?;
    left.iter()
        .filter(|f| !keep.contains(f))
        .try_for_each(|f| clear(&path.join(f)))
}

/// What is staged, as a commit when there is anything. The last commit.
fn commit_staged(path: &Path, message: &str) -> Result<String> {
    if !git(path, &["diff", "--cached", "--quiet"])?.ok {
        must_with(path, &["commit", "-q", "--no-verify", "-F", "-"], Some(message))?;
    }
    must(path, &["rev-parse", "HEAD"])
}
/// Everything the agent left, as one commit; the same commit when it left nothing. `not`: what the preparation left.
pub fn commit_all(path: &Path, message: &str, not: &[String]) -> Result<String> {
    let mut files = String::from(".");
    not.iter().for_each(|f| files += &format!("\0:(exclude,literal){f}"));
    let args = ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"];
    must_with(path, &args, Some(&files))?;
    commit_staged(path, message)
}
/// Only these files of an agent's folder, as a commit of their own.
pub fn commit_files(path: &Path, files: &[String], message: &str) -> Result<String> {
    let files: Vec<&str> = files.iter().map(String::as_str).collect();
    must(path, &[&["--literal-pathspecs", "add", "--"], &files[..]].concat())?;
    commit_staged(path, message)
}
pub fn changed_files(dir: &Path, from: &str, to: &str) -> Result<Vec<String>> {
    let args = ["diff", "--name-only", "-z", "--no-renames", from, to];
    Ok(list(&must(dir, &args)?))
}
pub fn tracked_files(dir: &Path, commit: &str) -> Result<Vec<String>> {
    Ok(list(&must(dir, &["ls-tree", "-r", "-z", "--name-only", commit])?))
}

/// Each file with its hash: the lock of the acceptance tests. One that was taken out has none.
pub fn hashes_of(dir: &Path, commit: &str, files: &[String]) -> Result<Map<String, Value>> {
    if files.is_empty() {
        return Ok(Map::new());
    }
    // the whole tree, and not the files as arguments: a refactor locks every test of the repo
    let all = list(&must(dir, &["ls-tree", "-r", "-z", commit])?);
    let one = |l: &'_ String| {
        let (about, file) = l.split_once('\t')?;
        Some((file.to_string(), about.split(' ').nth(2)?.to_string()))
    };
    let found: HashMap<String, String> = all.iter().filter_map(one).collect();
    let hash = |f: &String| json!(found.get(f).map_or("", String::as_str));
    Ok(files.iter().map(|f| (f.clone(), hash(f))).collect())
}
/// The locked files as they were in that commit.
pub fn put_back(path: &Path, commit: &str, files: &[String]) -> Result<()> {
    let now = hashes_of(path, commit, files)?;
    let (there, gone): (Vec<&str>, Vec<&str>) = files.iter().map(String::as_str).partition(|f| now[*f] != "");
    let from = ["--pathspec-from-file=-", "--pathspec-file-nul"];
    if !there.is_empty() {
        let args = [&["--literal-pathspecs", "checkout", "-q", commit], &from[..]].concat();
        must_with(path, &args, Some(&there.join("\0")))?;
    }
    if !gone.is_empty() {
        let args = [&["--literal-pathspecs", "rm", "-qf", "--ignore-unmatch"], &from[..]].concat();
        must_with(path, &args, Some(&gone.join("\0")))?;
    }
    Ok(())
}

pub fn size_of(dir: &Path, from: &str, to: &str) -> Result<Size> {
    let lines = must(dir, &["diff", "--numstat", "--no-renames", from, to])?;
    let mut size = Size::default();
    for l in lines.split('\n').filter(|l| !l.is_empty()) {
        // "-" for a binary
        let mut numbers = l.split('\t').map(|n| n.parse().unwrap_or(0));
        size.files += 1;
        size.added += numbers.next().unwrap_or(0);
        size.removed += numbers.next().unwrap_or(0);
    }
    Ok(size)
}
/// The text of a change, and whether it was cut at `max` characters. `under`: the repo's name, when there are several.
pub fn diff_of(dir: &Path, from: &str, to: &str, max: usize, under: &str) -> Result<(String, bool)> {
    let under = if under.is_empty() {
        String::new()
    } else {
        format!("{under}/")
    };
    let (src, dst) = (format!("--src-prefix=a/{under}"), format!("--dst-prefix=b/{under}"));
    let args = [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        &src,
        &dst,
        from,
        to,
    ];
    let text = must(dir, &args)?;
    Ok((cut(&text, max).into(), len(&text) > max))
}

// ---------- a repo that does not exist yet ----------

/// What never goes in the first commit, whatever the folder has.
const PRIVATE: &str = "node_modules/\n.env\n.env.*\n!.env.example\n!.env.sample\n*.pem\n*.key\nid_rsa*\n\
credentials.json\nsecrets.*\n";

/// As the disk has it, without links.
fn real(p: &Path) -> PathBuf {
    let Ok(found) = p.canonicalize() else {
        return p.into();
    };
    // the long form of Windows compares with nothing
    let plain = found.to_str().and_then(|s| s.strip_prefix(r"\\?\"));
    plain
        .filter(|s| !s.starts_with("UNC"))
        .map_or_else(|| found.clone(), Into::into)
}
fn same(a: &Path, b: &Path) -> bool {
    holds(a, b) && holds(b, a)
}
/// The nearest folder there is, from this one up.
fn nearest(p: &Path) -> &Path {
    p.ancestors().find(|a| a.exists()).unwrap_or(p)
}
/// Whether this user can read and write there.
fn is_open(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        // SAFETY: only asks, with a text that ends in NUL
        std::ffi::CString::new(p.as_os_str().as_bytes())
            .is_ok_and(|c| unsafe { libc::access(c.as_ptr(), libc::R_OK | libc::W_OK) } == 0)
    }
    #[cfg(not(unix))]
    fs::metadata(p).is_ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// It is one, with a commit.
    Repo,
    New,
    /// Over files that are there.
    Files,
    /// Of another repo, or with one in it.
    Inside,
    Cannot,
}
/// What a repo in a folder would be, with what would go in its first commit and what would stay out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    pub state: Standing,
    pub files: Vec<String>,
    pub out: Vec<String>,
}
impl From<Standing> for Folder {
    fn from(state: Standing) -> Self {
        Self {
            state,
            files: Vec::new(),
            out: Vec::new(),
        }
    }
}
/// `within`: the project's folder; a repo around that one is not in the way. None for one that is not in it: then only one
/// that is the user's whole home is not.
pub fn folder_state(path: &Path, within: Option<&Path>) -> Folder {
    let from = nearest(path);
    // a file, or what this user cannot read or write
    if !is_open(from) || fs::read_dir(from).is_err() {
        return Standing::Cannot.into();
    }
    look(path, within).unwrap_or(Standing::Cannot.into())
}
fn look(path: &Path, within: Option<&Path>) -> Result<Folder> {
    if let Some(top) = top_of(nearest(path))? {
        let top = real(&top);
        if same(&top, &real(path)) {
            if commit_of(path, "HEAD")?.is_some() {
                return Ok(Standing::Repo.into());
            }
        } else if within.map_or_else(|| !same(&top, &real(&user_dir())), |w| holds(&real(w), &top)) {
            return Ok(Standing::Inside.into());
        }
    }
    if !path.exists() {
        return Ok(Standing::New.into());
    }
    if has_repo(path, 0)? {
        return Ok(Standing::Inside.into());
    }
    fs::read_dir(path)?;
    if disk::names(path).iter().all(|f| f == ".git") {
        return Ok(Standing::New.into());
    }
    // git itself says what would go in, from a repo that is thrown away
    let tmp = std::env::temp_dir().join(format!("forge-look-{}", ids::stamp()));
    let found = would_go(path, &tmp);
    clear(&tmp)?;
    let (mut files, mut out) = found?;
    if files.is_empty() {
        return Ok(Folder {
            out,
            ..Standing::New.into()
        });
    }
    files.truncate(200);
    out.truncate(200);
    Ok(Folder {
        state: Standing::Files,
        files,
        out,
    })
}
fn would_go(path: &Path, tmp: &Path) -> Result<(Vec<String>, Vec<String>)> {
    fs::create_dir_all(tmp)?;
    let at = tmp.to_string_lossy();
    must(tmp, &["init", "-q", "--bare", &at])?;
    leave_out(&tmp.join("info"))?;
    let folder = path.to_string_lossy();
    let base = [
        "--git-dir",
        &*at,
        "--work-tree",
        &*folder,
        "ls-files",
        "-o",
        "-z",
        "--directory",
    ];
    let ask = |more: [&str; 2]| {
        let mut all = list(&must(path, &[&base[..], &more].concat())?);
        all.retain(|f| f != ".git/");
        Ok::<_, Error>(all)
    };
    Ok((
        ask(["--exclude-standard", "--no-empty-directory"])?,
        ask(["--ignored", "--exclude-standard"])?,
    ))
}
fn has_repo(path: &Path, depth: u32) -> Result<bool> {
    fs::read_dir(path)?;
    for name in disk::folders(path)
        .iter()
        .filter(|n| *n != ".git" && *n != "node_modules")
    {
        let at = path.join(name);
        if at.join(".git").exists() || (depth < 2 && has_repo(&at, depth + 1)?) {
            return Ok(true);
        }
    }
    Ok(false)
}
/// `info`: the folder of git that has its `exclude`.
fn leave_out(info: &Path) -> Result<()> {
    fs::create_dir_all(info)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(info.join("exclude"))?;
    Ok(file.write_all(PRIVATE.as_bytes())?)
}

/// The folder becomes a repo with a first commit, of what it has. Cut in the middle, it goes on from there.
pub fn start_repo(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    if !path.join(".git").exists() {
        must(path, &["init", "-q", "-b", "main"])?;
        leave_out(&path.join(".git").join("info"))?;
    }
    if commit_of(path, "HEAD")?.is_some() {
        return Ok(());
    }
    must(path, &["add", "-A"])?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let message = format!("chore: start {name}");
    must(path, &["commit", "-q", "--no-verify", "--allow-empty", "-m", &message]).map(drop)
}

// ---------- into the main branch ----------

/// The folder of the user that has the branch checked out.
fn checkout_of(dir: &Path, branch: &str) -> Result<Option<PathBuf>> {
    let all = must(dir, &["worktree", "list", "--porcelain"])?;
    let line = format!("branch {LOCAL}{branch}");
    let found = all.split("\n\n").find(|w| w.split('\n').any(|l| l == line));
    let path = found.and_then(|w| w.split('\n').find_map(|l| l.strip_prefix("worktree ")));
    Ok(path.map(Into::into))
}
/// Why the main branch cannot take a merge here now: the user has it open with changes of theirs.
pub fn busy_main(dir: &Path) -> Result<Option<PathBuf>> {
    let Some(at) = checkout_of(dir, &code_of(dir)?.name)? else {
        return Ok(None);
    };
    let changed = must(&at, &["status", "--porcelain", "--untracked-files=no"])?;
    Ok((!changed.is_empty()).then_some(at))
}
/// The intent's branch into the main one, here: that one, and where it is now. In the folder that has it open git itself
/// brings the files up to date, and refuses when it would write over something that is there. None: they conflict.
pub fn land_here(dir: &Path, branch: &str, message: &str) -> Result<Option<Tip>> {
    let Tip { name, tip } = code_of(dir)?;
    let commit = need_tip(dir, branch)?;
    let made = if is_ancestor(dir, &commit, &tip)? {
        tip
    } else {
        match merge_of(dir, &tip, &commit, message)? {
            Some(made) => made,
            None => return Ok(None),
        }
    };
    if let Some(at) = checkout_of(dir, &name)? {
        if let Some(busy) = busy_main(dir)? {
            return invalid(format!(
                "the folder {} has changes that are not committed, in the branch {name}; commit them or put them away, and try again",
                busy.display()
            ));
        }
        must(&at, &["merge", "-q", "--ff-only", &made])?;
    } else {
        move_to(dir, &name, &made)?;
    }
    Ok(Some(Tip { name, tip: made }))
}
/// To the remote, with the repo's own hooks; never by force. Why it did not go.
pub fn push_to(dir: &Path, branch: &str) -> Result<Option<String>> {
    let what = format!("{LOCAL}{branch}:{LOCAL}{branch}");
    let r = git_with(dir, &["push", "-q", "-u", "origin", &what], None, true)?;
    let why = last(&r.why, 600);
    let why = if why.is_empty() { "git did not say why" } else { why };
    Ok((!r.ok).then(|| why.into()))
}
/// What the remote has of the main branch now, after a merge done there.
pub fn fetch_main(dir: &Path, branch: &str) -> Result<bool> {
    let what = format!("+{LOCAL}{branch}:{REMOTE}{branch}");
    Ok(git(dir, &["fetch", "-q", "origin", &what])?.ok)
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// The hook may run the tests of Forge itself, which would write in the user's data.
    #[test]
    fn the_hook_of_a_push_does_not_know_where_the_data_is() {
        let root = tempfile::tempdir().unwrap();
        let (dir, there) = (root.path().join("repo"), root.path().join("there"));
        for (path, how) in [
            (&dir, &["init", "-q", "-b", "main"][..]),
            (&there, &["init", "-q", "--bare"]),
        ] {
            fs::create_dir(path).unwrap();
            must(path, how).unwrap();
        }
        must(&dir, &["remote", "add", "origin", &there.to_string_lossy()]).unwrap();
        let who = ["-c", "user.name=A", "-c", "user.email=a@example.com"];
        must(
            &dir,
            &[&who[..], &["commit", "-q", "--allow-empty", "-m", "one"]].concat(),
        )
        .unwrap();
        let (hook, said) = (dir.join(".git/hooks/pre-push"), root.path().join("said"));
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(&hook, format!("#!/bin/sh\nenv > '{}'\n", said.display())).unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();

        let mut env = (*system::env()).clone();
        for name in ["FORGE_HOME", "FORGE_DATA_FILE"] {
            env.insert(name.into(), "of-the-user".into());
        }
        env.insert("OF_THE_PROJECT".into(), "kept".into());
        assert_eq!(system::with_env(env.into(), || push_to(&dir, "main")).unwrap(), None);
        let said = fs::read_to_string(said).unwrap();
        assert!(said.contains("OF_THE_PROJECT=kept"), "{said}");
        assert!(!said.contains("of-the-user"), "{said}");
    }
}
