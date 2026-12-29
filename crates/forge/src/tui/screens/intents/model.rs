//! What the engine says of an intent, as the screen uses it, and the words for it.

use jiff::ZonedDateTime as Zoned;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    lang::{any, t, tv},
    text::{ago, line, moment},
};

pub const PROFILES: [&str; 5] = ["bugfix", "express", "refactor", "feature", "exploration"];
pub const TYPES: [&str; 8] = ["feat", "fix", "refactor", "perf", "docs", "test", "build", "chore"];
pub const LEVELS: [&str; 3] = ["all", "impact", "auto"];

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Stage {
    pub id: String,
    pub state: String,
    pub waiting_for: Option<String>,
    pub reason: Option<String>,
    pub available: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Proposal {
    pub profile: String,
    pub r#type: String,
    pub title: String,
    pub reason: String,
    pub large: bool,
    pub via: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Related {
    pub r#ref: String,
    pub id: String,
    pub title: String,
    pub status: String,
    pub done: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Version {
    pub version: u64,
    pub at: String,
    pub via: String,
    pub note: Option<String>,
    pub requirements: Option<u64>,
}

/// A document, without its text.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Doc {
    pub version: u64,
    pub versions: Vec<Version>,
    pub approved: Value,
    pub location: Value,
    pub missing: Value,
    pub review: Value,
}
impl Doc {
    /// Agents have it: another one reads it, or the one that wrote it corrects it.
    pub fn in_review(&self) -> bool {
        matches!(self.review["state"].as_str(), Some("running" | "answering"))
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Construction {
    pub mode: String,
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Last {
    pub at: String,
    pub via: String,
    pub machine: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Intent {
    pub id: String,
    /// Its name, unique in the project.
    pub r#ref: String,
    pub project: String,
    pub title: String,
    pub status: String,
    pub profile: Option<String>,
    pub r#type: Option<String>,
    pub origin: Value,
    pub stages: Vec<Stage>,
    /// The first one that is not finished.
    pub stage: Stage,
    pub needs_you: bool,
    pub proposal: Option<Proposal>,
    pub split: Value,
    pub requirements: Option<Doc>,
    pub participation: Option<String>,
    pub spec: Option<Doc>,
    pub plan: Value,
    pub construction: Option<Construction>,
    pub plan_approved: Value,
    pub plan_request: Value,
    pub parent: Option<Related>,
    pub order: Option<f64>,
    pub depends_on: Vec<Related>,
    pub phase: f64,
    pub released: bool,
    pub held: bool,
    pub children: Option<Children>,
    pub decisions: Vec<Value>,
    pub made_by: Option<String>,
    pub last: Last,
    pub invalid: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Children {
    pub done: usize,
    pub total: usize,
}

/// Where it stands for the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    Done,
    Waiting,
    Running,
    Ready,
    Later,
}

/// An agent that said nothing for this long may have stopped.
const STALLED_MIN: i64 = 15;

pub fn is_short(profile: Option<&str>) -> bool {
    matches!(profile, Some("bugfix" | "express" | "refactor"))
}

impl Intent {
    /// One that cannot be read is still in the list, with why.
    pub fn read(v: &Value) -> Self {
        Self::deserialize(v).unwrap_or_else(|e| {
            let text = |k: &str| v[k].as_str().unwrap_or_default().to_string();
            Self {
                id: text("id"),
                r#ref: text("ref"),
                project: text("project"),
                title: text("title"),
                status: text("status"),
                invalid: Some(e.to_string()),
                ..Self::default()
            }
        })
    }
    pub fn key(&self) -> String {
        format!("{}/{}", self.project, self.r#ref)
    }
    pub fn name(&self) -> String {
        line(&self.title)
    }
    pub fn is_active(&self) -> bool {
        self.status == "active"
    }
    pub fn is_canceled(&self) -> bool {
        self.status == "canceled"
    }
    pub fn is_closed(&self) -> bool {
        self.stage.id == "closing" && self.stage.state == "done"
    }
    pub fn is_short(&self) -> bool {
        is_short(self.profile.as_deref())
    }
    pub fn is_dividing(&self) -> bool {
        self.stages.iter().any(|s| s.id == "split")
    }
    pub fn waits_for(&self) -> &str {
        self.stage.waiting_for.as_deref().unwrap_or_default()
    }
    /// At the construction or the closing.
    pub fn is_built(&self) -> bool {
        matches!(self.stage.id.as_str(), "construction" | "closing") && self.stage.available
    }

    /// What this one's action takes, with more.
    pub fn with(&self, more: &Value) -> Value {
        let mut input = json!({ "project": self.project, "intent": self.r#ref });
        for (k, v) in more.as_object().into_iter().flatten() {
            input[k] = v.clone();
        }
        input
    }

    /// `prd` or `spec`.
    pub fn doc(&self, kind: &str) -> Option<&Doc> {
        if kind == "prd" {
            self.requirements.as_ref()
        } else {
            self.spec.as_ref()
        }
    }
    /// The Spec, but not the shorter document of when it was of a smaller type.
    pub fn own_spec(&self) -> Option<&Doc> {
        let from_requirements = |d: &&Doc| d.versions.last().is_some_and(|v| v.requirements.is_some());
        self.spec.as_ref().filter(|d| self.is_short() || from_requirements(d))
    }

    pub fn unmet(&self) -> Vec<&Related> {
        if self.released {
            return Vec::new();
        }
        self.depends_on.iter().filter(|d| !d.done).collect()
    }
    /// It stops before its Spec until what it depends on is done. One already started goes on.
    pub fn waits_before_spec(&self) -> bool {
        self.held && self.stage.id == "spec" && self.stage.state == "pending" && self.spec.is_none()
    }
    pub fn reviewing(&self) -> bool {
        let kind = self.waits_for();
        matches!(kind, "prd" | "spec") && self.doc(kind).is_some_and(Doc::in_review)
    }
    pub fn is_stalled(&self, now: &Zoned) -> bool {
        let quiet = moment(&self.last.at).map(|at| now.timestamp().as_second() - at.timestamp().as_second());
        self.invalid.is_none()
            && self.is_active()
            && self.stage.state == "running"
            && quiet.is_some_and(|s| s >= STALLED_MIN * 60)
    }
    /// Another type fits better, and nothing was built yet.
    pub fn can_retype(&self) -> bool {
        self.is_active()
            && self.profile.as_deref().is_some_and(|p| p != "feature")
            && self.construction.is_none()
            && self.split.is_null()
            && self.stage.id != "triage"
    }

    pub fn standing(&self) -> Standing {
        let (state, closed) = (self.stage.state.as_str(), |s: &Stage| {
            s.id == "closing" && s.state == "done"
        });
        if self.stages.iter().any(closed) {
            Standing::Done
        } else if self.needs_you {
            Standing::Waiting
        } else if state == "running" || self.reviewing() {
            Standing::Running
        } else if self.stage.available && matches!(state, "pending" | "changes") && self.unmet().is_empty() {
            Standing::Ready
        } else {
            Standing::Later
        }
    }

    // ---------- in words ----------

    /// A Bugfix has a diagnosis, an Express or a Refactor a mini-spec, where a Feature has its Spec.
    fn stage_key<'a>(&self, id: &'a str) -> &'a str {
        stage_key(self.profile.as_deref(), id)
    }
    pub fn stage_name(&self, id: &str) -> &'static str {
        any(&format!("in.stage.{}", self.stage_key(id))).unwrap_or_default()
    }
    /// How its stage is, in a word or two.
    pub fn state_name(&self) -> String {
        if self.invalid.is_some() {
            return t("in.invalid").into();
        }
        if self.is_canceled() {
            return t("in.canceled").into();
        }
        if let Some(c) = &self.children {
            return tv("sp.progress", &[("done", &c.done), ("total", &c.total)]);
        }
        let state = if !self.stage.available {
            t("in.notAvailable")
        } else if self.reviewing() {
            t("in.state.reviewing")
        } else {
            any(&format!("in.state.{}", self.stage.state)).unwrap_or_default()
        };
        format!("{} · {state}", self.stage_name(&self.stage.id))
    }
    pub fn profile_name(&self) -> &'static str {
        if self.is_dividing() {
            return if self.children.is_some() {
                t("sp.divided")
            } else {
                t("sp.dividing")
            };
        }
        self.profile.as_deref().map_or(t("in.noProfile"), profile_name)
    }
    /// What is asked of the user.
    pub fn asks(&self) -> Option<&'static str> {
        any(&format!("in.waits.{}", self.stage_key(self.waits_for())))
    }
    /// What the stage is for.
    pub fn about(&self) -> &'static str {
        any(&format!("in.about.{}", self.stage_key(&self.stage.id))).unwrap_or_default()
    }
    /// A text of a document, in its own words: requirements, Spec, diagnosis or mini-spec.
    pub fn say(&self, kind: &str, key: &str) -> &'static str {
        any(&format!("{}.{key}", self.words(kind))).unwrap_or_default()
    }
    pub fn words(&self, kind: &str) -> &'static str {
        match self.profile.as_deref() {
            _ if kind == "prd" => "rq",
            Some("bugfix") => "dg",
            Some("express" | "refactor") => "ms",
            _ => "sc",
        }
    }
}

pub fn stage_key<'a>(profile: Option<&str>, id: &'a str) -> &'a str {
    match profile {
        Some("bugfix") if id == "spec" => "diagnosis",
        p if id == "spec" && is_short(p) => "mini",
        _ => id,
    }
}

pub fn profile_name(p: &str) -> &'static str {
    any(&format!("in.profile.{p}")).unwrap_or_default()
}

/// The label that goes with a type of intent, from what was suggested.
pub fn type_for(profile: &str, was: &str, r#type: &str) -> String {
    match profile {
        _ if profile == was => r#type,
        "bugfix" => "fix",
        "refactor" => "refactor",
        _ if matches!(r#type, "fix" | "refactor") => "feat",
        _ => r#type,
    }
    .into()
}

/// Who did something, as the user knows them.
pub fn via_name(via: &str) -> String {
    match via {
        "ui" => t("in.via.ui").into(),
        "cli" => t("in.via.cli").into(),
        "outside" => t("rq.byHand").into(),
        "claude-code" => "Claude Code".into(),
        "codex" => "Codex".into(),
        "gemini" => "Gemini CLI".into(),
        "opencode" => "OpenCode".into(),
        "antigravity" => "Antigravity".into(),
        _ => line(via),
    }
}

pub fn text<'a>(v: &'a Value, name: &str) -> &'a str {
    v[name].as_str().unwrap_or_default()
}

pub fn when(at: &str, now: &Zoned) -> String {
    moment(at).map(|at| ago(&at, now)).unwrap_or_default()
}

pub fn duration(seconds: f64) -> String {
    let s = seconds.max(0.0).round() as u64;
    match s {
        0..60 => format!("{s} s"),
        60..3600 => format!("{} min {:02} s", s / 60, s % 60),
        _ => tv("fl.hours", &[("h", &(s / 3600)), ("m", &(s % 3600 / 60))]),
    }
}

// ---------- the conversation ----------

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Item {
    pub id: u64,
    pub kind: String,
    pub text: String,
    pub tool: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Live {
    pub agent: Option<String>,
    /// Who goes on: an agent's id, with ":terminal" when it works there.
    pub chosen: Option<String>,
    pub state: String,
    pub activity: Option<Item>,
    pub queued: Vec<String>,
    pub busy_elsewhere: bool,
    pub usage: Value,
    pub terminal: Option<String>,
    pub review: Value,
    pub api_key: bool,
    /// Why the last turn ended badly, from what is said of it in the conversation.
    #[serde(skip)]
    pub failure: Option<String>,
}
impl Live {
    pub fn is_running(&self) -> bool {
        matches!(self.state.as_str(), "running" | "stopping")
    }
    /// The chosen agent, wherever it works.
    pub fn who(&self) -> Option<&str> {
        self.chosen.as_deref().map(|c| c.trim_end_matches(":terminal"))
    }
    pub fn in_terminal(&self) -> bool {
        self.chosen.as_deref().is_some_and(|c| c.ends_with(":terminal"))
    }
}

/// What comes first on the page of an intent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    Nothing,
    /// This version does not have the stage.
    NotYet,
    Build,
    Others,
    Level,
    /// An agent is on it, inside Forge.
    Working,
    Questions,
    Document,
    Plan,
    /// The text it is made from is on another machine.
    Lost,
    Split,
    Triage,
    InTerminal,
    Paused,
    Elsewhere,
    Stalled,
    Ready,
}

pub fn next(i: &Intent, live: Option<&Live>, now: &Zoned) -> Next {
    let (stage, waits) = (&i.stage, i.waits_for());
    if i.invalid.is_some() || i.is_canceled() || i.children.is_some() {
        return Next::Nothing;
    }
    if !stage.available {
        return Next::NotYet;
    }
    if i.is_built() {
        return Next::Build;
    }
    if i.waits_before_spec() {
        return Next::Others;
    }
    if waits == "level" {
        return Next::Level;
    }
    if live.is_some_and(|l| l.is_running() && (waits.is_empty() || !l.review.is_null())) {
        return Next::Working;
    }
    match waits {
        "answers" => return Next::Questions,
        "prd" | "spec" => return Next::Document,
        "plan" => return Next::Plan,
        _ => {}
    }
    let lost = |d: Option<&Doc>| d.is_some_and(|d| !d.missing.is_null());
    // its own Spec that is not here is said where it is read
    let own = stage.id == "spec" && !lost(i.requirements.as_ref());
    if stage.id != "prd" && !own && (lost(i.requirements.as_ref()) || lost(i.spec.as_ref())) {
        return Next::Lost;
    }
    if waits == "split" && !i.split.is_null() {
        return Next::Split;
    }
    if stage.id == "triage" && matches!(stage.state.as_str(), "waiting" | "pending") && i.proposal.is_some() {
        return Next::Triage;
    }
    let running = stage.state == "running";
    if let Some(l) = live {
        if l.terminal.is_some() {
            return Next::InTerminal;
        }
        if running && l.state != "none" && !l.busy_elsewhere {
            return Next::Paused;
        }
    }
    match (running, i.is_stalled(now)) {
        (true, true) => Next::Stalled,
        (true, false) => Next::Elsewhere,
        _ => Next::Ready,
    }
}

/// The projects' intents, a divided one with its own under it. Those that wait for the user go first, those that are
/// over go last.
pub fn grouped(all: &[Intent]) -> Vec<(&Intent, Vec<&Intent>)> {
    let parent = |i: &Intent| {
        let p = i.parent.as_ref()?;
        all.iter().find(|x| x.project == i.project && x.r#ref == p.r#ref)
    };
    let mut out: Vec<(&Intent, Vec<&Intent>)> = Vec::new();
    for i in all {
        let top = parent(i).unwrap_or(i);
        if out.iter().any(|(x, _)| x.key() == top.key()) {
            continue;
        }
        let of = |c: &&Intent| c.project == top.project && c.parent.as_ref().is_some_and(|p| p.r#ref == top.r#ref);
        let mut under: Vec<&Intent> = all.iter().filter(of).collect();
        under.sort_by(|a, b| {
            let order = |i: &Intent| (i.phase, i.order.unwrap_or(1e9));
            order(a).partial_cmp(&order(b)).unwrap_or(std::cmp::Ordering::Equal)
        });
        out.push((top, under));
    }
    let place = |(i, under): &(&Intent, Vec<&Intent>)| {
        let waits = i.needs_you || under.iter().any(|c| c.needs_you && !c.is_canceled());
        let over = i.is_canceled() || i.standing() == Standing::Done;
        (over, !waits || over)
    };
    out.sort_by_key(place);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn intent(more: Value) -> Intent {
        let mut v = json!({ "id": "0001", "ref": "0001-x", "project": "p", "status": "active",
            "stage": { "id": "triage", "state": "pending", "waitingFor": null, "available": true } });
        for (k, x) in more.as_object().unwrap() {
            v[k] = x.clone();
        }
        Intent::read(&v)
    }
    fn stage(id: &str, state: &str, waits: Option<&str>) -> Value {
        json!({ "id": id, "state": state, "waitingFor": waits, "available": true })
    }

    #[test]
    fn what_comes_first_follows_what_the_intent_waits_for() {
        let now = crate::text::now();
        let proposal = json!({ "profile": "bugfix", "type": "fix", "title": "x", "reason": "y" });
        let live = |state: &str| Live {
            state: state.into(),
            ..Live::default()
        };
        let quiet = json!({ "at": "2020-01-01T00:00:00Z" });
        let fresh = json!({ "at": now.timestamp().to_string() });
        let lost = json!({ "missing": { "why": "repo" } });
        for (more, state, want) in [
            (json!({}), "none", Next::Ready),
            // a suggestion can be confirmed before anyone was opened
            (json!({ "proposal": proposal }), "none", Next::Triage),
            (json!({ "status": "canceled" }), "none", Next::Nothing),
            (json!({ "children": { "done": 0, "total": 2 } }), "none", Next::Nothing),
            (
                json!({ "stage": stage("interview", "waiting", Some("answers")) }),
                "running",
                Next::Questions,
            ),
            (
                json!({ "stage": stage("interview", "running", None) }),
                "running",
                Next::Working,
            ),
            (
                json!({ "stage": stage("interview", "running", None), "last": fresh }),
                "idle",
                Next::Paused,
            ),
            (
                json!({ "stage": stage("interview", "running", None), "last": fresh }),
                "none",
                Next::Elsewhere,
            ),
            (
                json!({ "stage": stage("interview", "running", None), "last": quiet }),
                "none",
                Next::Stalled,
            ),
            (
                json!({ "stage": stage("spec", "waiting", Some("level")) }),
                "running",
                Next::Level,
            ),
            (
                json!({ "stage": stage("spec", "pending", None), "held": true }),
                "none",
                Next::Others,
            ),
            (
                json!({ "stage": stage("plan", "pending", None), "requirements": lost }),
                "none",
                Next::Lost,
            ),
            (
                json!({ "stage": stage("spec", "running", None), "spec": lost, "last": fresh }),
                "none",
                Next::Elsewhere,
            ),
            (
                json!({ "stage": stage("closing", "waiting", Some("merge")) }),
                "none",
                Next::Build,
            ),
        ] {
            assert_eq!(next(&intent(more.clone()), Some(&live(state)), &now), want, "{more}");
        }
    }

    #[test]
    fn those_that_wait_go_first_with_their_own_under_them() {
        let one = |n: &str, more: Value| {
            let mut m = json!({ "id": n, "ref": n });
            for (k, x) in more.as_object().unwrap() {
                m[k] = x.clone();
            }
            intent(m)
        };
        let all = [
            one(
                "1",
                json!({ "stage": stage("closing", "done", None), "stages": [stage("closing", "done", None)] }),
            ),
            one("2", json!({})),
            one("3", json!({ "children": { "done": 0, "total": 2 } })),
            one("4", json!({ "parent": { "ref": "3" }, "phase": 2 })),
            one("5", json!({ "parent": { "ref": "3" }, "phase": 1, "needsYou": true })),
        ];
        let got: Vec<(String, Vec<String>)> = grouped(&all)
            .into_iter()
            .map(|(i, u)| (i.id.clone(), u.iter().map(|c| c.id.clone()).collect()))
            .collect();
        let s = |x: &[&str]| x.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            got,
            [("3".into(), s(&["5", "4"])), ("2".into(), s(&[])), ("1".into(), s(&[]))]
        );
        // one that cannot be read is there too
        assert!(
            Intent::read(&json!({ "id": "9", "ref": "9", "stages": 3 }))
                .invalid
                .is_some()
        );
    }
}
