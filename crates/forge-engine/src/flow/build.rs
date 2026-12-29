//! The construction: Forge itself takes each work unit of the approved plan through the same steps, one at a time
//! (`build_unit`), and closes the whole after the last one (`closing`). It starts only by an act of the user, makes the
//! repos the plan asks for (`build_repos`), and goes on until it needs them. Where it is stays in the units' files, in
//! closing.yaml and in git, so what a stop or a crash cut goes on from its last step.
//!
//! What starts it answers at once: the work goes on in a thread of the engine. These calls run git and ask GitHub or GitLab,
//! and what they change in the project's settings waits for its own turn: who calls them does not have the turn.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    thread::JoinHandle,
};

use serde::Serialize;
use serde_json::{Value, json};

use super::{
    agents::{installed_agents, openable},
    build_git::{branch_tip, clear, close_worktree, fork_of, intent_branch, main_of},
    build_repos::*,
    build_run::*,
    build_unit::{Came, Change, build_unit, diff_in, fresh_unit, places_of_unit},
    checks::read as read_commands,
    closing::{self, Next, closing_of},
    intents::{change, change_building, folder_of as folder_name, get_intent, signed},
    live,
    plan::read_repos,
    plan_list::{check_repos, folder_of},
    review_settings,
    turn::{Driver, held},
    types::*,
    units::*,
};
use crate::{
    error::*,
    projects::{activity, settings},
    prompts::{fill, piece},
    system,
    text::{cut, len, trim},
    work,
};

pub use super::build_run::BUILDER;

const PAGE_DIFF_MAX: usize = 400_000;
const ASK_MAX: usize = 4_000;

static RUNS: LazyLock<Mutex<HashMap<Key, Arc<Run>>>> = LazyLock::new(Mutex::default);
/// Between the act of the user and the first agent, or during a merge.
static STARTING: LazyLock<Mutex<HashSet<Key>>> = LazyLock::new(Mutex::default);

fn running(home: &Path, i: &IntentView) -> Option<Arc<Run>> {
    held(&RUNS).get(&key_of(home, &i.project, &i.name)).cloned()
}
fn branch_of(i: &IntentView) -> String {
    let documents = i.spec.as_ref().and_then(|s| s.location.as_ref());
    documents.map_or_else(
        || format!("{}/{}/intent", i.work.unwrap_or_default(), i.name),
        |l| l.at.branch.clone(),
    )
}
fn trees_of(home: &Path, project: &str, name: &str) -> PathBuf {
    home.join("local").join("worktrees").join(project).join(name)
}
/// The name a unit has in its folder and its branch: the intent's own branch is "intent".
fn name_of(key: &str) -> &str {
    if key == "intent" { "intent-unit" } else { key }
}

// ---------- running ----------

fn record_of(r: &Run, i: &IntentView, unit: &PlanUnit) -> Result<UnitRecord> {
    let plan = i.plan.as_ref().map_or(0, |p| p.version);
    let had = read_unit(&r.home, &r.project, &r.name, &unit.key);
    let had = match had {
        Some(had) if had.state == State::Done || had.plan == plan => return Ok(had),
        had => had,
    };
    let places = places_of_unit(r, unit)?;
    let base = r.branch.strip_suffix("/intent").unwrap_or(&r.branch);
    let own = format!("{base}/{}", name_of(&unit.key));
    let is_taken = |branch: &str| {
        let tips = places.iter().map(|p| branch_tip(&p.dir, branch));
        Ok::<_, Error>(tips.collect::<Result<Vec<_>>>()?.iter().any(Option::is_some))
    };
    let (mut branch, mut n) = (own.clone(), 2);
    while is_taken(&branch)? {
        branch = format!("{own}-{n}");
        n += 1;
    }
    if had.is_some() {
        close_trees(&trees_of(&r.home, &r.project, &r.name).join(name_of(&unit.key)))?;
    }
    Ok(fresh_unit(&unit.key, plan, branch, &places))
}
/// The next one whose dependencies are in the intent's branch, in the order of the plan.
fn next_unit(home: &Path, i: &IntentView) -> Option<PlanUnit> {
    let done = |key: &String| is_built(home, &i.project, &i.name, key);
    let units = i.units().into_iter();
    units
        .filter(|u| !done(&u.key))
        .find(|u| u.depends_on.iter().all(done))
        .cloned()
}

/// One unit; false when it stopped, for the user or for good.
fn work_unit(r: &Arc<Run>, i: &IntentView, unit: &PlanUnit) -> Went<bool> {
    let mut u = record_of(r, i, unit)?;
    let root = trees_of(&r.home, &r.project, &r.name).join(name_of(&unit.key));
    let came = build_unit(r, unit, &mut u, root);
    let put = |u: &mut UnitRecord, state: State, text: &str| {
        u.state = state;
        write_unit(&r.home, &r.project, &r.name, u)?;
        r.log(&u.key, at_state(state, text))
    };
    let halt = match came {
        Ok(Came::Done) => {
            put(&mut u, State::Done, "")?;
            r.record("unit.done", Some(&unit.title), None)?;
            return Ok(true);
        }
        Ok(came) => {
            put(&mut u, State::Waiting, "")?;
            let (what, kind) = match came {
                Came::Commands => (WaitingFor::Commands, "unit.commands"),
                _ => (WaitingFor::Unit, "unit.waiting"),
            };
            r.stage(StageId::Construction, StageRecord::waiting(what, now()))?;
            r.record(kind, Some(&unit.title), None)?;
            return Ok(false);
        }
        Err(halt) => halt,
    };
    if matches!(halt, Halt::Stopped) || r.is_stopping() {
        put(&mut u, State::Pending, "")?;
        r.stage(StageId::Construction, StageRecord::new(State::Pending, now()))?;
        return Ok(false);
    }
    let why = match &halt {
        Halt::Blocked(why, _) => *why,
        _ => BlockWhy::Agent,
    };
    let detail = halt.message();
    u.block = Some(Block {
        why,
        detail: detail.clone(),
    });
    put(&mut u, State::Blocked, &detail)?;
    r.stage(StageId::Construction, blocked(&unit.title))?;
    r.record("unit.blocked", Some(&unit.title), None)?;
    Ok(false)
}
fn blocked(why: &str) -> StageRecord {
    StageRecord {
        reason: Some(why.into()),
        ..StageRecord::new(State::Blocked, now())
    }
}
fn work(r: &Arc<Run>) -> Went<()> {
    loop {
        r.go()?;
        let i = get_intent(&r.home, &r.project, &r.name)?;
        if let Some(unit) = next_unit(&r.home, &i) {
            if i.stage.state != State::Running {
                r.stage(StageId::Construction, StageRecord::new(State::Running, now()))?;
            }
            if !work_unit(r, &i, &unit)? {
                return Ok(());
            }
            continue;
        }
        if i.stage.id == StageId::Construction {
            r.stage(StageId::Construction, StageRecord::new(State::Done, now()))?;
            r.record("intent.built", None, Some(&r.branch))?;
        }
        let halt = match closing::close(r) {
            Ok(Next::Fix) => continue,
            Ok(Next::User) => return Ok(()),
            Err(halt) => halt,
        };
        if matches!(halt, Halt::Stopped) || r.is_stopping() {
            r.log(CLOSING, at_state(State::Pending, ""))?;
            r.stage(StageId::Closing, StageRecord::new(State::Pending, now()))?;
            return Ok(());
        }
        let why = halt.message();
        r.log(CLOSING, at_state(State::Blocked, why.as_str()))?;
        let stage = if why.is_empty() {
            StageRecord::new(State::Blocked, now())
        } else {
            blocked(cut(&why, 600))
        };
        r.stage(StageId::Closing, stage)?;
        r.record("closing.blocked", None, None)?;
        return Ok(());
    }
}

// ---------- what the user does ----------

/// One act at a time on an intent, also before there is an agent to say so.
struct Alone(Key);
impl Alone {
    fn take(key: Key) -> Option<Self> {
        let is_free = held(&STARTING).insert(key.clone());
        // made only when it is ours: dropping it lets the place go
        is_free.then(|| Self(key))
    }
}
impl Drop for Alone {
    fn drop(&mut self) {
        held(&STARTING).remove(&self.0);
    }
}

/// The intent as it is, with nobody else acting on it for as long as the other lives.
fn ready(home: &Path, project: &str, name: &str) -> Result<(IntentView, Alone)> {
    let key = key_of(home, project, &folder_name(home, project, name)?);
    let alone = Alone::take(key);
    let i = get_intent(home, project, name)?;
    openable(&i)?;
    if !matches!(i.stage.id, StageId::Construction | StageId::Closing) {
        return invalid("this intent is not at its construction; its work plan has to be approved first");
    }
    if i.stage.state == State::Done {
        return invalid("this intent is already in the main branch");
    }
    match alone.filter(|_| !is_building(home, project, &i.name)) {
        Some(alone) => Ok((i, alone)),
        None => Err(Error::new(Code::Exists, "agents are already building this intent")),
    }
}
fn has_builder() -> bool {
    installed_agents().iter().any(|a| a.id == BUILDER)
}
fn need_builder() -> Result<()> {
    if has_builder() {
        return Ok(());
    }
    invalid("only Claude Code builds for now, and it is not installed on this machine")
}
fn no_problem(repos: &[BuildRepo]) -> Result<()> {
    problem_of(repos).map_or(Ok(()), |p| Err(p.into()))
}
/// The repos of what is already going on: all of them exist.
fn places_now(home: &Path, i: &IntentView) -> Result<Vec<Place>> {
    let repos = places_of(home, i, None)?;
    no_problem(&repos)?;
    if let Some(gone) = repos.iter().find(|r| r.state != RepoState::Ready) {
        return invalid(format!(
            "the repo {} is not ready; start the construction again",
            gone.name
        ));
    }
    repos.iter().map(|r| place_in(home, &i.project, r)).collect()
}

/// It goes on: for as long as this lives, the intent is being built, and the engine does not leave.
struct Going {
    run: Arc<Run>,
    // let go in this order: once the mark is gone, the intent can be started again
    held: Option<live::Held>,
    _work: work::Work,
}
impl Drop for Going {
    fn drop(&mut self) {
        self.held.take();
        let Run {
            home, project, name, ..
        } = &*self.run;
        held(&RUNS).remove(&key_of(home, project, name));
        clear_build_mark(home, project, name);
    }
}

/// Starts the work and answers at once.
fn launch(home: &Path, i: &IntentView, places: Vec<Place>, by: &Actor) -> Result<JoinHandle<()>> {
    let branch = i
        .construction
        .as_ref()
        .map_or_else(|| branch_of(i), |c| c.own.branch.clone());
    let run = Arc::new(Run::new(home.into(), i, places, branch, by.clone()));
    let taken = live::hold_turn(home, &i.project, &i.name, run.clone())?;
    let ends = run.clone();
    held(&RUNS).insert(key_of(home, &i.project, &i.name), run.clone());
    let going = Going {
        run,
        held: Some(taken),
        // the engine leaves: it does not wait for a last word of the agents
        _work: work::begin(move || ends.kill()),
    };
    let mark = BuildMark {
        pid: std::process::id(),
        at: now(),
        child: None,
    };
    set_build_mark(home, &i.project, &i.name, &mark)?;
    let at = if i.stage.id == StageId::Closing {
        StageId::Closing
    } else {
        StageId::Construction
    };
    // before the answer, which already says so
    let first = going.run.stage(at, StageRecord::new(State::Running, now()));
    Ok(system::spawn(move || {
        let r = &going.run;
        let went = first.map_err(Halt::from).and_then(|()| {
            for p in &r.places {
                intent_branch(&p.dir, &r.branch)?;
            }
            work(r)
        });
        let stage = match went {
            Ok(()) => return,
            Err(Halt::Stopped) => StageRecord::new(State::Pending, now()),
            Err(e) => blocked(cut(&e.message(), 600)),
        };
        // nobody is left to tell: the intent shows as stopped
        let _ = r.stage(at, stage);
    }))
}

/// What an act left. `end`: the work that goes on, for who waits for it; none when there is nothing more to do.
pub struct Started {
    pub intent: IntentView,
    pub end: Option<JoinHandle<()>>,
}
impl Started {
    /// Until it stops, for the user or for good.
    pub fn wait(self) {
        if let Some(end) = self.end {
            let _ = end.join();
        }
    }
}
fn started(home: &Path, i: &IntentView, places: Vec<Place>, by: &Actor) -> Result<Started> {
    let end = Some(launch(home, i, places, by)?);
    let intent = get_intent(home, &i.project, &i.name)?;
    Ok(Started { intent, end })
}

/// Starts the construction, or goes on with it after a stop. What runs or is created on the machine is what the user read:
/// an agent can only start what they already confirmed. The input:
/// - `mode`, and `text`: on what is stopped, what the user says to who builds;
/// - `commands`: of the only repo, or of each by its name;
/// - `repos`: those to create, as the user wants them;
/// - `files`: they saw what goes in the first commit of a folder that has files;
/// - `accept`: the closing goes on with what was found.
pub fn start_build(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<Started> {
    let (i, _alone) = ready(home, project, name)?;
    need_builder()?;
    if i.stage.state == State::Waiting && i.stage.waiting_for == Some(WaitingFor::Unit) {
        return invalid("a work unit waits for the user: approve it, or ask for changes");
    }
    let mode = match input.get("mode") {
        Some(v) => pick(v, "the construction mode")?,
        None => i.construction.as_ref().map_or(BuildMode::Auto, |c| c.own.mode),
    };
    let text = asked(&input["text"])?;
    let mut mine = vec!["commands", "repos", "files", "accept"];
    mine.retain(|k| input.get(k).is_some());
    if by.is_agent() && !mine.is_empty() {
        let mine = mine.join(",");
        return invalid(format!(
            "only the user sets this, on the page of the intent or in the terminal: {mine}"
        ));
    }
    clock_again();
    let given = input
        .get("repos")
        .map(|v| chosen(home, &i, read_repos(v, by)?))
        .transpose()?;
    let repos = places_of(home, &i, given.as_deref())?;
    no_problem(&repos)?;
    let commands = commands_for(input.get("commands"), &repos)?;
    need_consent(home, &i, &repos, &commands, input["files"] == true, by)?;
    let places = prepare_repos(home, project, &repos, |repo, what| {
        let made = FlowEvent {
            repo: Some(repo.into()),
            ..event(FlowKind::Repo, what)
        };
        add_flow(home, project, &i.name, &made)?;
        if what == "created" {
            record(home, &i, by, "repo.created", None, Some(repo));
        }
        Ok(())
    })?;
    for (name, c) in &commands {
        if let Some(place) = places.iter().find(|p| p.name == *name) {
            save_commands(home, project, &place.key, c)?;
        }
    }
    go_on(home, &i, &text, &places, input["accept"] == true, by)?;
    let signature = signed(home, by);
    let changed = change(home, project, &i.name, by, |it, _, _| {
        let c = it.construction.get_or_insert_with(|| Construction {
            repo: places[0].key.clone(),
            branch: branch_of(&i),
            who: signature.who,
            stamp: signature.stamp,
            ..Construction::default()
        });
        if given.is_some() {
            c.repos = given;
        }
        c.mode = mode;
        Ok(true)
    })?;
    if i.construction.is_none() {
        record(home, &i, by, "intent.building", None, Some(mode.as_str()));
    }
    started(home, &changed.view, places, by)
}
/// The project's activity, by who did it.
fn record(home: &Path, i: &IntentView, by: &Actor, kind: &str, unit: Option<&str>, to: Option<&str>) {
    let mut e = json!({ "kind": kind, "ref": {
        "intent": i.name, "title": i.title, "via": by.via, "unit": unit,
    } });
    if let Some(to) = to {
        e["to"] = json!(to);
    }
    activity::log(home, &i.project, e);
}

/// Those the user wants, in place of what the plan says of them. One that exists by now keeps only where it is published.
pub fn chosen(home: &Path, i: &IntentView, mut given: Vec<PlanRepo>) -> Result<Vec<PlanRepo>> {
    let settings::Settings { repos: own, folder, .. } = settings::read(home, &i.project)?;
    let known: Vec<String> = own.into_iter().map(|r| r.name).collect();
    let root = folder.as_ref().map(|f| f.path.as_str());
    for r in &mut given {
        if let Some(folder) = folder_of(&r.folder, root) {
            r.folder = folder;
        }
    }
    let names: Vec<String> = given.iter().map(|r| r.name.clone()).collect();
    let mut units: Vec<PlanUnit> = i.units().into_iter().cloned().collect();
    for u in units.iter_mut().filter(|u| u.repos.is_empty()) {
        u.repos.clone_from(&names);
    }
    let is_new = |r: &&PlanRepo| !known.contains(&r.name);
    let new: Vec<PlanRepo> = given.iter().filter(is_new).cloned().collect();
    let wrong = check_repos(&new, &known, &units);
    if wrong.is_empty() {
        Ok(given)
    } else {
        invalid(wrong.join("; "))
    }
}
fn commands_for(given: Option<&Value>, repos: &[BuildRepo]) -> Result<Vec<(String, Commands)>> {
    let Some(given) = given else { return Ok(Vec::new()) };
    let Some(by_repo) = given.as_object() else {
        return invalid("the commands are an object, of one repo or by repo");
    };
    let is_one = |k: &&str| given[*k].is_string() || given[*k].is_array();
    if ["prepare", "test", "checks"].iter().any(is_one) {
        if repos.len() > 1 {
            return invalid("say of which repo these commands are");
        }
        return Ok(vec![(repos[0].name.clone(), read_commands(given)?)]);
    }
    let one = |(name, c): (&String, &Value)| {
        if repos.iter().all(|r| r.name != *name) {
            return invalid(format!("no repo of this plan is \"{name}\""));
        }
        Ok((name.clone(), read_commands(c)?))
    };
    by_repo.iter().map(one).collect()
}
/// The unit that waits for the user.
fn waiting_unit(home: &Path, i: &IntentView) -> Option<UnitRecord> {
    let read = |u: &&PlanUnit| read_unit(home, &i.project, &i.name, &u.key);
    let units = i.units();
    units.iter().filter_map(read).find(|u| u.state == State::Waiting)
}
/// The commands of the repos that a work unit has just started, which it left for the user to confirm.
fn founding_of(home: &Path, i: &IntentView, repo: &str) -> Option<Commands> {
    if i.stage.waiting_for != Some(WaitingFor::Commands) {
        return None;
    }
    waiting_unit(home, i)?.founding?.remove(repo)
}
/// Everything the user has to see before it happens, said before anything is touched.
fn need_consent(
    home: &Path,
    i: &IntentView,
    repos: &[BuildRepo],
    commands: &[(String, Commands)],
    files: bool,
    by: &Actor,
) -> Result<()> {
    let makes = |r: &&BuildRepo| matches!(r.state, RepoState::New | RepoState::Files);
    if by.is_agent() && repos.iter().any(|r| makes(&r)) && asked_repos(i).is_empty() {
        return invalid(
            "the approved plan does not say where the code lives; the user confirms the new repo when they start the construction, on the page of the intent or with `forge construction start`",
        );
    }
    if let Some(full) = repos.iter().find(|r| r.state == RepoState::Files && !files) {
        return invalid(format!(
            "the folder {} already has files, which go in the first commit of the repo {}; the user has to see them and confirm",
            full.path, full.name
        ));
    }
    let is_open = |r: &&BuildRepo| {
        let said = r.confirmed || commands.iter().any(|(name, _)| *name == r.name);
        !said && (!r.empty || founding_of(home, i, &r.name).is_some())
    };
    let open: Vec<&str> = repos.iter().filter(is_open).map(|r| r.name.as_str()).collect();
    if !open.is_empty() {
        return invalid(format!(
            "the user has to confirm the commands that check the work first ({}): on the page of the intent, or with `forge construction start`",
            open.join(", ")
        ));
    }
    Ok(())
}
fn asked_back(text: &str) -> String {
    fill(piece("build/back", "asked"), &[("what", &text)])
}
fn asked_now(text: &str) -> Asked {
    Asked {
        text: text.into(),
        at: now(),
    }
}
/// What was stopped goes on, with what the user says.
fn go_on(home: &Path, i: &IntentView, text: &str, places: &[Place], accept: bool, by: &Actor) -> Result<()> {
    if i.stage.id == StageId::Closing {
        return closing::unblock(home, i, places, text, accept, by);
    }
    let unit = next_unit(home, i).and_then(|u| read_unit(home, &i.project, &i.name, &u.key));
    let Some(mut u) = unit.filter(|u| u.state != State::Done) else {
        return Ok(());
    };
    // the user decided to go on: the count starts again
    if u.state == State::Blocked {
        u.attempt = 1;
    }
    // there was nothing to change, says the user too
    if accept && u.block.as_ref().is_some_and(|b| b.why == BlockWhy::Nothing) {
        u.back = None;
        u.step = if u.parts.iter().any(|p| !p.locked.is_empty()) {
            BuildStep::Checks
        } else {
            BuildStep::Merge
        };
        u.approved.clone_from(&u.head);
    }
    if !text.is_empty() {
        u.asked = Some(asked_now(text));
        u.back = Some(asked_back(text));
        if matches!(u.step, BuildStep::Checks | BuildStep::Review | BuildStep::Merge) {
            u.step = BuildStep::Code;
        }
    }
    write_unit(home, &i.project, &i.name, &u)
}
fn asked(v: &Value) -> Result<String> {
    match v {
        Value::Null => Ok(String::new()),
        Value::String(s) if len(s) <= ASK_MAX => Ok(trim(s).into()),
        _ => invalid(format!("the text takes up to {ASK_MAX} characters")),
    }
}

/// The user read the change of a unit: it goes in, or back to who builds with what they ask for. The input: `unit`,
/// `verdict`, `comment` and `head`, the commits they read, so that another one is never approved by accident.
pub fn decide_unit(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<Started> {
    let (i, _alone) = ready(home, project, name)?;
    need_builder()?;
    let approved = match &input["verdict"] {
        Value::Null => true,
        v if *v == "approved" => true,
        v if *v == "changes" => false,
        _ => return invalid("the verdict on the work unit is one of: approved, changes"),
    };
    let comment = asked(&input["comment"])?;
    if !approved && comment.is_empty() {
        return invalid("say what to change: the comment is required");
    }
    let waits = i.stage.waiting_for == Some(WaitingFor::Unit);
    let waiting = waiting_unit(home, &i).filter(|_| waits);
    let is_it = |u: &UnitRecord| input.get("unit").is_none_or(|k| *k == u.key.as_str());
    let Some(mut u) = waiting.filter(is_it) else {
        return invalid("that work unit is not waiting for a decision");
    };
    let head = u.head.clone().unwrap_or_default();
    if input["head"] != head.as_str() {
        return Err(Error::new(
            Code::Stale,
            format!("the work unit is at the commit {head}; read its change again"),
        ));
    }
    clock_again();
    let places = places_now(home, &i)?;
    let is_unset =
        |p: &Place| saved_commands(home, project, &p.key).is_none() && u.parts.iter().any(|x| x.repo == p.key);
    if places.iter().any(is_unset) {
        return invalid("the commands that check the work are not set on this machine");
    }
    if approved {
        u.approved = Some(head.clone());
    } else {
        u.step = BuildStep::Code;
        u.attempt = 1;
        u.state = State::Changes;
        u.asked = Some(asked_now(&comment));
        u.back = Some(asked_back(&comment));
    }
    write_unit(home, project, &i.name, &u)?;
    let (verdict, word, kind) = if approved {
        (Verdict::Approved, "approved", "unit.approved")
    } else {
        (Verdict::Changes, "changes", "unit.changes")
    };
    let decided = FlowEvent {
        unit: u.key.clone(),
        ok: Some(approved),
        ..event(FlowKind::Decision, word)
    };
    add_flow(home, project, &i.name, &decided)?;
    let signature = signed(home, by);
    let changed = change(home, project, &i.name, by, |it, _, _| {
        let decision = it.decide(&signature, What::Unit, verdict);
        decision.unit = Some(u.key.clone());
        decision.comment = Some(comment).filter(|c| !c.is_empty());
        decision.commit = Some(head);
        Ok(true)
    })?;
    let title = i.units().into_iter().find(|x| x.key == u.key).map(|x| x.title.as_str());
    record(home, &i, by, kind, title, None);
    started(home, &changed.view, places, by)
}

/// The user tried the whole, criterion by criterion. What is wrong is corrected at once; all right, it can be merged.
pub fn evaluate_build(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<Started> {
    let (i, _alone) = ready(home, project, name)?;
    clock_again();
    let places = places_now(home, &i)?;
    let next = closing::evaluate(home, &i, &places, input, by)?;
    let intent = get_intent(home, project, &i.name)?;
    if next == Next::User {
        return Ok(Started { intent, end: None });
    }
    need_builder()?;
    started(home, &intent, places, by)
}
/// `modes`: by repo, how it goes to the main branch; `push`: also to the remote, after a merge here.
pub fn merge_build(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let (i, _alone) = ready(home, project, name)?;
    clock_again();
    let places = places_now(home, &i)?;
    let branch = i.construction.as_ref().map_or("", |c| &c.own.branch);
    closing::merge_all(home, &i, &places, branch, input, by)?;
    get_intent(home, project, &i.name)
}
/// Merged there by someone else: asked of GitHub or GitLab when the user looks.
pub fn refresh_build(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let i = get_intent(home, project, name)?;
    let waits = |i: &IntentView| i.stage.id == StageId::Closing && i.stage.waiting_for == Some(WaitingFor::Merge);
    if !waits(&i) {
        return Ok(i);
    }
    let Some(_alone) = Alone::take(key_of(home, project, &i.name)) else {
        return Ok(i);
    };
    // as it is now that nobody else acts on it
    let i = get_intent(home, project, name)?;
    if !waits(&i) {
        return Ok(i);
    }
    clock_again();
    closing::refresh(home, &i, &places_now(home, &i)?, by)?;
    get_intent(home, project, &i.name)
}

/// Also while it runs: it holds from the next unit to finish.
pub fn set_build_mode(home: &Path, project: &str, name: &str, mode: &Value, by: &Actor) -> Result<IntentView> {
    let to: BuildMode = pick(mode, "the construction mode")?;
    let changed = change_building(home, project, name, by, |it, _, _| match &mut it.construction {
        None => invalid("the construction has not started"),
        Some(c) if c.mode == to => Ok(false),
        Some(c) => {
            c.mode = to;
            Ok(true)
        }
    })?;
    Ok(changed.view)
}

/// Asks the agents to stop, and ends them after a moment. What was done stays.
pub fn stop_build(home: &Path, project: &str, name: &str) -> Result<IntentView> {
    let i = get_intent(home, project, name)?;
    if running(home, &i).is_some() {
        live::stop_live(home, project, &i.name)?;
    }
    Ok(i)
}

/// The folders of the units, when the intent is deleted: what was committed stays in their branches.
pub fn close_build(home: &Path, project: &str, name: &str) -> Result<()> {
    close_trees(&trees_of(home, project, name))
}
pub(crate) fn close_trees(root: &Path) -> Result<()> {
    for path in worktrees_in(root) {
        if let Some(dir) = main_of(&path)? {
            close_worktree(&dir, &path)?;
        }
    }
    clear(root)
}

// ---------- what the app shows ----------

/// `given`: the repos to create as the user is choosing them (`chosen`), before they start; nothing is made.
pub fn build_view(home: &Path, project: &str, name: &str, given: Option<&[PlanRepo]>) -> Result<BuildView> {
    let i = get_intent(home, project, name)?;
    let Some(plan) = &i.plan else {
        return invalid("this intent has no work plan yet");
    };
    let r = running(home, &i);
    let find = || {
        if !system::has_program("git") {
            let what = "the construction needs git, which is not installed here";
            return Err(NoPlace::new("no-git", what));
        }
        places_of(home, &i, given)
    };
    let (mut repos, mut problem) = match find() {
        Ok(repos) => {
            let problem = problem_of(&repos);
            (repos, problem)
        }
        Err(problem) => (Vec::new(), Some(problem)),
    };
    if problem.is_none() && !has_builder() {
        let what = "only Claude Code builds for now, and it is not installed here";
        problem = Some(NoPlace::new("no-builder", what));
    }
    // a repo that starts here: its commands are what the first work unit left, for the user to confirm
    let mut commands_for = Vec::new();
    for x in repos.iter_mut().filter(|x| !x.confirmed) {
        let founding = founding_of(home, &i, &x.name);
        if founding.is_some() || !x.empty {
            commands_for.push(x.name.clone());
        }
        if let Some(c) = founding {
            x.commands = c;
        }
    }
    let known = settings::read(home, project)?.repos;
    let is_known = |x: &BuildRepo| known.iter().any(|k| Some(&k.key) == x.key.as_ref());
    let places = if i.construction.is_some() && repos.iter().all(|x| x.state == RepoState::Ready && is_known(x)) {
        let places = repos.iter().map(|x| place_in(home, project, x));
        places.collect::<Result<Vec<_>>>()?
    } else {
        Vec::new()
    };
    let units = i.units().into_iter().enumerate().map(|(n, unit)| UnitView {
        record: read_unit(home, project, &i.name, &unit.key),
        unit: unit.clone(),
        fix: n >= plan.units.len(),
    });
    Ok(BuildView {
        units: units.collect(),
        repos,
        problem: problem.map(Into::into),
        commands_for,
        branch: i
            .construction
            .as_ref()
            .map_or_else(|| branch_of(&i), |c| c.own.branch.clone()),
        review: review_settings::of_project(home, project).code,
        running: is_building(home, project, &i.name),
        stopping: r.as_ref().is_some_and(|r| r.is_stopping()),
        now: r.map(|r| r.now()).unwrap_or_default(),
        closing: closing::view(home, &i, &places)?,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Diff {
    pub head: String,
    pub text: String,
    pub cut: bool,
}
/// The change of a unit, or of everything built so far.
pub fn build_diff(home: &Path, project: &str, name: &str, unit: Option<&str>) -> Result<Diff> {
    let i = get_intent(home, project, name)?;
    let Some(construction) = &i.construction else {
        return invalid("the construction has not started");
    };
    let places = places_now(home, &i)?;
    let mut all: Vec<Change> = Vec::new();
    let head;
    if let Some(key) = unit {
        let u = read_unit(home, project, &i.name, key);
        let Some((u, its)) = u.and_then(|u| Some((u.clone(), u.head?))) else {
            return not_found("this work unit has no change yet");
        };
        for p in u.parts {
            let Some(from) = p.base else {
                return not_found("this work unit has no change yet");
            };
            let at = places.iter().find(|x| x.key == p.repo).unwrap_or(&places[0]);
            all.push(Change {
                dir: &at.dir,
                name: &at.name,
                to: p.head.unwrap_or_else(|| from.clone()),
                from,
            });
        }
        head = its;
    } else {
        let branch = &construction.own.branch;
        let c = closing_of(home, &i);
        for p in &places {
            let Some(to) = branch_tip(&p.dir, branch)? else {
                return not_found(format!("the branch {branch} is not on this machine"));
            };
            // merged, the main branch has it: there would be nothing to compare with
            let c = c
                .as_ref()
                .filter(|c| c.heads.get(&p.key).is_some_and(|h| *h == to.as_str()));
            let kept = c.and_then(|c| c.forks.as_ref()?.get(&p.key)?.as_str());
            let from = kept.map_or_else(|| fork_of(&p.dir, &to), |f| Ok(f.into()))?;
            all.push(Change {
                dir: &p.dir,
                name: &p.name,
                from,
                to,
            });
        }
        head = all.iter().map(|x| x.to.as_str()).collect::<Vec<_>>().join("+");
    }
    let (text, cut) = diff_in(&all, PAGE_DIFF_MAX)?;
    Ok(Diff { head, text, cut })
}
