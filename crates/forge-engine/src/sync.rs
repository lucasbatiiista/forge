//! Sync of the home through a git repository of the user's: everything but `local/`, each project by its sync level. The
//! credentials are the user's own git setup (SSH keys or a credential helper); Forge never stores or asks for them, and
//! git never prompts.
//!
//! A sync goes: (1) fetch; (2) commit what is here and put it on top of what came; (3) push. Only (2) changes files of the
//! home, and only (2) holds the turn, so nobody waits for the network. Whatever is written during (1) is in the commit of
//! (2), and whatever is written during (3) is left for the next sync: nothing can be written between the commit and the
//! rebase, which would refuse, or take away, a change it does not know.
//!
//! `enable` and `run` ask for the turn themselves: who calls them must not have it.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Condvar, LazyLock, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    actions::writing,
    clock,
    config::{self, config_file, machine_name, user_name, write_section},
    disk,
    error::*,
    projects::{areas, files, home},
    re, system,
    text::trim,
};

const BRANCH: &str = "main";
const THEIRS: &str = "origin/main";
const TIMEOUT: Duration = Duration::from_secs(90);

// ---------- one sync at a time ----------

#[derive(Default)]
struct Syncs {
    running: HashSet<PathBuf>,
    /// The home as each sync left it, until `Auto` sees it: what a sync brings is not a change to send.
    left: HashMap<PathBuf, String>,
}
static SYNCS: LazyLock<(Mutex<Syncs>, Condvar)> = LazyLock::new(Default::default);

fn syncs() -> MutexGuard<'static, Syncs> {
    SYNCS.0.lock().unwrap_or_else(PoisonError::into_inner)
}

/// While it lives, the sync of this home is running. Not a lock of `lock`: who has it does ask for the turn, which is safe
/// because nobody waits for it with the turn in hand.
struct Running<'a>(&'a Path);
impl<'a> Running<'a> {
    fn start(home: &'a Path) -> Self {
        let mut syncs = syncs();
        while syncs.running.contains(home) {
            syncs = SYNCS.1.wait(syncs).unwrap_or_else(PoisonError::into_inner);
        }
        syncs.running.insert(home.into());
        Self(home)
    }
}
impl Drop for Running<'_> {
    fn drop(&mut self) {
        syncs().running.remove(self.0);
        SYNCS.1.notify_all();
    }
}

pub fn is_running(home: &Path) -> bool {
    syncs().running.contains(home)
}
/// Waits for the sync at work, before Forge ends; false when it takes longer than that.
pub fn wait_idle(home: &Path, most: Duration) -> bool {
    let wait = SYNCS.1.wait_timeout_while(syncs(), most, |s| s.running.contains(home));
    !wait.unwrap_or_else(PoisonError::into_inner).1.timed_out()
}

// ---------- git ----------

/// Never show the credentials an https remote may carry.
pub fn mask(text: &str) -> String {
    re!(r"(https?://)[^@\s/]+@").replace_all(text, "$1").into_owned()
}

struct Git {
    ok: bool,
    out: String,
    why: String,
}

fn git(home: &Path, args: &[&str]) -> Result<Git> {
    if !system::has_program("git") {
        return Err(Error::new(Code::ToolMissing, "git is not installed on this machine"));
    }
    let above = home.parent().map(|p| p.to_string_lossy());
    let ssh = system::var("GIT_SSH_COMMAND").unwrap_or_else(|| "ssh -o BatchMode=yes".into());
    let env = [
        ("GIT_TERMINAL_PROMPT", Some("0")),
        ("GIT_SSH_COMMAND", Some(ssh.as_str())),
        ("LC_ALL", Some("C")),
        // this repository and no other: not one that holds the home, nor the one of a hook that called Forge
        ("GIT_CEILING_DIRECTORIES", above.as_deref()),
        ("GIT_DIR", None),
        ("GIT_WORK_TREE", None),
        ("GIT_INDEX_FILE", None),
        ("GIT_PREFIX", None),
    ];
    let ran = system::run(
        "git",
        args,
        &system::Options {
            cwd: Some(home),
            env: &env,
            timeout: Some(TIMEOUT),
            ..Default::default()
        },
    );
    let takes_lock = |a: &&str| ["add", "rm", "commit", "merge", "rebase"].contains(a);
    if ran.timed_out && args.iter().any(takes_lock) {
        // it had the lock, or it would have failed at once; left there, no other git would ever work
        let _ = fs::remove_file(home.join(".git/index.lock"));
    }
    let timeout = || format!("git {} took too long", args[0]);
    Ok(Git {
        ok: ran.ok,
        out: trim(&ran.out).into(),
        why: mask(&if ran.timed_out { timeout() } else { ran.why }),
    })
}

fn must(home: &Path, args: &[&str]) -> Result<String> {
    let done = git(home, args)?;
    if done.ok {
        Ok(done.out)
    } else {
        failed(&done, &format!("git {} failed", args[0]))
    }
}
/// The last thing git said is what went wrong.
fn failed<T>(git: &Git, otherwise: &str) -> Result<T> {
    let said = if git.why.is_empty() {
        mask(&git.out)
    } else {
        git.why.clone()
    };
    let line = said.lines().rev().map(|l| {
        let l = l
            .strip_prefix("fatal: ")
            .or_else(|| l.strip_prefix("error: "))
            .unwrap_or(l);
        trim(l)
    });
    let line = line.into_iter().find(|l| !l.is_empty()).unwrap_or(otherwise);
    Err(Error::new(Code::Unavailable, line))
}

fn is_on(home: &Path) -> bool {
    home.join(".git").exists()
}
fn is_halfway(home: &Path) -> bool {
    ["rebase-merge", "rebase-apply"]
        .iter()
        .any(|d| home.join(".git").join(d).exists())
}
fn unmerged(home: &Path) -> Result<Vec<String>> {
    let out = git(home, &["diff", "--name-only", "--diff-filter=U", "-z"])?.out;
    Ok(out.split('\0').filter(|f| !f.is_empty()).map(Into::into).collect())
}
/// `hint` names the files, one on each line.
fn conflict<T>(files: &[String]) -> Result<T> {
    Err(Error {
        hint: Some(files.join("\n")),
        ..Error::new(Code::Conflict, "this machine and the remote changed the same files")
    })
}

// ---------- what goes ----------

/// Read straight from the project's `config.yaml`: a project that is not valid (no pulse) still keeps its level.
pub(crate) fn level(home: &Path, id: &str) -> String {
    let text = disk::text(&home.join("projects").join(id).join("config.yaml"));
    let found = re!(r#"(?m)^sync:\s*["']?(full|index|none)["']?\s*$"#).captures(&text);
    found.map_or("full".into(), |m| m[1].into())
}

/// `.gitignore` is Forge's: `local/` never leaves the machine; `index` projects send only their pulse; `none` nothing.
pub fn ignore(home: &Path) -> String {
    let mut out = String::from(
        "# Managed by Forge: sync levels per project (D185). Changes here are overwritten.\nlocal/\n.DS_Store\n\n",
    );
    for id in disk::folders(&home.join("projects")) {
        out += &match level(home, &id).as_str() {
            "none" => format!("# {id}: nothing\nprojects/{id}/\n"),
            "index" => format!("# {id}: only the pulse\nprojects/{id}/*\n!projects/{id}/pulse.md\n"),
            _ => String::new(),
        };
    }
    out
}
/// Whenever a project's folder or level changes; nothing while the sync is off.
pub fn write_ignore(home: &Path) -> Result<()> {
    if is_on(home) {
        fs::write(home.join(".gitignore"), ignore(home))?;
    }
    Ok(())
}

const BIG_START: &str = "# forge: too big to sync";
const BIG_END: &str = "# forge: end";

/// Files too big for git, which are only on this machine: they go to git's own list for this copy (`.git/info/exclude`),
/// never to `.gitignore`, which is synced, and where each machine would undo the other's. Lines that are not Forge's stay.
fn exclude_big(home: &Path) -> Result<()> {
    let projects = home.join("projects");
    let loose = areas::loose_ids(home);
    let roots = loose.iter().filter_map(|id| areas::scope_root(home, id).ok());
    let roots = roots.chain(disk::folders(&projects).into_iter().map(|id| projects.join(id)));
    let mut block = String::new();
    for root in roots.collect::<Vec<_>>() {
        let at = system::within(home, &root);
        let at = if at.is_empty() { at } else { format!("{at}/") };
        for path in files::too_big_to_sync(&root) {
            // what git would read as a pattern, or drop
            let path = re!(r"[\[\]*?\\]").replace_all(&path, r"\$0");
            let path = path.strip_suffix(' ').map_or(path.to_string(), |p| format!("{p}\\ "));
            block += &format!("/{at}{path}\n");
        }
    }
    if !block.is_empty() {
        block = format!("{BIG_START}\n{block}{BIG_END}\n");
    }
    let file = home.join(".git/info/exclude");
    let old = disk::text(&file);
    let ours = old.find(BIG_START).and_then(|start| {
        let end = start + old[start..].find(BIG_END)? + BIG_END.len();
        Some((&old[..start], &old[end..]))
    });
    let mut next = ours.map_or(old.clone(), |(before, after)| {
        format!("{before}{}", after.strip_prefix('\n').unwrap_or(after))
    });
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next += &block;
    if next != old {
        fs::create_dir_all(home.join(".git/info"))?;
        fs::write(file, next)?;
    }
    Ok(())
}

/// Commits what is here, with the turn; false when nothing changed.
fn commit(home: &Path, message: &str) -> Result<bool> {
    write_ignore(home)?;
    exclude_big(home)?;
    // a project whose level went down, or a file that grew, stops being tracked
    if !must(home, &["ls-files", "-ci", "--exclude-standard"])?.is_empty() {
        must(home, &["rm", "-r", "-q", "--cached", "--ignore-unmatch", "."])?;
    }
    must(home, &["add", "-A"])?;
    let dirty = !must(home, &["status", "--porcelain"])?.is_empty();
    if dirty {
        let message = format!("{message} ({})", machine_name(home));
        must(home, &["commit", "-q", "-m", &message])?;
    }
    Ok(dirty)
}

// ---------- status ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Last {
    pub at: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conflict: Vec<String>,
}

fn last_file(home: &Path) -> PathBuf {
    home.join("local").join("sync.json")
}
fn last(home: &Path) -> Option<Last> {
    serde_json::from_str(&disk::text(&last_file(home))).ok()
}
fn record(home: &Path, ok: bool, message: Option<String>, conflict: Vec<String>) -> Result<()> {
    let last = Last {
        at: clock::iso_utc(clock::now().timestamp()),
        ok,
        message,
        conflict,
    };
    fs::create_dir_all(home.join("local"))?;
    Ok(fs::write(last_file(home), format!("{}\n", json!(last)))?)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    #[serde(flatten)]
    pub prefs: Prefs,
    pub interval_range: (i64, i64),
    pub running: bool,
    pub remote: Option<String>,
    pub changes: usize,
    pub ahead: usize,
    pub last: Option<Last>,
}

fn ahead(home: &Path) -> Result<usize> {
    let count = git(home, &["rev-list", "--count", &format!("{THEIRS}..HEAD")])?;
    Ok(count.out.parse().unwrap_or(0))
}

/// Without git it can only say that it is on: the page tells what is missing.
pub fn status(home: &Path) -> Result<Status> {
    let mut out = Status {
        enabled: is_on(home),
        prefs: prefs(home),
        interval_range: INTERVAL_RANGE,
        running: is_running(home),
        remote: None,
        changes: 0,
        ahead: 0,
        last: last(home),
    };
    if out.enabled && system::has_program("git") {
        let remote = git(home, &["remote", "get-url", "origin"])?;
        out.enabled = remote.ok;
        out.remote = remote.ok.then(|| mask(&remote.out));
        // without its locks, or it could stop the sync at work
        let changes = git(home, &["--no-optional-locks", "status", "--porcelain"])?;
        out.changes = if changes.ok { changes.out.lines().count() } else { 0 };
        out.ahead = ahead(home)?;
    }
    Ok(out)
}

// ---------- syncing ----------

/// Turns the sync on: a git repository in the home, pointing at the user's own (private) remote. If the remote already has
/// Forge's data (from another machine), both are merged. When it fails, the sync stays off.
pub fn enable(home: &Path, remote: &Value) -> Result<Status> {
    let remote = trim(remote.as_str().unwrap_or_default());
    if !re!(r"^(https://|ssh://|git@[A-Za-z0-9_.-]+:|file://|/)\S+$").is_match(remote) {
        return invalid("use the repository's SSH or HTTPS address");
    }
    let running = Running::start(home);
    if is_on(home) {
        return Err(Error::new(Code::Exists, "sync is already on"));
    }
    let done = start(home, remote);
    if done.is_err() {
        let _turn = writing();
        let _ = fs::remove_dir_all(home.join(".git"));
        let _ = fs::remove_file(home.join(".gitignore"));
    }
    done?;
    record(home, true, None, Vec::new())?;
    drop(running);
    status(home)
}

fn start(home: &Path, remote: &str) -> Result<()> {
    must(home, &["init", "-q", "-b", BRANCH])?;
    if git(home, &["config", "user.email"])?.out.is_empty() {
        must(home, &["config", "user.email", "forge@localhost"])?;
        let name = user_name(home).unwrap_or_else(|| "Forge".into());
        must(home, &["config", "user.name", &name])?;
    }
    must(home, &["remote", "add", "origin", remote])?;
    must(home, &["fetch", "-q", "origin"])?;
    {
        let _turn = writing();
        commit(home, "forge: start sync")?;
        if git(home, &["rev-parse", "--verify", "-q", THEIRS])?.ok {
            let merge = git(
                home,
                &["merge", "-q", "--no-edit", "--allow-unrelated-histories", THEIRS],
            )?;
            if !merge.ok {
                let files = unmerged(home)?;
                git(home, &["merge", "--abort"])?;
                return if files.is_empty() {
                    failed(&merge, "git merge failed")
                } else {
                    conflict(&files)
                };
            }
        }
        remember(home);
    }
    must(home, &["push", "-q", "-u", "origin", BRANCH]).map(|_| ())
}

/// The side that wins where both changed the same lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Keep {
    Mine,
    Theirs,
}

#[derive(Debug, Clone, Serialize)]
pub struct Synced {
    #[serde(flatten)]
    pub status: Status,
    pub sent: bool,
    pub received: bool,
}

/// Sync now. A conflict stops before anything is lost: this machine's commit stays, the rebase is undone and the files are
/// named; the user then picks a side.
pub fn run(home: &Path, keep: Option<Keep>) -> Result<Synced> {
    let not_on = || Err(Error::new(Code::Unavailable, "sync is not on"));
    if !is_on(home) {
        return not_on();
    }
    let running = Running::start(home);
    crate::data::can_act(home, false)?; // a move that began now waits only for the ones before it
    if !is_on(home) {
        return not_on(); // turning it on, which this one waited for, failed
    }
    let done = exchange(home, keep);
    match &done {
        Ok(_) => record(home, true, None, Vec::new())?,
        Err(e) => {
            let files = e.hint.iter().filter(|_| e.code == Code::Conflict);
            let files = files.flat_map(|f| f.lines()).map(Into::into).collect();
            record(home, false, Some(e.message.clone()), files)?;
        }
    }
    drop(running);
    let (sent, received) = done?;
    Ok(Synced {
        status: status(home)?,
        sent,
        received,
    })
}

fn exchange(home: &Path, keep: Option<Keep>) -> Result<(bool, bool)> {
    if is_halfway(home) {
        // going on would commit half of it, and undoing it now would take away what was written since
        return Err(Error::new(
            Code::Unavailable,
            "a rebase was left halfway in the home's git repository: finish it, or undo it with `git rebase --abort`",
        ));
    }
    let fetched = must(home, &["fetch", "-q", "origin", BRANCH]);
    let (sent, received) = {
        let _turn = writing();
        let joined = commit(home, "forge sync").and_then(|sent| {
            fetched?; // without the network, the commit waits here for the next time
            join(home, keep).map(|(more, received)| (sent || more, received))
        });
        remember(home);
        joined?
    };
    if sent || ahead(home)? > 0 {
        must(home, &["push", "-q", "origin", BRANCH])?;
    }
    Ok((sent, received))
}

/// Puts this machine's commits on top of the remote's, with the turn: whether it had to commit more, and whether anything
/// came.
fn join(home: &Path, keep: Option<Keep>) -> Result<(bool, bool)> {
    let before = must(home, &["rev-parse", "HEAD"])?;
    // a comment that arrives in a folder renamed here stays in the old one, which is read too
    let mut args = vec!["-c", "merge.directoryRenames=false", "rebase", "-q"];
    // in a rebase "ours" is the remote, and "theirs" this machine's commit
    match keep {
        Some(Keep::Mine) => args.extend(["-X", "theirs"]),
        Some(Keep::Theirs) => args.extend(["-X", "ours"]),
        None => {}
    }
    args.extend(["--fork-point", THEIRS]);
    let mut more = false;
    for again in [true, true, false] {
        let rebase = git(home, &args)?;
        if rebase.ok {
            return Ok((more, before != must(home, &["rev-parse", "HEAD"])?));
        }
        let files = unmerged(home)?;
        if is_halfway(home) {
            must(home, &["rebase", "--abort"])?;
        }
        if !files.is_empty() {
            return conflict(&files);
        }
        // an agent writes the files of its intent without the turn: one of them may have come in between
        if !again || !commit(home, "forge sync")? {
            return failed(&rebase, "git rebase failed");
        }
        more = true;
    }
    unreachable!("the last time returns")
}

// ---------- preferences ----------

const INTERVAL_RANGE: (i64, i64) = (1, 120);

/// `[sync]` in `config.toml` (it syncs too).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    pub auto: bool,
    pub interval_minutes: i64,
}

fn rounded(n: f64) -> i64 {
    (n + 0.5).floor() as i64
}

pub fn prefs(home: &Path) -> Prefs {
    let file = &config::read(&config_file(home))["sync"];
    let (min, max) = INTERVAL_RANGE;
    Prefs {
        auto: file["auto"].as_bool().unwrap_or(true),
        interval_minutes: file["interval_minutes"].as_f64().map_or(10, rounded).clamp(min, max),
    }
}

/// Changes what the patch has.
pub fn write_prefs(home: &Path, patch: &Value) -> Result<Prefs> {
    let mut next = prefs(home);
    let (auto, interval) = (patch.get("auto"), patch.get("intervalMinutes"));
    if auto.or(interval).is_none() {
        return invalid("nothing to update");
    }
    if let Some(auto) = auto {
        let Some(auto) = auto.as_bool() else {
            return invalid("auto must be a boolean");
        };
        next.auto = auto;
    }
    if let Some(n) = interval {
        let Some(n) = n.as_f64().map(rounded) else {
            return invalid("intervalMinutes must be a number");
        };
        let (min, max) = INTERVAL_RANGE;
        if !(min..=max).contains(&n) {
            return invalid(format!("interval must be between {min} and {max} minutes"));
        }
        next.interval_minutes = n;
    }
    let body = format!("auto = {}\ninterval_minutes = {}", next.auto, next.interval_minutes);
    write_section(&config_file(home), "sync", &body)?;
    Ok(next)
}

// ---------- by itself ----------

/// Some time after the last change, so that many together make one commit.
const REST: Duration = Duration::from_secs(10);

fn snapshot(home: &Path) -> String {
    let avatar = disk::mtime(&home.join("avatar.webp"));
    format!("{}|{avatar}", home::signature(home))
}
/// With the turn, once the files are as this sync leaves them.
fn remember(home: &Path) {
    let now = snapshot(home);
    syncs().left.insert(home.into(), now);
}

fn is_old(home: &Path) -> bool {
    let at = last(home).and_then(|l| clock::parse(&l.at));
    let old = prefs(home).interval_minutes * 60_000;
    at.is_none_or(|at| !(0..old).contains(&(clock::now().timestamp().as_millisecond() - at)))
}

/// Says when to sync by itself: a while after a change here, and now and then to see what others sent. The engine's loop
/// asks every couple of seconds and, when it is time, calls `run` with no side to keep. After a conflict it waits for the
/// user to pick one.
pub struct Auto {
    home: PathBuf,
    seen: String,
    changed: Option<Instant>,
    checked: Instant,
    /// The last sync was long ago, with Forge closed: the first look does not wait.
    late: bool,
    rest: Duration,
}

impl Auto {
    /// When the engine starts, before anyone writes: a rebase that ended with the last engine is undone, and what it was
    /// moving is still in this machine's commits.
    pub fn new(home: &Path) -> Self {
        if is_halfway(home) && !is_running(home) {
            let _ = git(home, &["rebase", "--abort"]);
        }
        Self {
            home: home.into(),
            seen: snapshot(home),
            changed: None,
            checked: Instant::now(),
            late: is_old(home),
            rest: REST,
        }
    }

    pub fn is_due(&mut self) -> bool {
        let home = &self.home;
        let prefs = prefs(home);
        if !is_on(home) || !prefs.auto || is_running(home) {
            return false;
        }
        if let Some(left) = syncs().left.remove(home) {
            self.seen = left;
            self.changed = None;
            self.checked = Instant::now();
        }
        let now = snapshot(home);
        if now != self.seen {
            self.seen = now;
            self.changed = Some(Instant::now());
        }
        let interval = Duration::from_secs(prefs.interval_minutes as u64 * 60);
        let is_time = match self.changed {
            Some(at) => at.elapsed() >= self.rest,
            None => self.late || self.checked.elapsed() >= interval,
        };
        if !is_time || !system::has_program("git") || last(home).is_some_and(|l| !l.conflict.is_empty()) {
            return false;
        }
        self.changed = None;
        self.checked = Instant::now();
        self.late = false;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn by_itself() {
        let home = std::env::temp_dir().join(format!("forge-auto-{}", std::process::id()));
        let project = home.join("projects/one");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(home.join("local")).unwrap();
        let mut auto = Auto::new(&home);
        auto.rest = Duration::from_millis(60);
        let rest = || std::thread::sleep(Duration::from_millis(80));
        let write = |text: &str| fs::write(project.join("pulse.md"), text).unwrap();
        // off, nothing
        write("a");
        assert!(!auto.is_due());
        rest();
        assert!(!auto.is_due());
        // on: not at once, then once
        fs::create_dir(home.join(".git")).unwrap();
        assert!(!auto.is_due());
        rest();
        assert!(auto.is_due());
        assert!(!auto.is_due());
        // what the sync brought is not a change; what was written after it is
        write("from the other machine");
        remember(&home);
        assert!(!auto.is_due());
        rest();
        assert!(!auto.is_due());
        write("here, while it was being sent, and longer");
        assert!(!auto.is_due());
        rest();
        {
            let _running = Running::start(&home);
            assert!(!auto.is_due());
        }
        // after a conflict it waits for the user, and then goes on
        record(&home, false, Some("x".into()), vec!["a".into()]).unwrap();
        assert!(!auto.is_due());
        record(&home, true, None, Vec::new()).unwrap();
        assert!(auto.is_due());
        // now and then, with nothing changed
        auto.checked = Instant::now().checked_sub(Duration::from_secs(11 * 60)).unwrap();
        assert!(auto.is_due());
        auto.checked = Instant::now().checked_sub(Duration::from_secs(9 * 60)).unwrap();
        assert!(!auto.is_due());
        // the user turned it off
        write("again, and a bit longer than before");
        assert!(!auto.is_due());
        rest();
        write_prefs(&home, &json!({ "auto": false })).unwrap();
        assert!(!auto.is_due());
        fs::remove_dir_all(&home).unwrap();
    }
}
