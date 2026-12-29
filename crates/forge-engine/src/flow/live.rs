//! An agent working inside Forge: the engine runs the user's own program, unmodified and with the user's own sign-in, in
//! its structured mode, and the app draws the conversation. Forge never reads the agent's credentials. Each program has
//! its driver (`turn_*.rs`); what is common to them is here.
//!
//! A review by another agent (`review_run.rs`) is a turn too: Stop, the queue and the limit hold for it, and what it finds
//! goes to the agent of the conversation, which deals with it before the user reads the document.
//!
//! One process for each turn, always resuming the same session: nothing stays running between turns, and an engine that
//! ends loses at most the turn in progress. The turns that follow one another on an intent have one place among those at
//! work, and one thread: only that thread writes the conversation. `TURNS` is held for a moment only, and never while a
//! file is read, a driver called or a watcher told.

mod kept;
mod watch;

use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        Arc, LazyLock, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use serde_json::Value;

pub use kept::{At, Said, Saved, TERMINAL};
use watch::{Change, tell};
pub use watch::{LiveEvent, Watching, watch};

use super::{
    agents::{self, choose_agent, folder_of, message_for, openable},
    intents::get_intent,
    review_run,
    reviews::{clear_mark, left_reviews, open_findings, set_mark},
    terminal,
    turn::{Driver, NewItem, PAGE_SERVER, Turn, TurnEnd, TurnEvent, TurnInput, held},
    types::*,
};
use crate::{
    clock,
    error::*,
    llm::agent::start_of,
    mcp,
    projects::settings::{self, expand},
    prompts::{fill, piece},
    system,
    text::{cut, len, trim},
    work::{self, Work},
};

/// At once, across projects: plan limits assume one person's use.
const MAX_TURNS: usize = 3;
const MESSAGE_MAX: usize = 20_000;
/// Until one that was asked to stop is ended.
const STOP: Duration = Duration::from_secs(3);
/// Between two tellings of what it is saying.
const PARTIAL: Duration = Duration::from_millis(80);

/// What every turn may use, besides reading the project's implementation folders.
const FORGE_TOOLS: [&str; 22] = [
    "list_projects",
    "get_project",
    "list_tasks",
    "get_task",
    "get_activity",
    "list_notes",
    "read_note",
    "search_notes",
    "list_intents",
    "get_intent",
    "next_step",
    "propose_profile",
    "ask_questions",
    "record_fact",
    "close_interview",
    "propose_split",
    "submit_prd",
    "read_prd",
    "submit_spec",
    "read_spec",
    "propose_plan",
    "answer_findings",
];
/// Only in a turn the user started by writing: an agent going on by itself cannot answer or approve in their place.
const USER_TOOLS: [&str; 7] = [
    "record_decision",
    "answer_questions",
    "set_intent_relations",
    "create_intent",
    "create_task",
    "add_comment",
    "create_note",
];
/// Forge's own, for an agent that does not list, search or read files by itself.
pub(super) fn file_tools(agent: &str) -> &'static [&'static str] {
    match agent {
        "antigravity" => &["list_files", "search_files"],
        "codex" => &["list_files", "search_files", "read_file"],
        _ => &[],
    }
}

// ---------- the turns at work ----------

/// One intent's place among the agents at work, from the first turn to the last of those that follow by themselves.
#[derive(Default)]
struct Place {
    /// Of this place, and no later one of the same intent.
    id: u64,
    /// Whose turn of the conversation it is; none in a review and in a construction.
    agent: Option<String>,
    /// None only while it starts.
    driver: Option<Arc<dyn Driver>>,
    partial: String,
    activity: Option<LiveItem>,
    stopping: bool,
    queue: Vec<String>,
    /// The engine is ending: the turn stays as it is, to go on later.
    cut: bool,
    /// The user decided something meanwhile: go on when this turn ends.
    again: bool,
    review: Option<LiveReview>,
}
static TURNS: LazyLock<Mutex<BTreeMap<At, Place>>> = LazyLock::new(Mutex::default);

fn turns() -> MutexGuard<'static, BTreeMap<At, Place>> {
    held(&TURNS)
}

/// The place of an intent, held; dropping it lets it go, and the engine may leave.
struct Slot {
    at: At,
    id: u64,
    _work: Work,
}
enum Taken {
    Here,
    Full,
}
impl From<Taken> for Error {
    fn from(taken: Taken) -> Self {
        match taken {
            Taken::Here => Error::new(Code::Exists, "an agent is working on this intent; stop it first"),
            Taken::Full => Error::new(
                Code::Invalid,
                format!("{MAX_TURNS} agents are already working; wait for one or stop it"),
            ),
        }
    }
}
impl Slot {
    fn take(at: At, place: Place) -> std::result::Result<Self, Taken> {
        static LAST: AtomicU64 = AtomicU64::new(1);
        let id = LAST.fetch_add(1, Ordering::Relaxed);
        {
            let mut turns = turns();
            if turns.contains_key(&at) {
                return Err(Taken::Here);
            }
            if turns.len() >= MAX_TURNS {
                return Err(Taken::Full);
            }
            turns.insert(at.clone(), Place { id, ..place });
        }
        let its = at.clone();
        // it may be told to stop between two turns: the next one sees it
        let _work = work::begin(move || {
            let driver = with(&its, id, |p| {
                p.cut = true;
                p.driver.clone()
            });
            if let Some(driver) = driver.flatten() {
                driver.kill();
            }
        });
        Ok(Self { at, id, _work })
    }
    fn with<T>(&self, f: impl FnOnce(&mut Place) -> T) -> Option<T> {
        with(&self.at, self.id, f)
    }
    /// The driver of what starts now; what was asked while there was none is done now.
    fn drive(&self, driver: &Arc<dyn Driver>) {
        let asked = self.with(|p| {
            p.driver = Some(driver.clone());
            (p.stopping, p.cut)
        });
        match asked {
            Some((_, true)) => driver.kill(),
            Some((true, _)) => ask_to_stop(driver),
            _ => {}
        }
    }
    /// The same place, for the turn that follows.
    fn renew(p: &mut Place, agent: Option<String>, review: Option<LiveReview>) {
        *p = Place {
            id: p.id,
            agent,
            review,
            cut: p.cut,
            ..Place::default()
        };
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        let gone = {
            let mut turns = turns();
            let ours = turns.get(&self.at).is_some_and(|p| p.id == self.id);
            ours.then(|| turns.remove(&self.at))
        };
        drop(gone);
        show(&self.at);
    }
}
fn with<T>(at: &At, id: u64, f: impl FnOnce(&mut Place) -> T) -> Option<T> {
    turns().get_mut(at).filter(|p| p.id == id).map(f)
}

/// As Esc does in its terminal; after a moment, ends it.
fn ask_to_stop(driver: &Arc<dyn Driver>) {
    driver.stop();
    let driver = driver.clone();
    system::spawn(move || {
        std::thread::sleep(STOP);
        driver.kill();
    });
}

/// Who follows this intent looks again, and so does whoever shows which ones have an agent at work.
pub(super) fn show(at: &At) {
    tell(at, Change::View);
    work::changed();
}

/// The construction takes the intent's place among the agents at work: Stop, the limit and the end of the engine hold for
/// it, and no conversation runs beside it. Dropping this lets the place go.
pub struct Held(#[allow(dead_code)] Slot);

pub fn hold_turn(home: &Path, project: &str, folder: &str, driver: Arc<dyn Driver>) -> Result<Held> {
    let place = Place {
        driver: Some(driver),
        ..Place::default()
    };
    let slot = Slot::take(At::new(home, project, folder), place)?;
    show(&slot.at);
    Ok(Held(slot))
}

// ---------- how it is ----------

pub fn live_view(home: &Path, project: &str, name: &str) -> Result<LiveView> {
    let i = get_intent(home, project, name)?;
    let at = At::of(home, &i);
    let saved = at.saved();
    let mut view = LiveView {
        chosen: at.chosen(),
        terminal: terminal::terminal_of(&at),
        can_terminal: terminal::can_terminal(),
        state: match &saved {
            // it says running and nothing runs: the engine ended in the middle
            Some(s) if s.state == LiveState::Running => LiveState::Interrupted,
            // chosen, and not started yet
            Some(s) if s.state == LiveState::Idle && s.ended.is_none() => LiveState::None,
            Some(s) => s.state,
            None => LiveState::None,
        },
        ..LiveView::default()
    };
    if let Some(s) = saved {
        view.agent = Some(s.agent);
        view.usage = s.usage;
        view.api_key = s.api_key == Some(true);
    }
    if let Some(p) = turns().get(&at) {
        view.state = if p.stopping {
            LiveState::Stopping
        } else {
            LiveState::Running
        };
        view.activity.clone_from(&p.activity);
        view.queued.clone_from(&p.queue);
        view.review.clone_from(&p.review);
        return Ok(view);
    }
    let now = clock::now().timestamp().as_millisecond();
    view.busy_elsewhere = i.stage.state == State::Running && !i.is_stalled(now) && at.elsewhere(&i);
    Ok(view)
}
/// The conversation so far.
pub fn live_items(home: &Path, project: &str, name: &str) -> Vec<LiveItem> {
    At::new(home, project, name).items()
}
/// What it is saying now.
fn partial(at: &At) -> String {
    turns().get(at).map(|p| p.partial.clone()).unwrap_or_default()
}
pub fn saved_run(home: &Path, project: &str, name: &str) -> Option<Saved> {
    At::new(home, project, name).saved()
}
/// The agent asking is the one that works inside Forge now, and not one in a terminal.
pub fn in_page(home: &Path, i: &IntentView, via: &str) -> bool {
    let turns = turns();
    turns
        .get(&At::of(home, i))
        .is_some_and(|p| p.agent.as_deref() == Some(via))
}
pub fn talk_before(home: &Path, i: &IntentView, via: &str) -> Vec<Said> {
    At::of(home, i).talk_before(via)
}
fn is_at_work(at: &At) -> bool {
    turns().contains_key(at)
}
/// Two on the same session would write over each other.
pub(super) fn need_rest(home: &Path, i: &IntentView) -> Result<()> {
    if is_at_work(&At::of(home, i)) {
        return invalid("the agent is working on this intent inside Forge; stop it first");
    }
    Ok(())
}

// ---------- which agent goes on with an intent ----------

pub fn chosen_for(home: &Path, project: &str, name: &str) -> Option<String> {
    At::new(home, project, name).chosen()
}
pub(super) fn keep_choice(at: &At, id: &str) -> Result<()> {
    at.choose(id)?;
    show(at);
    Ok(())
}

/// The user changes the agent of an intent, at any point: the next one goes on from the recorded state. One that was
/// working stops. It starts nothing by itself.
pub fn choose_for(home: &Path, project: &str, name: &str, choice: &Value) -> Result<LiveView> {
    let i = get_intent(home, project, name)?;
    openable(&i)?;
    let choice = choice.as_str().unwrap_or_default();
    let Some(agent) = mcp::find(&choice.replacen(TERMINAL, "", 1)).filter(|a| a.is_here()) else {
        return invalid("that agent is not installed here");
    };
    let at = At::of(home, &i);
    let inside = agent.inside && choice == agent.id;
    let (working, saved) = (is_at_work(&at), at.saved());
    let same = saved.as_ref().is_some_and(|s| s.agent == agent.id);
    if working && !(inside && same) {
        stop_live(home, project, &i.name)?;
    }
    terminal::end_terminal_of(home, project, &i.name);
    at.choose(choice)?;
    if inside && !working {
        // what a terminal did until now is known: from here on it is this one's turn
        let state = match &saved {
            None => LiveState::Idle,
            Some(s) if s.state == LiveState::Running => LiveState::Interrupted,
            Some(s) => s.state,
        };
        let before = saved.unwrap_or_default();
        before.end_left();
        at.save(&Saved {
            agent: agent.id.into(),
            session: before.session.clone().filter(|_| same),
            state,
            seen: at.seen(&i),
            ..before
        })?;
    }
    show(&at);
    live_view(home, project, &i.name)
}

/// This one, when it works inside Forge and is installed.
fn inside_of(chosen: Option<&str>) -> Option<&'static str> {
    let agent = mcp::find(chosen?)?;
    (agent.inside && agent.is_here()).then_some(agent.id)
}
/// The last one used on the project when it runs here, else the first that does.
fn inside_agent(home: &Path, project: &str) -> Option<&'static str> {
    let last = mcp::last_for(home, project).filter(|a| a.inside);
    let first = || mcp::AGENTS.iter().find(|a| a.inside && a.is_here());
    last.or_else(first).map(|a| a.id)
}

// ---------- one turn ----------

/// The version each document was at when the agent took it: one sent since then may have a review to come.
type Since = [i64; 2];
fn versions_of(i: &IntentView) -> Since {
    [DocKind::Prd, DocKind::Spec].map(|k| i.doc(k).map_or(0, |d| d.version))
}

struct Go {
    agent: String,
    /// What the user wrote.
    text: Option<String>,
    by_user: bool,
    since: Since,
    /// What the review found in it.
    answering: Option<DocKind>,
    /// Once more, in a new session.
    fresh: bool,
}
impl Go {
    fn new(i: &IntentView, agent: &str, text: Option<String>, by_user: bool) -> Self {
        Self {
            agent: agent.into(),
            text,
            by_user,
            since: versions_of(i),
            answering: None,
            fresh: false,
        }
    }
    fn review(&self) -> Option<LiveReview> {
        let (agent, phase) = (self.agent.clone(), ReviewState::Answering);
        self.answering.map(|doc| LiveReview { doc, agent, phase })
    }
    /// What the agent is told.
    fn message(&self, i: &IntentView, resumes: bool) -> String {
        let place: [(&str, &dyn std::fmt::Display); 2] = [("intent", &i.name), ("project", &i.project)];
        let step = fill(piece("agents/resume", "go-on"), &place);
        let wrote = match &self.text {
            Some(text) => format!("\n\n{}", fill(piece("agents/start", "also-wrote"), &[("text", text)])),
            None => String::new(),
        };
        let told = |name| fill(piece("agents/resume", name), &[("go_on", &step)]);
        match &self.text {
            _ if !resumes => {
                let server = if self.agent == "claude-code" {
                    "forge"
                } else {
                    PAGE_SERVER
                };
                format!("{}{wrote}", message_for(i, server))
            }
            _ if self.answering.is_some() => format!("{}{wrote}", told("reviewed")),
            Some(text) => text.clone(),
            None if self.by_user => step,
            None => told("decided"),
        }
    }
}

/// A turn that started, as the thread that follows it has it.
struct Started {
    go: Go,
    saved: Saved,
    heard: mpsc::Receiver<Heard>,
}
enum Heard {
    Event(TurnEvent),
    End(TurnEnd),
}
/// What comes after a turn.
enum Next {
    Turn(Go),
    Review(DocKind),
    Nothing,
}

impl Slot {
    fn note(&self, text: &str, detail: Option<String>) -> Result<()> {
        let kind = "note".into();
        let (text, tool) = (text.into(), None);
        self.add(NewItem {
            kind,
            text,
            tool,
            detail,
        })
        .map(drop)
    }
    fn add(&self, item: NewItem) -> Result<LiveItem> {
        let item = self.at.add(item)?;
        tell(&self.at, Change::Item(item.clone()));
        Ok(item)
    }

    /// Starts the agent's program on what there is to do.
    fn start(&self, i: &IntentView, go: Go) -> Result<Started> {
        let at = &self.at;
        let before = at.saved().unwrap_or_default();
        let same = before.agent == go.agent;
        let session = before.session.clone().filter(|s| same && !go.fresh && !s.is_empty());
        before.end_left();
        if let Some(text) = go.text.as_ref().filter(|_| !go.fresh) {
            let kind = "user".into();
            let text = text.clone();
            self.add(NewItem {
                kind,
                text,
                ..NewItem::default()
            })?;
        }
        let cwd = folder_of(&at.home, &at.project)?;
        let mut tools = FORGE_TOOLS.to_vec();
        if go.by_user {
            tools.extend(USER_TOOLS);
        }
        tools.extend(file_tools(&go.agent));
        let denied: &[&str] = if go.by_user { &[] } else { &USER_TOOLS };
        let input = TurnInput {
            home: at.home.clone(),
            project: at.project.clone(),
            folders: other_folders(&at.home, &at.project, &cwd)?,
            cwd,
            message: go.message(i, session.is_some()),
            session: session.clone(),
            tools: tools.into_iter().map(String::from).collect(),
            denied: denied.iter().map(ToString::to_string).collect(),
            ..TurnInput::default()
        };
        let (hear, heard) = mpsc::channel();
        let events = hear.clone();
        let on = Arc::new(move |e| drop(events.send(Heard::Event(e))));
        let Turn { driver, end } = start_of(&go.agent)(&input, on)?;
        system::spawn(move || hear.send(Heard::End(end.recv().unwrap_or_default())));
        let saved = Saved {
            // how the other one was paid for says nothing of this one
            usage: before.usage.filter(|_| same),
            api_key: before.api_key.filter(|_| same),
            agent: go.agent.clone(),
            session,
            state: LiveState::Running,
            ended: before.ended,
            pid: Some(driver.pid()),
            server: Some(std::process::id()),
            seen: at.seen(i),
        };
        self.drive(&driver);
        let kept = at.save(&saved).and_then(|()| match go.answering {
            Some(doc) => self.mark_answering(i, doc, &go.agent),
            None => Ok(()),
        });
        if let Err(e) = kept {
            driver.kill();
            return Err(e);
        }
        show(at);
        Ok(Started { go, saved, heard })
    }
    fn mark_answering(&self, i: &IntentView, doc: DocKind, agent: &str) -> Result<()> {
        let mark = super::reviews::Mark {
            doc,
            version: i.doc(doc).map_or(0, |d| d.version),
            state: ReviewState::Answering,
            agent: agent.into(),
            at: clock::iso_utc(clock::now().timestamp()),
            pid: std::process::id(),
            ..Default::default()
        };
        set_mark(&self.at.home, &self.at.project, &self.at.name, &mark)
    }

    /// Follows the turn to its end: what it says is kept and told.
    fn listen(&self, saved: &mut Saved, heard: &mpsc::Receiver<Heard>) -> Result<TurnEnd> {
        let at = &self.at;
        let mut told: Option<Instant> = None;
        // when what it is saying is told next
        let mut later: Option<Instant> = None;
        loop {
            let event = match later {
                None => heard.recv().ok(),
                Some(when) => match heard.recv_timeout(when.saturating_duration_since(Instant::now())) {
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        (told, later) = (Some(Instant::now()), None);
                        tell(at, Change::Partial(partial(at)));
                        continue;
                    }
                    event => event.ok(),
                },
            };
            match event {
                None => return Ok(TurnEnd::default()),
                Some(Heard::End(end)) => return Ok(end),
                Some(Heard::Event(TurnEvent::Session(id))) => {
                    if saved.session.as_ref() != Some(&id) {
                        saved.session = Some(id);
                        at.save(saved)?;
                    }
                }
                Some(Heard::Event(TurnEvent::ApiKey(yes))) => {
                    saved.api_key = Some(yes);
                    at.save(saved)?;
                }
                Some(Heard::Event(TurnEvent::Usage(usage))) => saved.usage = Some(usage),
                Some(Heard::Event(TurnEvent::Tokens(_))) => {}
                Some(Heard::Event(TurnEvent::Partial(said))) => {
                    self.with(|p| p.partial.clone_from(&said));
                    let next = told.map(|t| t + PARTIAL).filter(|next| *next > Instant::now());
                    if next.is_some() {
                        later = next;
                    } else {
                        (told, later) = (Some(Instant::now()), None);
                        tell(at, Change::Partial(said));
                    }
                }
                Some(Heard::Event(TurnEvent::Item(item))) => {
                    let says = item.kind == "text";
                    let item = self.add(item)?;
                    if says {
                        later = None;
                        self.with(|p| p.partial.clear());
                        tell(at, Change::Partial(String::new()));
                    } else {
                        self.with(|p| p.activity = Some(item));
                        tell(at, Change::View);
                    }
                }
            }
        }
    }

    /// The turn to its end, and what comes after it.
    fn finish(&self, turn: Started) -> Result<Next> {
        let At { home, project, name } = &self.at;
        let Started { go, mut saved, heard } = turn;
        let end = self.listen(&mut saved, &heard);
        if go.answering.is_some() {
            clear_mark(home, project, name);
        }
        let end = end.inspect_err(|_| {
            if let Some(driver) = self.with(|p| p.driver.take()).flatten() {
                driver.kill();
            }
        });
        let (stopping, cut_short) = self.with(|p| (p.stopping, p.cut)).unwrap_or_default();
        if cut_short {
            return Ok(Next::Nothing);
        }
        let ended = end.and_then(|end| Ok((end, get_intent(home, project, name)?)));
        let (end, now) = match ended {
            Ok(ended) => ended,
            Err(e) => {
                self.at.save(&saved.over(LiveState::Failed))?;
                return Err(e);
            }
        };
        // the agent no longer has that session: once more from the start, since the next step rebuilds the context
        if end.lost && !stopping {
            let (session, state) = (None, LiveState::Failed);
            self.at.save(&Saved {
                session,
                state,
                ..saved
            })?;
            self.with(|p| (p.driver, p.activity, p.partial) = (None, None, String::new()));
            return Ok(Next::Turn(Go { fresh: true, ..go }));
        }
        saved = saved.over(match &end.failure {
            _ if stopping => LiveState::Stopped,
            Some(_) => LiveState::Failed,
            None => LiveState::Idle,
        });
        saved.seen = self.at.seen(&now);
        self.at.save(&saved)?;
        match end.failure {
            _ if stopping => self.note("stopped", None)?,
            Some(why) => self.note("failed", Some(cut(&why, 600).into()))?,
            None => {}
        }
        let idle = saved.state == LiveState::Idle;
        let versions = versions_of(&now);
        let sent = [DocKind::Prd, DocKind::Spec].into_iter().zip(versions).zip(go.since);
        let sent = sent
            .filter(|((k, version), since)| {
                version != since && now.doc(*k).is_some_and(|d| d.review.state == ReviewState::Due)
            })
            .map(|((k, _), _)| k)
            .next();
        // what the user wrote while it worked, then the review of what it sent, then what they decided
        Ok(self.next(|p| {
            if now.status != Status::Active {
                Next::Nothing
            } else if !p.queue.is_empty() {
                let next = Go::new(&now, &go.agent, Some(p.queue.join("\n\n")), true);
                Next::Turn(Go {
                    since: go.since,
                    ..next
                })
            } else if let Some(kind) = sent.filter(|_| idle && !p.stopping) {
                Next::Review(kind)
            } else if p.again && idle && to_do(&now) {
                Next::Turn(Go::new(&now, &go.agent, None, false))
            } else {
                Next::Nothing
            }
        }))
    }

    /// What was to follow the last turn did not start.
    fn failed(&self) {
        if let Some(s) = self.at.saved() {
            let _ = self.at.save(&s.over(LiveState::Failed));
        }
    }

    /// Decides what comes next and takes it in one go: what the user writes from then on is for that one. With nothing to
    /// come the place is let go at once, and a message starts a turn.
    fn next(&self, decide: impl FnOnce(&Place) -> Next) -> Next {
        let mut turns = turns();
        let Some(p) = turns.get_mut(&self.at).filter(|p| p.id == self.id) else {
            return Next::Nothing;
        };
        let next = if p.cut { Next::Nothing } else { decide(p) };
        match &next {
            Next::Nothing => drop(turns.remove(&self.at)),
            Next::Turn(go) => Self::renew(p, Some(go.agent.clone()), go.review()),
            Next::Review(_) => {
                // the queue is empty; a decision of the user still waits for the end
                let again = p.again;
                Self::renew(p, None, None);
                p.again = again;
            }
        }
        next
    }

    // ---------- a review ----------

    /// Checks that the document can be reviewed, and marks it.
    fn prepare(&self, kind: DocKind) -> Result<review_run::Prepared> {
        let At { home, project, name } = &self.at;
        let review = review_run::prepare_review(home, project, name, kind, None)?;
        let (doc, agent, phase) = (kind, review.agent.clone(), ReviewState::Running);
        self.with(|p| p.review = Some(LiveReview { doc, agent, phase }));
        show(&self.at);
        Ok(review)
    }

    /// Another agent reads the document, and the one of the conversation deals with what it found: by itself once for each
    /// document, and whenever the user asks.
    fn review(self: &Arc<Self>, review: review_run::Prepared) -> Result<Next> {
        let At { home, project, name } = &self.at;
        let (kind, agent) = (review.kind, review.agent.clone());
        let known = !self.at.elsewhere(&self.at.intent()?);
        let (drives, asks) = (self.clone(), self.clone());
        // a program that was left may still have this one, and the place must be let go
        let acts = Arc::downgrade(self);
        let done = review.run(review_run::Watch {
            started: Box::new(move |driver| drives.drive(&driver)),
            act: Box::new(move |item| {
                let Some(acts) = acts.upgrade() else { return };
                let at = clock::iso_utc(clock::now().timestamp());
                acts.with(|p| p.activity = Some(LiveItem { id: 0, at, item }));
                tell(&acts.at, Change::View);
            }),
            stopped: Box::new(move || asks.with(|p| p.stopping).unwrap_or(false)),
        });
        let (stopping, cut_short) = self.with(|p| (p.stopping, p.cut)).unwrap_or_default();
        if cut_short {
            return Ok(Next::Nothing);
        }
        let Ok(now) = get_intent(home, project, name) else {
            return Ok(Next::Nothing); // it was deleted meanwhile
        };
        match done {
            _ if stopping => self.note("review-stopped", None)?,
            Err(_) => self.note("review-failed", None)?,
            Ok(review) => {
                let n = review.findings.len();
                let text = if n > 0 { "reviewed" } else { "review-clean" };
                self.note(text, Some(format!("{agent} {n}")))?;
                // what the reviewer did is ours: it must not look like someone in a terminal
                if let Some(s) = self.at.saved().filter(|_| known) {
                    let seen = self.at.seen(&now);
                    self.at.save(&Saved { seen, ..s })?;
                }
            }
        }
        let found = !open_findings(&now, kind).is_empty() && now.stage.waiting_for == Some(kind.into());
        let writer = match self.at.chosen() {
            Some(chosen) => inside_of(Some(&chosen)),
            None => inside_agent(home, project),
        };
        Ok(self.next(|p| {
            let said = (!p.queue.is_empty()).then(|| p.queue.join("\n\n"));
            let Some(writer) = writer.filter(|_| now.status == Status::Active) else {
                return Next::Nothing;
            };
            let by_user = said.is_some();
            if found && !p.stopping {
                let next = Go::new(&now, writer, said, by_user);
                Next::Turn(Go {
                    answering: Some(kind),
                    ..next
                })
            } else if by_user || (p.again && to_do(&now)) {
                Next::Turn(Go::new(&now, writer, said, by_user))
            } else {
                Next::Nothing
            }
        }))
    }
}

/// The project's folders beside the one it works in.
pub(super) fn other_folders(home: &Path, project: &str, cwd: &Path) -> Result<Vec<std::path::PathBuf>> {
    let repos = settings::read(home, project)?.repos;
    let paths = repos.iter().filter(|r| r.found).filter_map(|r| r.path.as_deref());
    Ok(paths.map(expand).filter(|p| p != cwd).collect())
}

/// The turns that follow one another, on a thread of their own, from one that started.
fn follow(slot: Slot, first: impl FnOnce(&Arc<Slot>) -> Result<Next> + Send + 'static) {
    system::spawn(move || {
        let slot = Arc::new(slot);
        let run = || -> Result<()> {
            let mut next = first(&slot)?;
            loop {
                next = match next {
                    Next::Nothing => return Ok(()),
                    Next::Turn(go) => {
                        let answering = go.answering;
                        let turn = slot.at.intent().and_then(|i| slot.start(&i, go));
                        let turn = turn.inspect_err(|_| {
                            if answering.is_some() {
                                clear_mark(&slot.at.home, &slot.at.project, &slot.at.name);
                            }
                            slot.failed();
                        })?;
                        slot.finish(turn)?
                    }
                    Next::Review(kind) => slot.review(slot.prepare(kind).inspect_err(|_| slot.failed())?)?,
                };
            }
        };
        if let Err(e) = run() {
            let _ = slot.note("failed", Some(e.message));
        }
    });
}

/// The stage has work for an agent, and nothing waits for the user.
fn to_do(i: &IntentView) -> bool {
    i.status == Status::Active
        && i.stage.available
        && !matches!(i.stage.id, StageId::Construction | StageId::Closing)
        && matches!(i.stage.state, State::Pending | State::Running | State::Changes)
        && !i.waits_before_spec()
}

// ---------- what the user does ----------

/// The user asks for a review in the app, the first or one more.
pub fn start_review(home: &Path, project: &str, name: &str, kind: &Value) -> Result<LiveView> {
    let Some(kind) = kind.as_str().and_then(DocKind::of) else {
        return invalid("review the requirements or the Spec");
    };
    let i = get_intent(home, project, name)?;
    let slot = Slot::take(At::of(home, &i), Place::default()).map_err(|taken| match taken {
        Taken::Here => Error::new(Code::Exists, "the agent is working on this intent"),
        full => full.into(),
    })?;
    let review = slot.prepare(kind)?;
    follow(slot, |slot| slot.review(review));
    live_view(home, project, &i.name)
}

/// Starts the agent, goes on with it, or sends it a message: `{ agent?, message?, force? }`. While it works, a message
/// waits for the turn to end.
pub fn start_live(home: &Path, project: &str, name: &str, input: &Value) -> Result<LiveView> {
    let i = get_intent(home, project, name)?;
    openable(&i)?;
    if matches!(i.stage.id, StageId::Construction | StageId::Closing) {
        return invalid("the construction has controls of its own, on its stage");
    }
    let text = match input.get("message") {
        None => None,
        Some(Value::String(m)) if !trim(m).is_empty() && len(m) <= MESSAGE_MAX => Some(trim(m).to_string()),
        Some(_) => return invalid(format!("the message is a text of up to {MESSAGE_MAX} characters")),
    };
    let at = At::of(home, &i);
    let view = || live_view(home, project, &i.name);
    let in_terminal = || match terminal::terminal_of(&at) {
        Some(_) => invalid("the agent is in the terminal of this page; go on here first"),
        None => Ok(()),
    };
    in_terminal()?;
    let queue = || {
        let there = match turns().get_mut(&at) {
            Some(p) => {
                p.queue.extend(text.clone());
                true
            }
            None => false,
        };
        if there {
            show(&at);
        }
        there
    };
    if queue() {
        return view();
    }
    let chosen = at.chosen();
    let known = inside_of(chosen.as_deref()).map(String::from);
    let known = known.or_else(|| at.saved().map(|s| s.agent));
    let known = known.or_else(|| inside_agent(home, project).map(String::from));
    let known = known.map_or(Value::Null, Value::String);
    let wanted = input.get("agent").filter(|a| !a.is_null()).unwrap_or(&known);
    let agent = choose_agent(home, project, wanted, false)?;
    if !agent.inside {
        return invalid(format!(
            "{} does not run inside Forge yet; open it in a terminal",
            agent.name
        ));
    }
    if input["force"] != true && view()?.busy_elsewhere {
        return Err(Error::new(
            Code::Exists,
            "another agent seems to be working on this intent",
        ));
    }
    let place = Place {
        agent: Some(agent.id.clone()),
        ..Place::default()
    };
    let slot = match Slot::take(at.clone(), place) {
        Ok(slot) => slot,
        // another entry started it meanwhile
        Err(Taken::Here) if queue() => return view(),
        Err(taken) => return Err(taken.into()),
    };
    // now that this has the place, no terminal opens
    in_terminal()?;
    folder_of(home, project)?;
    agents::remember_agent(home, project, &agent.id)?;
    keep_choice(&at, &agent.id)?;
    let turn = slot.start(&i, Go::new(&i, &agent.id, text.clone(), true))?;
    follow(slot, |slot| slot.finish(turn));
    view()
}

/// Asks the agent at work on the intent to stop; after a moment, ends it.
pub fn stop_live(home: &Path, project: &str, name: &str) -> Result<LiveView> {
    let i = get_intent(home, project, name)?;
    let at = At::of(home, &i);
    let asked = turns().get_mut(&at).filter(|p| !p.stopping).map(|p| {
        p.stopping = true;
        p.queue.clear();
        p.again = false;
        p.driver.clone()
    });
    if let Some(driver) = asked {
        if let Some(driver) = driver {
            ask_to_stop(&driver);
        }
        show(&at);
    }
    live_view(home, project, &i.name)
}

/// Runs what the user did in the app, then lets the agent go on by itself: only when it was working inside Forge, when the
/// last one on the intent was it and not a terminal, and when the stage has something for it. One turn for each act of the
/// user; it never starts another intent.
pub fn and_go_on(
    home: &Path,
    project: &str,
    name: &str,
    act: impl FnOnce() -> Result<IntentView>,
) -> Result<IntentView> {
    let before = get_intent(home, project, name)?;
    let at = At::of(home, &before);
    let ours = at.saved().map(|s| s.agent).filter(|a| at.chosen().as_ref() == Some(a));
    let ours = ours.filter(|_| is_at_work(&at) || !at.elsewhere(&before));
    let after = act()?;
    let working = turns().get_mut(&at).map(|p| p.again = !p.stopping);
    let agent = ours.filter(|_| working.is_none() && after.stage.state != State::Running && to_do(&after));
    if let Some(agent) = agent {
        // the decision is saved: when this fails, the app offers to go on
        let place = Place {
            agent: Some(agent.clone()),
            ..Place::default()
        };
        // a terminal may have taken the intent over meanwhile
        let still_ours = || terminal::terminal_of(&at).is_none() && at.chosen().as_ref() == Some(&agent);
        if let Ok(slot) = Slot::take(at.clone(), place)
            && still_ours()
            && let Ok(turn) = slot.start(&after, Go::new(&after, &agent, None, false))
        {
            follow(slot, |slot| slot.finish(turn));
        }
    }
    Ok(after)
}

/// When the engine starts: ends what one that is gone left running.
pub fn end_leftovers(home: &Path) {
    for child in left_reviews(home) {
        kept::end_left(Some(child));
    }
    for at in kept::all(home) {
        let gone = |pid: u32| pid == std::process::id() || !system::is_alive(pid);
        if let Some(s) = at.saved().filter(|s| s.server.is_some_and(gone) && !is_at_work(&at)) {
            s.end_left();
        }
    }
}
