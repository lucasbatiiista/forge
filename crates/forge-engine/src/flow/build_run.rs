//! One construction at work: its agents and commands, what each does, and how they stop. The steps are in `build_unit` and
//! `closing`.

use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use serde_json::json;

use super::{
    build_git::{tidy, untracked},
    build_repos::Place,
    checks,
    intents::{change_building, get_intent},
    turn::{Driver, Turn, TurnEnd, held},
    types::*,
    units::{BuildMark, add_flow, saved_commands, set_build_mark},
};
use crate::{
    error::*,
    projects::activity,
    prompts::fill,
    text::{cut, trim},
    work,
};

/// The only one that builds for now: the others were not tried with files to write.
pub const BUILDER: &str = "claude-code";
pub const TEXT_MAX: usize = 1_500;

/// Why the work does not go on.
#[derive(Debug)]
pub enum Halt {
    /// The user, or the engine leaving, said so.
    Stopped,
    Blocked(BlockWhy, String),
    Failed(Error),
}
pub type Went<T> = std::result::Result<T, Halt>;
impl Halt {
    pub fn message(self) -> String {
        match self {
            Self::Stopped => String::new(),
            Self::Blocked(_, detail) => detail,
            Self::Failed(e) => e.message,
        }
    }
}
impl From<Error> for Halt {
    fn from(e: Error) -> Self {
        Self::Failed(e)
    }
}

#[derive(Default)]
struct Working {
    ending: Option<End>,
    /// What is running now.
    at: Vec<(u64, Arc<dyn Driver>)>,
}
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum End {
    Stop,
    Kill,
}
impl End {
    fn tell(self, driver: &dyn Driver) {
        match self {
            Self::Stop => driver.stop(),
            Self::Kill => driver.kill(),
        }
    }
}

pub struct Run {
    pub home: PathBuf,
    pub project: String,
    /// The intent's folder.
    pub name: String,
    pub by: Actor,
    pub places: Vec<Place>,
    pub branch: String,
    working: Mutex<Working>,
    /// Who is at work, in the order they began.
    now: Mutex<Vec<BuildNow>>,
    /// Of the agent that builds each unit, to go back to.
    pub sessions: Mutex<HashMap<String, String>>,
    /// Commits whose checks passed.
    passed: Mutex<HashSet<String>>,
}

/// To the intent's place among the agents at work it is one more of them, which passes it on to whoever works now.
impl Driver for Run {
    fn pid(&self) -> u32 {
        std::process::id()
    }
    fn stop(&self) {
        self.end(End::Stop);
    }
    fn kill(&self) {
        self.end(End::Kill);
    }
}

/// It can be stopped for as long as this lives.
pub struct Reached {
    run: Arc<Run>,
    id: u64,
}
impl Drop for Reached {
    fn drop(&mut self) {
        held(&self.run.working).at.retain(|(id, _)| *id != self.id);
    }
}

impl Run {
    pub fn new(home: PathBuf, i: &IntentView, places: Vec<Place>, branch: String, by: Actor) -> Self {
        Self {
            home,
            project: i.project.clone(),
            name: i.name.clone(),
            by,
            places,
            branch,
            working: Mutex::default(),
            now: Mutex::default(),
            sessions: Mutex::default(),
            passed: Mutex::default(),
        }
    }

    fn end(&self, how: End) {
        let all: Vec<_> = {
            let mut w = held(&self.working);
            w.ending = w.ending.max(Some(how));
            w.at.iter().map(|(_, d)| d.clone()).collect()
        };
        all.iter().for_each(|d| how.tell(&**d));
        work::changed();
    }
    pub fn is_stopping(&self) -> bool {
        held(&self.working).ending.is_some()
    }
    pub fn go(&self) -> Went<()> {
        if self.is_stopping() { Err(Halt::Stopped) } else { Ok(()) }
    }
    /// One that starts while the user stops is stopped too.
    pub fn reach(self: &Arc<Self>, driver: Arc<dyn Driver>) -> Reached {
        static LAST: AtomicU64 = AtomicU64::new(0);
        let id = LAST.fetch_add(1, Ordering::Relaxed);
        let ending = {
            let mut w = held(&self.working);
            w.at.push((id, driver.clone()));
            w.ending
        };
        if let Some(how) = ending {
            how.tell(&*driver);
        }
        Reached { run: self.clone(), id }
    }

    pub fn has_passed(&self, commit: &str) -> bool {
        held(&self.passed).contains(commit)
    }
    pub fn pass(&self, commit: &str) {
        held(&self.passed).insert(commit.into());
    }
    pub fn now(&self) -> Vec<BuildNow> {
        held(&self.now).clone()
    }
    /// What the user confirmed for a repo, by its key.
    pub fn commands_of(&self, repo: &str) -> Commands {
        saved_commands(&self.home, &self.project, repo).unwrap_or_default()
    }

    /// A line of what happens in a unit.
    pub fn log(&self, unit: &str, e: FlowEvent) -> Result<()> {
        let text = cut(&e.text, 4_000).into();
        let unit = unit.into();
        add_flow(&self.home, &self.project, &self.name, &FlowEvent { unit, text, ..e })
    }
    /// What someone at work does now.
    pub fn act(&self, unit: &str, role: BuildRole, tool: &str, text: &str) -> Result<()> {
        let mut now = held(&self.now);
        if let Some(n) = now.iter_mut().find(|n| n.unit == unit && n.role == role) {
            (n.tool, n.doing) = (tool.into(), text.into());
        }
        drop(now);
        work::changed();
        let tool = Some(tool.to_string());
        self.log(
            unit,
            FlowEvent {
                role,
                tool,
                ..event(FlowKind::Tool, text)
            },
        )
    }

    /// The stage as the intent shows it.
    pub fn stage(&self, id: StageId, stage: StageRecord) -> Result<()> {
        change_building(&self.home, &self.project, &self.name, &self.by, |it, _, _| {
            it.stages.insert(id, stage);
            Ok(true)
        })
        .map(drop)
    }
    /// The project's activity: the agents did it, whoever started them.
    pub fn record(&self, kind: &str, unit: Option<&str>, to: Option<&str>) -> Result<()> {
        let title = get_intent(&self.home, &self.project, &self.name)?.title;
        let mut e = json!({ "kind": kind, "ref": {
            "intent": self.name, "title": title, "via": BUILDER, "unit": unit,
        } });
        if let Some(to) = to {
            e["to"] = json!(to);
        }
        activity::log(&self.home, &self.project, e);
        Ok(())
    }
}

pub fn event(kind: FlowKind, text: impl Into<String>) -> FlowEvent {
    FlowEvent {
        kind,
        text: text.into(),
        ..FlowEvent::default()
    }
}
pub fn at_state(state: State, text: impl Into<String>) -> FlowEvent {
    FlowEvent {
        state: Some(state),
        ..event(FlowKind::State, text)
    }
}

// ---------- someone at work ----------

/// What the work is on: a unit's record, or the closing's.
pub trait Job {
    fn key(&self) -> &str;
    fn attempt(&self) -> u32;
    fn runs(&mut self) -> &mut Vec<UnitRun>;
    fn save(&self, r: &Run) -> Result<()>;
}

/// Someone at work, shown while it lasts. `end` says how it went, for the record.
pub struct Shift {
    unit: String,
    role: BuildRole,
    agent: String,
    attempt: u32,
    at: String,
    from: Instant,
    pub tokens: Arc<AtomicU64>,
}
impl Shift {
    pub fn begin(
        r: &Run,
        job: &(impl Job + ?Sized),
        role: BuildRole,
        agent: &str,
        doing: &str,
        repo: Option<&str>,
    ) -> Went<Self> {
        r.go()?;
        let shift = Self {
            unit: job.key().into(),
            role,
            agent: agent.into(),
            attempt: job.attempt(),
            at: now(),
            from: Instant::now(),
            tokens: Arc::default(),
        };
        shift.leave(r);
        held(&r.now).push(BuildNow {
            unit: shift.unit.clone(),
            role,
            agent: shift.agent.clone(),
            since: shift.at.clone(),
            doing: doing.into(),
            tool: String::new(),
        });
        work::changed();
        let began = FlowEvent {
            role,
            attempt: Some(shift.attempt),
            repo: repo.map(Into::into),
            ..event(FlowKind::Begin, doing)
        };
        r.log(&shift.unit, began)?;
        Ok(shift)
    }
    fn leave(&self, r: &Run) {
        held(&r.now).retain(|n| n.unit != self.unit || n.role != self.role);
    }
    pub fn end(self, r: &Run, ok: bool) -> Result<UnitRun> {
        self.leave(r);
        work::changed();
        let seconds = self.from.elapsed().as_secs_f64().round();
        let tokens = Some(self.tokens.load(Ordering::Relaxed)).filter(|n| *n > 0);
        let ended = FlowEvent {
            role: self.role,
            ok: Some(ok),
            seconds: Some(seconds),
            tokens,
            ..event(FlowKind::End, "")
        };
        r.log(&self.unit, ended)?;
        Ok(UnitRun {
            role: self.role,
            agent: self.agent,
            attempt: self.attempt,
            at: self.at,
            seconds: seconds as u64,
            ok,
            tokens,
        })
    }
    /// The end of an agent's, in the record too.
    pub fn keep(self, r: &Run, job: &mut dyn Job, ok: bool) -> Result<()> {
        let ran = self.end(r, ok)?;
        if ran.role != BuildRole::Forge {
            job.runs().push(ran);
        }
        job.save(r)
    }
}
pub fn follow(r: &Arc<Run>, turn: &Turn, limit: Duration) -> TurnEnd {
    let _reached = r.reach(turn.driver.clone());
    let mark = BuildMark {
        pid: std::process::id(),
        at: now(),
        child: Some(turn.driver.pid()),
    };
    // only for what a crash leaves behind
    let _ = set_build_mark(&r.home, &r.project, &r.name, &mark);
    let failed = |why: &str| TurnEnd {
        failure: Some(why.into()),
        lost: false,
    };
    match turn.end.recv_timeout(limit) {
        Ok(end) => end,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            turn.driver.kill();
            let _ = turn.end.recv();
            failed("the agent took too long")
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => failed(""),
    }
}

// ---------- the repo's commands ----------

/// A folder where work is checked: a repo of a unit, or of the whole.
#[derive(Debug, Clone)]
pub struct Bench {
    /// The repo's key, name and own folder.
    pub repo: String,
    pub name: String,
    pub dir: PathBuf,
    pub cwd: PathBuf,
    /// What its preparation left there.
    pub left: Vec<String>,
}

struct Command(checks::Stop);
impl Driver for Command {
    fn pid(&self) -> u32 {
        0
    }
    fn stop(&self) {
        self.0.now();
    }
    fn kill(&self) {
        self.0.now();
    }
}

pub fn command(
    r: &Arc<Run>,
    job: &mut dyn Job,
    at: &mut Bench,
    (name, line): (&str, &str),
    several: bool,
) -> Went<UnitCheck> {
    let repo = several.then(|| at.name.clone());
    let unit = job.key().to_string();
    let shift = Shift::begin(r, job, BuildRole::Forge, "", line, repo.as_deref())?;
    let done = run_in(r, &unit, at, name, line);
    shift.keep(r, job, done.is_ok())?;
    done.map(|c| UnitCheck { repo, ..c })
}
fn run_in(r: &Arc<Run>, unit: &str, at: &mut Bench, name: &str, line: &str) -> Went<UnitCheck> {
    r.act(unit, BuildRole::Forge, "run", line)?;
    let running = checks::run(line, &at.cwd, checks::LIMIT)?;
    let reached = r.reach(Arc::new(Command(running.stop)));
    let ran = running.end.recv().unwrap_or_default();
    drop(reached);
    if name == "prepare" {
        at.left = untracked(&at.cwd)?;
    }
    tidy(&at.cwd, &at.left)?;
    r.go()?;
    let late = if ran.late {
        "\n(it took too long and was ended)"
    } else {
        ""
    };
    Ok(UnitCheck {
        name: name.into(),
        ok: ran.ok,
        seconds: ran.seconds,
        output: (!ran.ok).then(|| trim(&format!("{}{late}", ran.output)).into()),
        repo: None,
    })
}
/// What checks a repo, each with its name.
pub fn lines_of(c: &Commands) -> Vec<(&str, &str)> {
    let test = Some(("test", c.test.as_str())).filter(|(_, line)| !line.is_empty());
    test.into_iter()
        .chain(c.checks.iter().map(|x| (x.as_str(), x.as_str())))
        .collect()
}
pub fn failures_of(r: &Run, checks: &[UnitCheck]) -> String {
    let failed = checks.iter().filter(|c| !c.ok && c.name != "locked");
    let each = failed.map(|c| {
        let place = r.places.iter().find(|p| Some(&p.name) == c.repo.as_ref());
        let place = place.or(r.places.first());
        let line = match place {
            Some(p) if c.name == "test" => r.commands_of(&p.key).test,
            _ => c.name.clone(),
        };
        let repo = c.repo.as_ref().map(|n| format!("   (in {n})")).unwrap_or_default();
        format!("$ {line}{repo}\n{}", c.output.as_deref().unwrap_or_default())
    });
    each.collect::<Vec<_>>().join("\n\n")
}
pub fn findings_text(all: &[&UnitFinding]) -> String {
    let each = all.iter().map(|f| {
        let more = if f.suggestion.is_empty() {
            String::new()
        } else {
            format!("\n  Suggestion: {}", f.suggestion)
        };
        format!("- {}\n  Shown by: {}{more}", f.problem, f.evidence)
    });
    each.collect::<Vec<_>>().join("\n")
}
pub fn tell(text: &str, what: &str) -> String {
    fill(text, &[("what", &what)])
}
