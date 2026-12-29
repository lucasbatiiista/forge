//! Writing a project's summary, by hand or because it is past its validity. The work is the engine's, not of who asked: one
//! run per project, which every entry sees going on, and which saves its own result. Nothing of it is kept on disk: when
//! the engine ends in the middle, it is written again the next time someone looks.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use jiff::Timestamp;
use serde::Serialize;
use serde_json::{Value, json};

use super::{
    compute::{ProjectView, Signal},
    project::{self, pulse_file},
    pulse::{self, Pulse, Status},
    settings, summary, validity,
};
use crate::{
    actions::writing,
    clock, disk,
    error::*,
    llm::{
        api::{self, LlmConfig},
        ask::model_name,
    },
    mcp, system, work,
};

/// After a failure, how long until it tries by itself again.
const RETRY: Duration = Duration::from_secs(30 * 60);
/// A date further ahead than this comes from a wrong clock.
const AHEAD: i64 = 5 * 60_000;

#[derive(Debug, Clone, Serialize)]
pub struct Text {
    pub headline: String,
    pub summary: String,
}
#[derive(Debug, Clone, Serialize)]
pub struct Written {
    #[serde(flatten)]
    pub text: Text,
    pub model: String,
    /// What it chose to read beyond the tasks.
    pub used: Vec<String>,
    pub before: Text,
}

type Key = (PathBuf, String);
/// Whoever asks while it goes on gets its answer too.
#[derive(Default)]
struct Run {
    done: Mutex<Option<Result<Written>>>,
    told: Condvar,
}
#[derive(Default)]
struct Runs {
    going: HashMap<Key, Arc<Run>>,
    failures: HashMap<Key, (Error, Instant)>,
}
static RUNS: LazyLock<Mutex<Runs>> = LazyLock::new(Mutex::default);
fn runs() -> MutexGuard<'static, Runs> {
    RUNS.lock().unwrap_or_else(PoisonError::into_inner)
}
fn key(home: &Path, id: &str) -> Key {
    (home.into(), id.into())
}

/// Another model was chosen: what failed with the last one says nothing of it.
pub fn forget_failures(home: &Path) {
    runs().failures.retain(|(h, _), _| h != home);
    work::changed();
}

/// How a project's summary stands.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub generating: bool,
    pub expired: bool,
    /// To be written now, by itself: whoever shows the project asks for it.
    pub due: bool,
    /// The agent chosen to write it is not installed here.
    pub agent_missing: bool,
    pub expires_at: Option<String>,
    pub failure: Option<Value>,
}

/// What of a project says whether its summary holds.
pub struct Seen<'a> {
    status: Option<Status>,
    text: bool,
    at: Option<&'a str>,
}
impl<'a> From<&'a ProjectView> for Seen<'a> {
    fn from(p: &'a ProjectView) -> Self {
        Self {
            status: Some(p.status),
            text: !p.headline.is_empty() || !p.summary.is_empty(),
            at: p.summary_at.as_deref(),
        }
    }
}
impl<'a> From<&'a Pulse> for Seen<'a> {
    fn from(p: &'a Pulse) -> Self {
        Self {
            status: p.status,
            text: !p.headline.is_empty() || !p.summary.is_empty(),
            at: p.summary_at.as_deref(),
        }
    }
}

pub fn state<'a>(home: &Path, id: &str, seen: impl Into<Seen<'a>>) -> Result<State> {
    let seen = seen.into();
    let ttl = settings::read(home, id)?
        .summary_ttl
        .unwrap_or_else(|| validity::read(home));
    let now = clock::now().timestamp().as_millisecond();
    let at = seen.at.and_then(clock::parse);
    let expires = at.filter(|_| ttl > 0).map(|at| at + i64::from(ttl) * 60_000);
    let past = expires.is_none_or(|e| now >= e) || at.is_some_and(|at| at - now > AHEAD);
    let expired = seen.text && ttl > 0 && past;
    let config = api::read(home);
    let agent_missing =
        matches!(&config, Some(LlmConfig::Agent(id)) if !mcp::find(id).is_some_and(mcp::Agent::is_here));
    let runs = runs();
    let failed = runs.failures.get(&key(home, id));
    Ok(State {
        generating: runs.going.contains_key(&key(home, id)),
        expired,
        due: expired
            && seen.status != Some(Status::Archived)
            && failed.is_none_or(|(_, at)| at.elapsed() >= RETRY)
            && config.is_some()
            && !agent_missing,
        agent_missing,
        expires_at: expires.and_then(|e| Some(clock::iso_utc(Timestamp::from_millisecond(e).ok()?))),
        failure: failed.map(|(e, _)| json!({ "code": e.code.as_str(), "message": e.message })),
    })
}

/// In a list, one that cannot be read has nothing to write again, and does not take the others down.
pub fn in_list(home: &Path, projects: &mut [ProjectView]) {
    for p in projects {
        let unread = p.signals.iter().any(|s| matches!(s, Signal::InvalidPulse { .. }));
        let state = if unread { None } else { state(home, &p.id, &*p).ok() };
        p.summary_state = Some(state.unwrap_or_default());
    }
}

/// A project that can be read.
pub fn seen(home: &Path, id: &str) -> Result<Pulse> {
    let file = pulse_file(home, id)?;
    if !file.exists() {
        return not_found(format!("no project \"{id}\""));
    }
    let p = pulse::parse(&disk::read(&file)?);
    match p.invalid {
        Some(why) => invalid(why),
        None => Ok(p),
    }
}

/// By hand: always, and what it wrote comes back. One already going on is the answer to both.
pub fn write(home: &Path, id: &str, lang: &str) -> Result<Written> {
    let run = start(home, id, lang, false)?;
    let mut done = run.done.lock().unwrap_or_else(PoisonError::into_inner);
    while done.is_none() {
        done = run.told.wait(done).unwrap_or_else(PoisonError::into_inner);
    }
    done.clone().unwrap_or_else(|| invalid("the summary was not written"))
}

/// By itself, when it is due; it does not wait. Only who shows the project asks for this: it spends the user's model.
pub fn refresh(home: &Path, id: &str, lang: &str) -> Result<State> {
    if state(home, id, &seen(home, id)?)?.due {
        start(home, id, lang, true)?;
    }
    state(home, id, &seen(home, id)?)
}

fn start(home: &Path, id: &str, lang: &str, auto: bool) -> Result<Arc<Run>> {
    seen(home, id)?; // before anything is spent
    let key = key(home, id);
    let mut all = runs();
    if let Some(run) = all.going.get(&key) {
        return Ok(run.clone());
    }
    let Some(config) = api::read(home) else {
        // nothing was tried: no failure to show
        return Err(Error::new(Code::NotConfigured, "no model is set on this machine"));
    };
    let run = Arc::new(Run::default());
    all.going.insert(key.clone(), run.clone());
    drop(all);
    let (its, lang) = (run.clone(), lang.to_string());
    let work = work::begin(|| {}); // the agent that answers, if any, is stopped by its own
    system::spawn(move || {
        let (home, id) = (&key.0, &key.1);
        let once = || write_now(home, id, &lang, &config, auto);
        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(once))
            .unwrap_or_else(|_| Err(Error::new(Code::Unavailable, "the summary could not be written")));
        let mut all = runs();
        all.going.remove(&key);
        match &done {
            Ok(_) => all.failures.remove(&key),
            Err(e) => all.failures.insert(key.clone(), (e.clone(), Instant::now())),
        };
        drop(all);
        *its.done.lock().unwrap_or_else(PoisonError::into_inner) = Some(done);
        its.told.notify_all();
        drop(work);
    });
    Ok(run)
}

fn write_now(home: &Path, id: &str, lang: &str, config: &LlmConfig, auto: bool) -> Result<Written> {
    let draft = summary::draft(home, id, lang, config)?;
    let _turn = writing();
    // onto the project as it is by now: what else changed meanwhile stays
    let now = seen(home, id)?;
    let or = |new: String, old: &str| if new.is_empty() { old.to_string() } else { new };
    let text = Text {
        headline: or(draft.headline, &now.headline),
        summary: or(draft.summary, &now.summary),
    };
    project::save_summary(home, id, &text.headline, &text.summary, auto)?;
    Ok(Written {
        text,
        model: model_name(config),
        used: draft.used,
        before: Text {
            headline: now.headline,
            summary: now.summary,
        },
    })
}
