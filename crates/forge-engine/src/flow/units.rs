//! The construction of an intent, as it stands:
//! - `projects/<id>/work/<intent>/units/<key>.yaml`: one file for each work unit (synced);
//! - `projects/<id>/work/<intent>/closing.yaml`: the closing (synced);
//! - `local/build/<project>/<intent>.json`: the one going on here, with the program at work, to end it if Forge crashes;
//! - `local/build/<project>/<intent>.jsonl`: the log, what each agent did and said, each step and what came of it;
//! - `local/build/<project>/commands.json`: the commands of each repo, on this machine only: they run as they are, so
//!   nothing that is synced or that an agent writes can set them.

use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::{flow_state::steady, types::*};
use crate::{clock, disk, error::*, text};

pub(super) fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}
fn work(home: &Path, project: &str, intent: &str) -> PathBuf {
    home.join("projects").join(project).join("work").join(intent)
}
fn are_lists(v: &Value, keys: &[&str]) -> bool {
    keys.iter().all(|k| v[*k].is_array())
}

// ---------- the work units ----------

fn unit_file(home: &Path, project: &str, intent: &str, key: &str) -> PathBuf {
    work(home, project, intent).join("units").join(format!("{key}.yaml"))
}

fn unit_in(u: &Value) -> UnitRecord {
    let mut unit: UnitRecord = loose(u);
    if !u["parts"].is_array() {
        // written when a plan had one repo only: its key is the one the construction names
        unit.parts = vec![loose(u)];
    }
    unit
}
/// One that cannot be read must not take the intent down with it: it only looks as if it had not started.
pub fn read_unit(home: &Path, project: &str, intent: &str, key: &str) -> Option<UnitRecord> {
    if !is_unit_key(key) {
        return None;
    }
    let u = read_file(&unit_file(home, project, intent, key));
    let good = u["state"].is_string() && u["branch"].is_string() && are_lists(&u, &["checks", "findings", "runs"]);
    good.then(|| unit_in(&u))
}
pub fn write_unit(home: &Path, project: &str, intent: &str, u: &UnitRecord) -> Result<()> {
    save(&unit_file(home, project, intent, &u.key), u, &[], unit_in)
}
pub fn is_built(home: &Path, project: &str, intent: &str, key: &str) -> bool {
    read_unit(home, project, intent, key).is_some_and(|u| u.state == State::Done)
}

fn closing_file(home: &Path, project: &str, intent: &str) -> PathBuf {
    work(home, project, intent).join("closing.yaml")
}
pub fn read_closing(home: &Path, project: &str, intent: &str) -> Option<ClosingRecord> {
    let c = read_file(&closing_file(home, project, intent));
    let good = c["step"].is_string()
        && c["heads"].is_object()
        && are_lists(&c, &["checks", "findings", "seen", "merges", "runs"]);
    good.then(|| loose(&c))
}
pub fn write_closing(home: &Path, project: &str, intent: &str, c: &ClosingRecord) -> Result<()> {
    save(&closing_file(home, project, intent), c, &[], loose)
}

// ---------- the one going on ----------

/// `pid`: the Forge that runs it. `child`: the program at work.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct BuildMark {
    pub pid: u32,
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child: Option<u32>,
}

/// What an intent is, whatever the home.
pub(super) type Key = (PathBuf, String, String);
pub(super) fn key_of(home: &Path, project: &str, intent: &str) -> Key {
    (home.into(), project.into(), intent.into())
}

/// Going on in this Forge, and whether each was asked to stop.
static GOING: LazyLock<Mutex<HashMap<Key, bool>>> = LazyLock::new(Mutex::default);
static VERSION: AtomicU64 = AtomicU64::new(0);

/// Goes up with every change here, for the live updates.
pub fn build_version() -> u64 {
    VERSION.load(Ordering::Relaxed)
}

fn local(home: &Path, project: &str, intent: &str, end: &str) -> PathBuf {
    home.join("local")
        .join("build")
        .join(project)
        .join(format!("{intent}{end}"))
}

pub fn set_build_mark(home: &Path, project: &str, intent: &str, mark: &BuildMark) -> Result<()> {
    held(&GOING).entry(key_of(home, project, intent)).or_default();
    VERSION.fetch_add(1, Ordering::Relaxed);
    let line = format!("{}\n", text::json(&json!(mark)));
    put_private(&local(home, project, intent, ".json"), &line)
}
pub fn clear_build_mark(home: &Path, project: &str, intent: &str) {
    held(&GOING).remove(&key_of(home, project, intent));
    for end in [".json", ".stop"] {
        let _ = fs::remove_file(local(home, project, intent, end));
    }
    VERSION.fetch_add(1, Ordering::Relaxed);
}
/// The mark a Forge that ended in the middle left is of a construction of nobody.
pub fn is_building(home: &Path, project: &str, intent: &str) -> bool {
    held(&GOING).contains_key(&key_of(home, project, intent))
}

// ---------- the log ----------

/// The clock can jump ahead and come back (a virtual machine's does). What it says is taken only when it holds: a computer
/// that slept does not come back. In milliseconds: `wall` is what was last written, `up` the time that never jumps.
#[derive(Debug, Clone, Copy)]
struct Steady {
    wall: i64,
    up: i64,
    /// Since when the clock says something else.
    off: Option<i64>,
}
impl Steady {
    fn next(last: Option<Self>, wall: i64, up: i64) -> Self {
        const JUMP_MS: i64 = 2_000;
        const HOLDS_MS: i64 = 60_000;
        if let Some(k) = last {
            let due = k.wall + up - k.up;
            if (wall - due).abs() > JUMP_MS && k.off.is_none_or(|off| up - off <= HOLDS_MS) {
                let off = Some(k.off.unwrap_or(up));
                return Self { wall: due, up, off };
            }
        }
        Self { wall, up, off: None }
    }
}
static CLOCK: Mutex<Option<Steady>> = Mutex::new(None);

/// The user came back: however long it was, the clock is right again.
pub fn clock_again() {
    *held(&CLOCK) = None;
}
pub fn stamp_now() -> String {
    static START: LazyLock<Instant> = LazyLock::new(Instant::now);
    let mut clock = held(&CLOCK);
    let up = START.elapsed().as_millis() as i64;
    let next = Steady::next(*clock, clock::now().timestamp().as_millisecond(), up);
    *clock = Some(next);
    clock::iso_utc(jiff::Timestamp::from_millisecond(next.wall).unwrap_or_default())
}

/// Its line and its time are set here.
pub fn add_flow(home: &Path, project: &str, intent: &str, e: &FlowEvent) -> Result<()> {
    let file = local(home, project, intent, ".jsonl");
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut line = Map::from_iter([("at".to_string(), Value::Null)]);
    line.extend(json!(e).as_object().cloned().unwrap_or_default());
    line.shift_remove("n");
    line.insert("at".into(), json!(stamp_now()));
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let line = format!("{}\n", text::json(&Value::Object(line)));
    Ok(options.open(file)?.write_all(line.as_bytes())?)
}

/// `after`: only the lines from there on, for who already has the others; `unit`: only of that one.
pub fn flow_events(home: &Path, project: &str, intent: &str, after: usize, unit: Option<&str>) -> Vec<FlowEvent> {
    let log = disk::text(&local(home, project, intent, ".jsonl"));
    let whole = log.rfind('\n').map_or("", |end| &log[..end]);
    let read = |(n, line): (usize, &str)| {
        // a line can be cut by a crash
        let v: Value = serde_json::from_str(line).ok().filter(Value::is_object)?;
        Some(FlowEvent { n, ..loose(&v) })
    };
    let all = steady(whole.split('\n').enumerate().filter_map(read).collect());
    let wanted = |e: &FlowEvent| e.n >= after && unit.is_none_or(|u| e.unit == u);
    all.into_iter().filter(wanted).collect()
}

// ---------- the commands of a repo ----------

fn all_commands(home: &Path, project: &str) -> Map<String, Value> {
    let text = disk::text(&local(home, project, "commands", ".json"));
    serde_json::from_str(&text).unwrap_or_default()
}
pub fn saved_commands(home: &Path, project: &str, repo: &str) -> Option<Commands> {
    all_commands(home, project)
        .get(repo)
        .filter(|c| c.is_object())
        .map(loose)
}
pub fn save_commands(home: &Path, project: &str, repo: &str, c: &Commands) -> Result<()> {
    let mut all = all_commands(home, project);
    all.insert(repo.into(), json!(c));
    let text = serde_json::to_string_pretty(&all).unwrap_or_default();
    put_private(&local(home, project, "commands", ".json"), &format!("{text}\n"))
}

// ---------- where the construction stands ----------

/// The states kept in the files, with what only this machine knows: whether it is running now.
pub fn with_build(home: &Path, mut i: IntentView) -> IntentView {
    if i.plan.is_none() || i.construction.is_none() {
        return i;
    }
    let running = is_building(home, &i.project, &i.name);
    let units = i.units();
    let total = units.len();
    let is_done = |u: &&&PlanUnit| is_built(home, &i.project, &i.name, &u.key);
    let done = units.iter().filter(is_done).count();
    if let Some(c) = &mut i.construction {
        (c.running, c.done, c.total) = (running, done, total);
    }
    if !running {
        // cut in the middle, it waits for the user to go on
        for s in i.stages.iter_mut().chain([&mut i.stage]) {
            if matches!(s.id, StageId::Construction | StageId::Closing) && s.state == State::Running {
                s.state = State::Pending;
            }
        }
    }
    i
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_written_follows_the_time_that_passed_until_a_new_clock_holds() {
        let mut last = None;
        let mut said = |wall: i64, up: i64| {
            let next = Steady::next(last, wall, up);
            last = Some(next);
            next.wall
        };
        said(0, 0);
        assert_eq!(said(71_000, 71_000), 71_000);
        assert_eq!(said(352_000, 72_000), 72_000);
        assert_eq!(said(73_000, 73_000), 73_000);
        // it slept for an hour
        assert_eq!(said(3_674_000, 74_000), 74_000);
        assert_eq!(said(3_735_000, 135_000), 3_735_000);
        // the user is back: the first line has the right hour
        assert_eq!(Steady::next(None, 9_000_000, 136_000).wall, 9_000_000);
    }
}
