//! Another agent reads a document before the user does: a conversation of its own, that never saw how the document was
//! written, with the project's files to read and nothing to change. One at a time for each intent. What it finds is kept
//! (`reviews.rs`); who wrote the document deals with it (`next.rs`), and the user decides as always.

use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use super::{
    agents::{folder_of, openable},
    intents::get_intent,
    live::{self, TERMINAL},
    next::review_material,
    prd::read_doc,
    review_settings::{self, SAME_AGENT},
    reviews::{Mark, add_review, clear_mark, mark_of, set_mark},
    turn::{Driver, NewItem, held},
    types::*,
};
use crate::{
    config,
    error::*,
    llm::{
        agent::{self, Ask, Job, Server},
        api::parse_object,
    },
    mcp,
    projects::activity,
    prompts::{self, fill, whole as text_of},
    system,
    text::{cut, trim},
    work,
};

const LIMIT: Duration = Duration::from_secs(10 * 60);
const FINDINGS_MAX: usize = 8;
const TEXT_MAX: usize = 1_500;
const READS: [&str; 3] = ["list_notes", "read_note", "search_notes"];

/// The one of the settings; else the one of the intent, the one asking and the last used in the project; else any.
pub fn reviewer_for(home: &Path, project: &str, name: &str, via: Option<&str>) -> Option<&'static str> {
    let here = agent::usable();
    let wanted = review_settings::of_project(home, project).agent;
    let chosen = live::chosen_for(home, project, name).map(|c| c.replacen(TERMINAL, "", 1));
    let list = [
        Some(wanted.as_str()).filter(|w| *w != SAME_AGENT),
        chosen.as_deref(),
        via,
        mcp::last_for(home, project).map(|a| a.id),
    ];
    let known = list.into_iter().flatten().find_map(|a| here.iter().find(|h| **h == a));
    known.or(here.first()).copied()
}

/// What the reviewer says it found.
pub fn findings_in(answer: &str) -> Result<Vec<Finding>> {
    let said = parse_object(answer)?;
    let Some(all) = said.get("findings").and_then(Value::as_array) else {
        return Err(Error::new(
            Code::BadAnswer,
            "the review came without its list of findings",
        ));
    };
    let text = |v: &Value| cut(trim(v.as_str().unwrap_or_default()), TEXT_MAX).to_string();
    let good = all
        .iter()
        .filter(|f| !text(&f["problem"]).is_empty())
        .take(FINDINGS_MAX);
    let one = |(n, f): (usize, &Value)| Finding {
        id: format!("F{}", n + 1),
        section: whole(&f["section"]).unwrap_or(0),
        serious: f["serious"] == true,
        problem: text(&f["problem"]),
        evidence: text(&f["evidence"]),
        suggestion: text(&f["suggestion"]),
        outcome: None,
    };
    Ok(good.enumerate().map(one).collect())
}

/// Who follows a review.
pub struct Watch {
    pub started: Box<dyn Fn(Arc<dyn Driver>)>,
    pub act: Box<dyn Fn(NewItem) + Send + Sync>,
    /// By the user.
    pub stopped: Box<dyn Fn() -> bool>,
}
impl Default for Watch {
    fn default() -> Self {
        Self {
            started: Box::new(drop),
            act: Box::new(drop),
            stopped: Box::new(|| false),
        }
    }
}

/// A review that was checked and marked as going on; `run` does it. Two steps, so that who asked hears at once why it
/// cannot.
pub struct Prepared {
    pub kind: DocKind,
    pub agent: String,
    home: PathBuf,
    intent: IntentView,
    cwd: PathBuf,
    read: DocRead,
    mark: Mark,
}

pub fn prepare_review(home: &Path, project: &str, name: &str, kind: DocKind, via: Option<&str>) -> Result<Prepared> {
    static ONE: Mutex<()> = Mutex::new(());
    let intent = get_intent(home, project, name)?;
    openable(&intent)?;
    let name = &intent.name;
    if intent.doc(kind).is_none() || intent.stage.waiting_for != Some(kind.into()) {
        return invalid("a document is reviewed while it waits for the user's approval; this one does not");
    }
    if intent.is_short() {
        return invalid("a diagnosis or a mini-spec is short: the user reads it, with no other agent before");
    }
    let _one = held(&ONE); // two that ask at the same time
    if mark_of(home, project, name).is_some_and(|m| m.is_going()) {
        return Err(Error::new(Code::Exists, "a review of this intent is already going on"));
    }
    let cwd = folder_of(home, project)?;
    let read = read_doc(home, project, name, kind, &json!({}))?;
    let Some(agent) = reviewer_for(home, project, name, via) else {
        return invalid("no agent that can review is installed on this machine");
    };
    let mark = Mark {
        doc: kind,
        version: read.version,
        state: ReviewState::Running,
        agent: agent.into(),
        at: now(),
        pid: std::process::id(),
        ..Mark::default()
    };
    set_mark(home, project, name, &mark)?;
    Ok(Prepared {
        kind,
        agent: agent.into(),
        home: home.into(),
        intent,
        cwd,
        read,
        mark,
    })
}

impl Prepared {
    /// Takes minutes. Never while holding the turn of the actions: the reviewer reads the project through them.
    pub fn run(self, watch: Watch) -> Result<Review> {
        let (home, i) = (self.home.as_path(), &self.intent);
        let leaving = Arc::new(AtomicBool::new(false));
        let told = leaving.clone();
        let _work = work::begin(move || told.store(true, Relaxed));
        let stopped = watch.stopped;
        let done = self
            .ask(watch.started, watch.act, &leaving)
            .and_then(|(answer, took)| match stopped() {
                true => invalid("the review was stopped"),
                false => self.keep(&answer, took),
            });
        done.inspect_err(|e| {
            let known = matches!(e.code, Code::NotInstalled | Code::NotSignedIn | Code::BadAnswer);
            let (state, failure) = match () {
                () if stopped() => (ReviewState::Stopped, None),
                () if leaving.load(Relaxed) => (ReviewState::Failed, Some("interrupted".into())),
                () if e.code == Code::Unreachable => (ReviewState::Failed, Some(cut(&e.message, 300).into())),
                () if known => (ReviewState::Failed, Some(e.code.as_str().into())),
                () => (ReviewState::Failed, Some("failed".into())),
            };
            let mark = Mark {
                state,
                failure,
                ..self.mark.clone()
            };
            if set_mark(home, &i.project, &i.name, &mark).is_err() {
                clear_mark(home, &i.project, &i.name);
            }
        })
    }

    fn ask(
        &self,
        started: Box<dyn Fn(Arc<dyn Driver>)>,
        act: Box<dyn Fn(NewItem) + Send + Sync>,
        leaving: &Arc<AtomicBool>,
    ) -> Result<(String, Duration)> {
        let (home, i, leaving) = (self.home.clone(), &self.intent, leaving.clone());
        let (project, name, mark) = (i.project.clone(), i.name.clone(), self.mark.clone());
        let job = Job {
            project: i.project.clone(),
            cwd: self.cwd.clone(),
            folders: live::other_folders(&self.home, &i.project, &self.cwd)?,
            started: Box::new(move |driver| {
                let child = Some(driver.pid());
                // only for a Forge that comes later to end it
                let _ = set_mark(&home, &project, &name, &Mark { child, ..mark.clone() });
                if leaving.load(Relaxed) {
                    driver.kill();
                }
                started(driver);
            }),
            act,
            tokens: Box::new(|_| {}),
        };
        let mut tools = READS.to_vec();
        tools.extend(live::file_tools(&self.agent));
        let (document, shown) = match self.kind {
            DocKind::Prd => ("requirements", "requirements"),
            DocKind::Spec => ("spec", "Spec"),
        };
        let user = fill(
            text_of("review/material"),
            &[
                ("project", &i.project),
                ("name", &shown),
                ("version", &self.read.version),
                ("text", &trim(&self.read.text)),
                ("material", &review_material(&self.home, i, self.kind)?),
            ],
        );
        let ask = Ask {
            system: &prompts::review(document),
            user: &user,
            server: Server {
                args: vec!["--page".into(), tools.join(",")],
                tools: tools.into_iter().map(String::from).collect(),
            },
            timeout: LIMIT,
        };
        let from = Instant::now();
        let answered = agent::answer(&self.home, &self.agent, ask, Some(job))?;
        Ok((answered.text, from.elapsed()))
    }

    fn keep(&self, answer: &str, took: Duration) -> Result<Review> {
        let (home, i, kind) = (self.home.as_path(), &self.intent, self.kind);
        let made_from = i.doc(kind).and_then(|d| d.versions.last()?.requirements);
        let review = Review {
            doc: kind,
            version: self.read.version,
            requirements: made_from.filter(|r| *r != 0),
            agent: self.agent.clone(),
            at: now(),
            seconds: took.as_secs_f64().round() as u64,
            machine: config::machine_name(home),
            findings: findings_in(answer)?,
        };
        add_review(home, &i.project, &i.name, review.clone())?;
        clear_mark(home, &i.project, &i.name);
        let title = get_intent(home, &i.project, &i.name)?.title;
        let doc = (kind == DocKind::Spec).then_some("spec");
        let event = json!({
            "kind": "intent.reviewed",
            "ref": { "intent": i.name, "title": title, "via": self.agent, "doc": doc },
            "to": review.findings.len().to_string(),
        });
        activity::log(home, &i.project, event);
        Ok(review)
    }
}

/// For an agent in a terminal, whose client may give up on a long call: starts the review, or finds the one going on, and
/// waits a little. What comes back says whether to call again. Never while holding the turn of the actions.
pub fn review_some(
    home: &Path,
    project: &str,
    name: &str,
    kind: DocKind,
    via: &str,
    wait: Duration,
) -> Result<ReviewView> {
    let name = get_intent(home, project, name)?.name;
    let is_going = || mark_of(home, project, &name).is_some_and(|m| m.doc == kind && m.state == ReviewState::Running);
    if !is_going() {
        let review = prepare_review(home, project, &name, kind, Some(via))?;
        system::spawn(move || review.run(Watch::default())); // how it went is in its mark
    }
    let from = Instant::now();
    while is_going() && from.elapsed() < wait {
        std::thread::sleep(Duration::from_millis(100));
    }
    let now = get_intent(home, project, &name)?;
    Ok(now.doc(kind).map(|d| d.review.clone()).unwrap_or_default())
}
