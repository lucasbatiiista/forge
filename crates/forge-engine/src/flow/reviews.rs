//! The reviews of an intent's documents by a second agent: what each found and what became of it.
//! - `projects/<id>/work/<intent>/reviews.yaml`: the finished ones (synced);
//! - `local/reviews/<project>/<intent>.json`: the one going on here, or how the last one ended without a result.
//!
//! A review is never a state of the stage: the document waits for the user all along, and one that failed, was stopped or
//! was cut by the end of Forge leaves it as it was.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    review_settings,
    types::*,
    units::{Key, held, key_of},
};
use crate::{
    disk,
    error::*,
    lock::with_lock,
    text::{self, len},
};

const NOTE_MAX: usize = 600;

// ---------- the finished ones ----------

#[derive(Debug, Clone, Default, Serialize)]
struct Reviews {
    schema: u32,
    reviews: Vec<Review>,
}

fn file_of(home: &Path, project: &str, intent: &str) -> PathBuf {
    home.join("projects")
        .join(project)
        .join("work")
        .join(intent)
        .join("reviews.yaml")
}
fn is_review(v: &Value) -> bool {
    let is_finding = |f: &Value| f["id"].is_string() && f["problem"].is_string();
    v["doc"].as_str().and_then(DocKind::of).is_some()
        && v["version"].as_f64().is_some_and(|n| n.fract() == 0.0)
        && v["agent"].is_string()
        && v["at"].is_string()
        && v["findings"].as_array().is_some_and(|f| f.iter().all(is_finding))
}
/// One that cannot be read must not take the intent down with it: it only looks as if nobody had reviewed.
fn read(home: &Path, project: &str, intent: &str) -> Vec<Review> {
    reviews_in(&read_file(&file_of(home, project, intent))).reviews
}
fn reviews_in(data: &Value) -> Reviews {
    let all = data["reviews"].as_array().into_iter().flatten();
    let one = |v: &Value| Review {
        findings: loose_all(&v["findings"]),
        ..loose(v)
    };
    Reviews {
        schema: 1,
        reviews: all.filter(|v| is_review(v)).map(one).collect(),
    }
}
fn write(home: &Path, project: &str, intent: &str, reviews: Vec<Review>) -> Result<()> {
    let all = Reviews { schema: 1, reviews };
    save(&file_of(home, project, intent), &all, &[], reviews_in)
}

pub fn add_review(home: &Path, project: &str, intent: &str, review: Review) -> Result<()> {
    with_lock(home, &format!("{project}.intents"), || {
        let mut all = read(home, project, intent);
        all.push(review);
        write(home, project, intent, all)
    })?;
    VERSION.fetch_add(1, Ordering::Relaxed);
    Ok(())
}

// ---------- the one going on ----------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Mark {
    pub doc: DocKind,
    pub version: i64,
    /// Running, answering, failed or stopped.
    pub state: ReviewState,
    pub agent: String,
    pub at: String,
    /// The Forge that runs it.
    pub pid: u32,
    /// And the agent's program.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub child: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<String>,
}
impl Mark {
    pub fn is_going(&self) -> bool {
        matches!(self.state, ReviewState::Running | ReviewState::Answering)
    }
}

/// Going on in this Forge.
static GOING: LazyLock<Mutex<HashSet<Key>>> = LazyLock::new(Mutex::default);
static VERSION: AtomicU64 = AtomicU64::new(0);

/// Goes up with every change, for the live updates.
pub fn reviews_version() -> u64 {
    VERSION.load(Ordering::Relaxed)
}

fn marks(home: &Path) -> PathBuf {
    home.join("local").join("reviews")
}
fn mark_file(home: &Path, project: &str, intent: &str) -> PathBuf {
    marks(home).join(project).join(format!("{intent}.json"))
}
pub fn set_mark(home: &Path, project: &str, intent: &str, mark: &Mark) -> Result<()> {
    let key = key_of(home, project, intent);
    if mark.is_going() {
        held(&GOING).insert(key);
    } else {
        held(&GOING).remove(&key);
    }
    put(
        &mark_file(home, project, intent),
        &format!("{}\n", text::json(&json!(mark))),
    )?;
    VERSION.fetch_add(1, Ordering::Relaxed);
    Ok(())
}
pub fn clear_mark(home: &Path, project: &str, intent: &str) {
    held(&GOING).remove(&key_of(home, project, intent));
    let _ = fs::remove_file(mark_file(home, project, intent));
    VERSION.fetch_add(1, Ordering::Relaxed);
}

fn mark_in(file: &Path) -> Option<Mark> {
    let v: Value = serde_json::from_str(&disk::text(file)).ok()?;
    v.is_object().then(|| loose(&v))
}
/// A Forge that ended in the middle left its mark: a review of nobody.
pub fn mark_of(home: &Path, project: &str, intent: &str) -> Option<Mark> {
    let mut m = mark_in(&mark_file(home, project, intent))?;
    if !m.is_going() || held(&GOING).contains(&key_of(home, project, intent)) {
        return Some(m);
    }
    if m.state == ReviewState::Answering {
        return None;
    }
    m.state = ReviewState::Failed;
    m.failure = Some("interrupted".into());
    Some(m)
}

/// The programs of reviews whose Forge is gone, when this one starts.
pub fn left_reviews(home: &Path) -> Vec<u32> {
    let mut out = Vec::new();
    for project in disk::folders(&marks(home)) {
        for file in disk::names(&marks(home).join(&project)) {
            let Some(intent) = file.strip_suffix(".json") else {
                continue;
            };
            let going = held(&GOING).contains(&key_of(home, &project, intent));
            let mark =
                mark_in(&mark_file(home, &project, intent)).filter(|m| m.state == ReviewState::Running && !going);
            out.extend(mark.and_then(|m| m.child));
        }
    }
    out
}

/// The document is changing hands between agents: the user's own changes wait, or stop it.
pub fn need_no_review(home: &Path, project: &str, intent: &str, kind: DocKind) -> Result<()> {
    match mark_of(home, project, intent)
        .filter(|m| m.doc == kind)
        .map(|m| m.state)
    {
        Some(ReviewState::Running) => {
            invalid("another agent is reviewing this document; wait for it, or stop the review first")
        }
        Some(ReviewState::Answering) => {
            invalid("the agent is dealing with what the review found; wait for it, or stop it first")
        }
        _ => Ok(()),
    }
}

// ---------- where a document stands ----------

fn view_of(
    home: &Path,
    i: &IntentView,
    kind: DocKind,
    doc: &DocView,
    all: &[Review],
    mark: Option<&Mark>,
) -> ReviewView {
    let reviews: Vec<&Review> = all.iter().filter(|r| r.doc == kind).collect();
    let last = reviews.last().copied();
    let latest = doc.versions.last().cloned().unwrap_or_default();
    // who took the text in hand after the review decides on it; an approval settles it too
    let by_user = |r: &Review| latest.version > r.version && !is_agent(&latest.stamp.via);
    let open = last.filter(|r| doc.approved.is_none() && !by_user(r));
    let mut view = ReviewView {
        last: last.cloned(),
        count: reviews.len(),
        open: open.map_or(0, |r| r.findings.iter().filter(|f| f.outcome.is_none()).count()),
        ..ReviewView::default()
    };
    if let Some(m) = mark.filter(|m| m.doc == kind && (m.is_going() || m.version == latest.version)) {
        view.state = m.state;
        view.agent = Some(m.agent.clone());
        view.since = Some(m.at.clone());
        view.failure.clone_from(&m.failure);
        return view;
    }
    let wanted = || {
        let prefs = review_settings::of_project(home, &i.project);
        match kind {
            DocKind::Prd => prefs.requirements,
            DocKind::Spec => prefs.spec,
        }
    };
    // once by itself for each document; a Spec made from new requirements is another one
    let due = i.status == Status::Active
        && i.stage.waiting_for == Some(kind.into())
        && !i.is_short()
        && doc.missing.is_none()
        && latest.stamp.via != OUTSIDE
        && is_agent(&latest.stamp.via)
        && !reviews.iter().any(|r| r.requirements == latest.requirements)
        && wanted();
    view.state = match last {
        _ if due => ReviewState::Due,
        Some(_) => ReviewState::Done,
        None => ReviewState::None,
    };
    view
}

pub fn with_reviews(home: &Path, mut i: IntentView) -> IntentView {
    if i.requirements.is_none() && i.spec.is_none() {
        return i;
    }
    let all = read(home, &i.project, &i.name);
    let mark = mark_of(home, &i.project, &i.name);
    let review = |kind| i.doc(kind).map(|doc| view_of(home, &i, kind, doc, &all, mark.as_ref()));
    let (prd, spec) = (review(DocKind::Prd), review(DocKind::Spec));
    for (doc, review) in [(&mut i.requirements, prd), (&mut i.spec, spec)] {
        if let (Some(doc), Some(review)) = (doc, review) {
            doc.review = review;
        }
    }
    // while agents have it, it does not call the user
    i.needs_you &= !i.is_reviewing();
    i
}

/// What the review found and nobody has dealt with yet, while the document can still change.
pub fn open_findings(i: &IntentView, kind: DocKind) -> Vec<&Finding> {
    let review = i.doc(kind).map(|d| &d.review).filter(|r| r.open > 0);
    let last = review.and_then(|r| r.last.as_ref());
    last.map_or_else(Vec::new, |r| {
        r.findings.iter().filter(|f| f.outcome.is_none()).collect()
    })
}

// ---------- what became of each finding ----------

/// The agent that wrote the document says it: corrected, or kept and why.
pub fn answer_findings(home: &Path, i: &IntentView, input: &Value) -> Result<()> {
    let open = [DocKind::Spec, DocKind::Prd].into_iter().find_map(|k| {
        let doc = i.doc(k).filter(|d| d.review.open > 0)?;
        Some((k, doc.version))
    });
    let Some((kind, latest)) = open else {
        return invalid("no finding of a review is open on this intent");
    };
    let given = input["findings"].as_array();
    let Some(given) = given.filter(|g| !g.is_empty() && g.iter().all(Value::is_object)) else {
        return invalid("findings is a list of { id, outcome, note }");
    };
    with_lock(home, &format!("{}.intents", i.project), || {
        let mut all = read(home, &i.project, &i.name);
        let Some(last) = all.iter_mut().rfind(|r| r.doc == kind) else {
            return invalid("no finding of a review is open on this intent");
        };
        for g in given {
            let Some(f) = last.findings.iter_mut().find(|f| g["id"] == f.id.as_str()) else {
                return not_found(format!("the review has no finding {}", said(g.get("id"))));
            };
            let Some(state) = g["outcome"].as_str().and_then(OutcomeState::of) else {
                return invalid(format!("{}: the outcome is fixed or kept", f.id));
            };
            let fixed = state == OutcomeState::Fixed;
            if fixed && latest <= last.version {
                return invalid(format!("{}: send the corrected version of the document first", f.id));
            }
            let note = text::one_line(g["note"].as_str().unwrap_or_default());
            if note.is_empty() || len(&note) > NOTE_MAX {
                return invalid(format!(
                    "{}: say what was done, or why not, in up to {NOTE_MAX} characters",
                    f.id
                ));
            }
            f.outcome = Some(Outcome {
                state,
                note,
                at: now(),
                version: fixed.then_some(latest),
            });
        }
        write(home, &i.project, &i.name, all)
    })?;
    VERSION.fetch_add(1, Ordering::Relaxed);
    Ok(())
}
