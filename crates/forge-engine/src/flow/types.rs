//! The factory's vocabulary: what an intent is, in its files (`snake_case` keys) and as the entries see it (`camelCase`
//! views). Files can be changed by hand or come from another version: they are read with `loose`, and written with `save`,
//! which leaves what Forge does not know as it was.

use std::{collections::BTreeMap, fmt, fs, io::Write, path::Path, time::Duration};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

use super::{
    prd_text::{DiffLine, DocProblem},
    turn::{NewItem, Usage},
};
use crate::{clock, config, disk, error::*, formats::yaml, ids};

// ---------- words ----------

/// A closed list of words, as the files and the entries write them.
pub trait Word: Copy + Eq + 'static {
    const ALL: &'static [Self];
    fn as_str(self) -> &'static str;
    fn of(s: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|w| w.as_str() == s)
    }
}

macro_rules! words {
    ($($(#[$about:meta])* $name:ident { $($(#[$note:meta])* $word:ident = $text:literal),+ $(,)? })+) => {$(
        $(#[$about])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize)]
        pub enum $name { $($(#[$note])* #[serde(rename = $text)] $word),+ }
        impl Word for $name {
            const ALL: &'static [Self] = &[$(Self::$word),+];
            fn as_str(self) -> &'static str {
                match self { $(Self::$word => $text),+ }
            }
        }
        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }
    )+};
}

words! {
    Profile {
        Bugfix = "bugfix", Express = "express", Refactor = "refactor", #[default] Feature = "feature",
        Exploration = "exploration",
    }
    WorkType {
        #[default] Feat = "feat", Fix = "fix", Refactor = "refactor", Perf = "perf", Docs = "docs", Test = "test",
        Build = "build", Chore = "chore",
    }
    State {
        #[default] Pending = "pending", Running = "running", Waiting = "waiting", Changes = "changes",
        Blocked = "blocked", Done = "done", Skipped = "skipped",
    }
    /// In their order. `Split` takes the place of every stage after the triage in an intent divided into others.
    StageId {
        #[default] Triage = "triage", Split = "split", Interview = "interview", Prd = "prd", Spec = "spec",
        Plan = "plan", Construction = "construction", Closing = "closing",
    }
    WaitingFor {
        #[default] Profile = "profile", Answers = "answers", Split = "split", Issue = "issue", Prd = "prd",
        Level = "level", Spec = "spec", Plan = "plan", Unit = "unit", Commands = "commands",
        Evaluation = "evaluation", Merge = "merge",
    }
    /// The documents of an intent: its requirements and its Spec.
    DocKind { #[default] Prd = "prd", Spec = "spec" }
    /// How much of the technical decisions goes through the user: every one, only those with impact, or none. The Spec
    /// waits for their approval in any case.
    Level { #[default] All = "all", Impact = "impact", Auto = "auto" }
    /// Where issues and repos are, besides this machine.
    Host { #[default] Github = "github", Gitlab = "gitlab" }
    /// `OutOfScope`: the user left it out. `Unspecified`: they do not know yet, and it is decided later.
    Answered {
        #[default] Open = "open", Answered = "answered", OutOfScope = "out-of-scope", Unspecified = "unspecified",
    }
    /// `Auto`: a unit whose checks and review pass goes into the intent's branch by itself. `Review`: each one waits for
    /// the user.
    BuildMode { #[default] Auto = "auto", Review = "review" }
    BuildStep {
        #[default] Prepare = "prepare", Tests = "tests", Code = "code", Checks = "checks", Review = "review",
        Merge = "merge",
    }
    CloseStep { #[default] Review = "review", Checks = "checks", Evaluate = "evaluate", Merge = "merge" }
    /// A step of a unit or of the closing, in the log.
    FlowStep {
        #[default] Prepare = "prepare", Tests = "tests", Code = "code", Checks = "checks", Review = "review",
        Merge = "merge", Evaluate = "evaluate",
    }
    /// The points of view of a review.
    Lens { #[default] Spec = "spec", Code = "code", Tests = "tests" }
    /// Who is at work: it writes the acceptance tests, builds, or reviews; or Forge itself.
    BuildRole {
        Tests = "tests", Code = "code", ReviewSpec = "review-spec", ReviewCode = "review-code",
        ReviewTests = "review-tests", #[default] Forge = "forge",
    }
    /// Why a unit stopped. `Agent`: it could not run. `Baseline`: the checks fail before any change. `Green`: its tests pass
    /// before the work. `Spec`: what was agreed does not hold. `Attempts`: out of them. `Conflict`: with the intent's
    /// branch. `Failed`: in the closing, what was found is still there after the corrections.
    BlockWhy {
        Prepare = "prepare", Agent = "agent", Baseline = "baseline", Green = "green", NoTests = "no-tests",
        Spec = "spec", NotReproduced = "not-reproduced", Attempts = "attempts", Conflict = "conflict",
        #[default] Failed = "failed", Nothing = "nothing",
    }
    /// A line of the construction's log. `Begin`, `End`: an agent, or a command of Forge, at work. `Text`, `Tool`: what it
    /// said and did. `Step`: the unit is at `step`. `Back`: what failed sent it back. `Check`, `Finding`: what came of the
    /// checks and the reviews. `Commit`, `Merge`: what git has of it. `State`: of the unit. `Repo`: created or linked.
    /// `Decision`: of the user. `Note`: a sentence of Forge, by name.
    FlowKind {
        Begin = "begin", End = "end", Text = "text", Tool = "tool", Step = "step", Back = "back", Check = "check",
        Finding = "finding", Commit = "commit", Merge = "merge", State = "state", Repo = "repo",
        Decision = "decision", #[default] Note = "note",
    }
    /// `Link`: git has it, the project does not. `New`: to be created. `Files`: to be created over files that are there.
    /// `Missing`: of the project, with no folder here. `Inside`: in the folder of another one.
    RepoState {
        #[default] Ready = "ready", Link = "link", New = "new", Files = "files", Missing = "missing",
        Inside = "inside", Nowhere = "nowhere", Cannot = "cannot",
    }
    /// `Local`: Forge merges into the main branch here. `Mr`: the merge is done on GitHub or GitLab.
    MergeMode { #[default] Local = "local", Mr = "mr" }
    MergeState { #[default] Open = "open", Done = "done", Failed = "failed" }
    /// Why the text of a document is not here: the repo has no folder on this machine (or left the project), or it has,
    /// without the commit yet.
    MissingWhy { #[default] Repo = "repo", Commit = "commit" }
    /// What the agent that wrote a document did with a finding.
    OutcomeState { #[default] Fixed = "fixed", Kept = "kept" }
    /// `Due`: to be done before the user reads the document. `Answering`: the agent that wrote it deals with what was found.
    ReviewState {
        #[default] None = "none", Due = "due", Running = "running", Answering = "answering", Failed = "failed",
        Stopped = "stopped", Done = "done",
    }
    Status { #[default] Active = "active", Canceled = "canceled", Missing = "missing" }
    /// Where an intent stands for the user, in the lists and on Home.
    Standing { Done = "done", Waiting = "waiting", Running = "running", Ready = "ready", #[default] Later = "later" }
    /// `None`: never ran here. `Interrupted`: Forge restarted in the middle of a turn.
    LiveState {
        #[default] None = "none", Running = "running", Stopping = "stopping", Idle = "idle", Stopped = "stopped",
        Failed = "failed", Interrupted = "interrupted",
    }
}

/// The work unit Forge makes from the document of a short profile; with a number when an earlier one is already built.
pub const SHORT_UNIT: &str = "change";
/// That agents make by themselves before the user decides.
pub const ATTEMPTS: u32 = 3;
pub const FIX_ROUNDS: u32 = 2;
/// The `unit` of what the log says of the closing.
pub const CLOSING: &str = "_closing";
/// Who made a version of a document when its file was changed by hand.
pub const OUTSIDE: &str = "outside";

impl Profile {
    /// These go through one document, written and read in one go: the diagnosis of a Bugfix, the mini-spec of the others.
    /// It takes the place of the Spec, holds its own acceptance criteria, and is built as a single work unit.
    pub fn is_short(self) -> bool {
        matches!(self, Self::Bugfix | Self::Express | Self::Refactor)
    }
}
pub fn is_short(profile: Option<Profile>) -> bool {
    profile.is_some_and(Profile::is_short)
}
impl From<DocKind> for StageId {
    fn from(kind: DocKind) -> Self {
        match kind {
            DocKind::Prd => Self::Prd,
            DocKind::Spec => Self::Spec,
        }
    }
}
impl From<DocKind> for WaitingFor {
    fn from(kind: DocKind) -> Self {
        match kind {
            DocKind::Prd => Self::Prd,
            DocKind::Spec => Self::Spec,
        }
    }
}
impl From<Lens> for BuildRole {
    fn from(lens: Lens) -> Self {
        match lens {
            Lens::Spec => Self::ReviewSpec,
            Lens::Code => Self::ReviewCode,
            Lens::Tests => Self::ReviewTests,
        }
    }
}
impl From<BuildStep> for FlowStep {
    fn from(step: BuildStep) -> Self {
        Self::of(step.as_str()).unwrap_or_default()
    }
}
impl From<CloseStep> for FlowStep {
    fn from(step: CloseStep) -> Self {
        Self::of(step.as_str()).unwrap_or_default()
    }
}

/// The name of a stage, for the entries: the Spec of a short profile has another.
pub fn stage_key(profile: Option<Profile>, id: StageId) -> &'static str {
    match (id, profile) {
        (StageId::Spec, Some(Profile::Bugfix)) => "diagnosis",
        (StageId::Spec, p) if is_short(p) => "mini",
        _ => id.as_str(),
    }
}

// ---------- who ----------

/// Who is calling: "ui", "cli" or the agent's name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Actor {
    pub via: String,
}
impl Actor {
    pub fn new(via: impl Into<String>) -> Self {
        Self { via: via.into() }
    }
    pub fn is_agent(&self) -> bool {
        is_agent(&self.via)
    }
}
/// The app and the terminal are the user's own hands.
pub fn is_agent(via: &str) -> bool {
    via != "ui" && via != "cli"
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Stamp {
    pub at: String,
    pub via: String,
    pub machine: String,
}
impl Stamp {
    pub fn now(home: &Path, by: &Actor) -> Self {
        Self {
            at: now(),
            via: by.via.clone(),
            machine: config::machine_name(home),
        }
    }
}
pub fn now() -> String {
    clock::iso_local(&clock::now())
}
/// A stamp with the user's name.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Signed {
    #[serde(flatten)]
    pub stamp: Stamp,
    pub who: String,
}

// ---------- intent.yaml ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Origin {
    Idea { text: String },
    Task { task: String, title: String },
    Github(IssueOrigin),
    Gitlab(IssueOrigin),
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct IssueOrigin {
    pub url: String,
    pub number: i64,
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub imported: String,
}
impl Default for Origin {
    fn default() -> Self {
        Self::Idea { text: String::new() }
    }
}
impl Origin {
    pub fn issue(&self) -> Option<(Host, &IssueOrigin)> {
        match self {
            Self::Github(i) => Some((Host::Github, i)),
            Self::Gitlab(i) => Some((Host::Gitlab, i)),
            _ => None,
        }
    }
    pub fn task(&self) -> Option<&str> {
        match self {
            Self::Task { task, .. } => Some(task),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct StageRecord {
    pub state: State,
    pub at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<WaitingFor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}
impl StageRecord {
    pub fn new(state: State, at: impl Into<String>) -> Self {
        Self {
            state,
            at: Some(at.into()),
            ..Self::default()
        }
    }
    pub fn waiting(what: WaitingFor, at: impl Into<String>) -> Self {
        Self {
            waiting_for: Some(what),
            ..Self::new(State::Waiting, at)
        }
    }
}

/// What a decision is about. One this version does not know stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    #[default]
    Triage,
    Split,
    Issue,
    Prd,
    Level,
    Spec,
    Plan,
    Unit,
    Evaluation,
    Merge,
    #[serde(untagged)]
    Other(String),
}
impl From<DocKind> for What {
    fn from(kind: DocKind) -> Self {
        match kind {
            DocKind::Prd => Self::Prd,
            DocKind::Spec => Self::Spec,
        }
    }
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    #[default]
    Approved,
    Changes,
    Refused,
    Split,
    One,
    #[serde(untagged)]
    Other(String),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Decision {
    pub what: What,
    /// The key of the work unit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    pub verdict: Verdict,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<Level>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// The text it was about, when the documents are in a repo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    pub who: String,
    #[serde(flatten)]
    pub stamp: Stamp,
}

/// What the agent suggested in the triage, until and after the user decides.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Proposal {
    pub profile: Profile,
    #[serde(rename = "type")]
    pub work: WorkType,
    pub title: String,
    pub reason: String,
    /// Several deliveries in one: the agent suggests dividing it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub large: Option<bool>,
    #[serde(flatten)]
    pub stamp: Stamp,
}

/// One delivery of a split.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SplitItem {
    pub key: String,
    pub title: String,
    pub description: String,
    pub profile: Profile,
    #[serde(rename = "type")]
    pub work: WorkType,
    pub reason: String,
    /// Keys of other items.
    pub depends_on: Vec<String>,
    /// The child's folder name, once it exists.
    pub created: Option<String>,
    /// The agent that proposed it; none when the user added it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_by: Option<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Split {
    pub version: i64,
    pub overview: String,
    pub items: Vec<SplitItem>,
    #[serde(flatten)]
    pub stamp: Stamp,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmed: Option<String>,
}

/// One work unit of the plan: a piece that can be demonstrated when it is done. Without criteria, it prepares others.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlanUnit {
    pub key: String,
    pub title: String,
    /// What can be demonstrated when it is done.
    pub description: String,
    /// C1, C2… of the requirements.
    pub criteria: Vec<String>,
    /// By name; empty in a project without them.
    pub repos: Vec<String>,
    /// Keys of other units.
    pub depends_on: Vec<String>,
}
/// A repo the plan asks for and the project does not have yet, created (or only linked, when git already has it) at the
/// start of the construction.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlanRepo {
    pub name: String,
    /// From the project's folder, "." being that one; or a full path the user chose.
    pub folder: String,
    /// Also there, private; only the user can ask for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<Host>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Plan {
    pub version: i64,
    /// The version of the Spec it was made from.
    pub spec: i64,
    pub units: Vec<PlanUnit>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub repos: Vec<PlanRepo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(flatten)]
    pub stamp: Stamp,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DocVersion {
    pub version: i64,
    pub hash: String,
    /// Where its text is, when the documents are in a repo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// What changed, in the words of whoever submitted it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// For a version of the Spec, the version of the requirements it was made from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirements: Option<i64>,
    #[serde(flatten)]
    pub stamp: Stamp,
}
/// The documents in one of the project's repos: its key (host/owner/name), the intent's branch and the folder.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DocLocation {
    pub repo: String,
    pub branch: String,
    pub path: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Participation {
    pub level: Level,
    pub who: String,
    #[serde(flatten)]
    pub stamp: Stamp,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Construction {
    /// The key of the first one.
    pub repo: String,
    pub branch: String,
    pub who: String,
    #[serde(flatten)]
    pub stamp: Stamp,
    /// Those to create, when the approved plan did not say.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repos: Option<Vec<PlanRepo>>,
    pub mode: BuildMode,
    /// Work units that the closing asked for, beside the plan the user approved.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fixes: Vec<PlanUnit>,
}

/// `intent.yaml`; its number and slug are the folder's name.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct IntentFile {
    pub schema: u32,
    pub title: String,
    pub status: Status,
    pub profile: Option<Profile>,
    #[serde(rename = "type")]
    pub work: Option<WorkType>,
    pub origin: Origin,
    /// Other intents of the project are named by their folder: a number alone can repeat between offline machines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// The item of the parent's split it came from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// Only a suggestion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    pub stages: BTreeMap<StageId, StageRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proposal: Option<Proposal>,
    /// Every version of each, the latest last.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub documents: BTreeMap<DocKind, Vec<DocVersion>>,
    /// Set with the first version; without it they are in the home.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<DocLocation>,
    pub decisions: Vec<Decision>,
    pub created: Signed,
    /// The agent that wrote it, when the user confirmed its creation (a delivery of a split).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_by: Option<String>,
    pub last: Stamp,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split: Option<Split>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub participation: Option<Participation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<Plan>,
    /// Set when the user starts it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub construction: Option<Construction>,
    /// Goes on without waiting for what it depends on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub released: Option<Signed>,
}
impl IntentFile {
    pub fn state(&self, id: StageId) -> Option<State> {
        self.stages.get(&id).map(|s| s.state)
    }
    pub fn is_done(&self, id: StageId) -> bool {
        self.state(id) == Some(State::Done)
    }
    pub fn waits_for(&self, id: StageId) -> Option<WaitingFor> {
        self.stages.get(&id)?.waiting_for
    }
    pub fn set(&mut self, id: StageId, state: State, at: impl Into<String>) {
        self.stages.insert(id, StageRecord::new(state, at));
    }
    pub fn wait(&mut self, id: StageId, what: WaitingFor, at: impl Into<String>) {
        self.stages.insert(id, StageRecord::waiting(what, at));
    }
    pub fn versions(&self, kind: DocKind) -> &[DocVersion] {
        self.documents.get(&kind).map_or(&[], Vec::as_slice)
    }
    /// The latest recorded.
    pub fn latest(&self, kind: DocKind) -> Option<&DocVersion> {
        self.versions(kind).last()
    }
    pub fn last_decision(&self, what: &What) -> Option<&Decision> {
        self.decisions.iter().rfind(|d| d.what == *what)
    }
    pub fn is_short(&self) -> bool {
        is_short(self.profile)
    }
}

// ---------- interview.yaml ----------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Question {
    /// Q1, Q2… across the rounds.
    pub id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
    pub recommended: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    pub state: Answered,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub who: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub previous: Vec<PastAnswer>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PastAnswer {
    pub answer: String,
    pub at: String,
    pub via: String,
}
/// What the user added on their own, beside the answers.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RoundComment {
    pub text: String,
    pub who: String,
    pub at: String,
    pub via: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Round {
    pub at: String,
    pub via: String,
    pub stage: StageId,
    pub questions: Vec<Question>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<RoundComment>,
}
/// What the agent found out by itself, apart from what the user decided.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Fact {
    pub id: String,
    pub text: String,
    /// "origin", a link, or a file of the project, from its folder, with the line when there is one ("src/a.ts:42").
    pub source: String,
    pub at: String,
    pub via: String,
    /// Only for those of the Spec.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<StageId>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Interview {
    pub schema: u32,
    pub rounds: Vec<Round>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub facts: Vec<Fact>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Criterion {
    pub id: String,
    pub text: String,
}

// ---------- the review by another agent (reviews.yaml) ----------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Finding {
    /// F1, F2… in its review.
    pub id: String,
    pub section: i64,
    pub serious: bool,
    pub problem: String,
    pub evidence: String,
    pub suggestion: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Outcome {
    pub state: OutcomeState,
    pub note: String,
    pub at: String,
    /// The one with the correction.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<i64>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Review {
    pub doc: DocKind,
    /// That it read.
    pub version: i64,
    /// For a Spec, the version of the requirements it was made from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirements: Option<i64>,
    pub agent: String,
    /// When it ended.
    pub at: String,
    pub seconds: u64,
    pub machine: String,
    pub findings: Vec<Finding>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ReviewView {
    pub state: ReviewState,
    /// The one at work, or that failed.
    pub agent: Option<String>,
    pub since: Option<String>,
    pub failure: Option<String>,
    pub last: Option<Review>,
    pub count: usize,
    /// Findings of the last with no outcome, while the document can still change.
    pub open: usize,
}

// ---------- the construction (units/<key>.yaml) ----------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UnitCheck {
    pub name: String,
    pub ok: bool,
    pub seconds: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// Its name, when there is more than one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UnitFinding {
    pub lens: Lens,
    pub serious: bool,
    pub problem: String,
    pub evidence: String,
    pub suggestion: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UnitRun {
    pub role: BuildRole,
    pub agent: String,
    pub attempt: u32,
    pub at: String,
    pub seconds: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
}
/// What checks a repo, as the user confirmed it on this machine.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Commands {
    pub prepare: String,
    pub test: String,
    pub checks: Vec<String>,
}
/// The work of a unit in one repo.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UnitPart {
    /// Its key.
    pub repo: String,
    pub name: String,
    /// The intent's branch when it started.
    pub base: Option<String>,
    /// The commit with the acceptance tests.
    pub tests: Option<String>,
    /// What the preparation of the repo left in its folder, out of the commits.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<Vec<String>>,
    /// Each file of the acceptance tests, by hash.
    pub locked: Map<String, Value>,
    /// The last commit.
    pub head: Option<String>,
    /// The intent's branch with it.
    pub merged: Option<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Size {
    pub files: u64,
    pub added: u64,
    pub removed: u64,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Asked {
    pub text: String,
    pub at: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Block {
    pub why: BlockWhy,
    pub detail: String,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UnitRecord {
    pub key: String,
    /// The version of the plan it was started from.
    pub plan: i64,
    pub state: State,
    pub step: BuildStep,
    pub attempt: u32,
    /// The same name in each repo.
    pub branch: String,
    pub parts: Vec<UnitPart>,
    /// Of every part, joined by "+": what the user reads and approves.
    pub head: Option<String>,
    pub size: Option<Size>,
    pub checks: Vec<UnitCheck>,
    pub findings: Vec<UnitFinding>,
    pub runs: Vec<UnitRun>,
    pub started: Option<String>,
    pub ended: Option<String>,
    /// What the Spec marks as risky and it touches: it waits for the user in any mode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk: Option<String>,
    /// No command for tests, or no acceptance tests: it waits for the user too.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub untested: Option<bool>,
    /// A red test alone proves nothing here, and it waits for the user too: the repo's tests already failed (what came
    /// out), or part of the work was there before it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failing: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partly: Option<bool>,
    /// Repos that had no code: this unit starts them, and their commands wait for the user, by repo, as suggested.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub founding: Option<BTreeMap<String, Commands>>,
    /// What the agent has to correct in this attempt.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub back: Option<String>,
    /// The commits the user approved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approved: Option<String>,
    /// What the user asked for, the last time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asked: Option<Asked>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block: Option<Block>,
}

/// One line of the construction's log, written as it happens. Where everything stands is drawn from it, now or at any
/// moment of the past.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct FlowEvent {
    /// Its line.
    pub n: usize,
    pub at: String,
    /// Its key; `CLOSING` for the closing, and empty for what is of the whole construction.
    pub unit: String,
    pub role: BuildRole,
    pub kind: FlowKind,
    pub text: String,
    /// Of the unit, when it starts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<FlowStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<State>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attempt: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
}

// ---------- the closing (closing.yaml) ----------

/// What an agent saw of a criterion in the whole, for the user to check it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CriterionSeen {
    pub id: String,
    pub met: bool,
    pub evidence: String,
    pub how: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CriterionVerdict {
    pub id: String,
    pub ok: bool,
    pub note: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Evaluation {
    #[serde(flatten)]
    pub stamp: Stamp,
    pub who: String,
    pub head: String,
    pub criteria: Vec<CriterionVerdict>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClosingMerge {
    pub repo: String,
    pub name: String,
    pub mode: MergeMode,
    pub state: MergeState,
    /// The main branch.
    pub into: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pushed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClosingRecord {
    pub plan: i64,
    pub step: CloseStep,
    /// Of corrections.
    pub round: u32,
    /// What is being closed: the intent's branch in each repo, by key.
    pub heads: Map<String, Value>,
    /// The checks, on those.
    pub passed: bool,
    pub checks: Vec<UnitCheck>,
    pub findings: Vec<UnitFinding>,
    pub seen: Vec<CriterionSeen>,
    pub merges: Vec<ClosingMerge>,
    pub runs: Vec<UnitRun>,
    pub started: Option<String>,
    pub ended: Option<String>,
    /// Where the intent left the main branch, to see its change after the merge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forks: Option<Map<String, Value>>,
    /// The user goes on with what was found.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evaluation: Option<Evaluation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block: Option<Block>,
}

// ---------- views ----------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageView {
    pub id: StageId,
    pub state: State,
    pub at: Option<String>,
    pub waiting_for: Option<WaitingFor>,
    pub reason: Option<String>,
    pub available: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Related {
    #[serde(rename = "ref")]
    pub name: String,
    pub id: String,
    pub title: String,
    pub status: Status,
    pub done: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Missing {
    pub why: MissingWhy,
    /// That wrote it.
    pub machine: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct DocPlace {
    #[serde(flatten)]
    pub at: DocLocation,
    /// Of the repo.
    pub name: String,
}
/// A document of an intent, without its text.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct DocView {
    /// The latest.
    pub version: i64,
    pub versions: Vec<DocVersion>,
    /// The latest was changed outside Forge, and nobody decided on it yet.
    pub outside: bool,
    /// Of the latest, while it holds.
    pub approved: Option<Decision>,
    /// The changes asked for on the latest, until a new version comes.
    pub request: Option<Decision>,
    /// In a repo; none in the home.
    pub location: Option<DocPlace>,
    /// Their text cannot be read on this machine.
    pub missing: Option<Missing>,
    pub review: ReviewView,
}
/// The text of a version.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct DocRead {
    pub version: i64,
    pub latest: i64,
    /// Of the text, for a decision to say exactly what was read.
    pub hash: String,
    pub text: String,
    /// The first to the latest; one changed outside Forge is the last, still not recorded.
    pub versions: Vec<DocVersion>,
    /// Only what was changed outside Forge can have them.
    pub problems: Vec<DocProblem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compare: Option<i64>,
    /// From `compare` to `version`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<Vec<DiffLine>>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ConstructionView {
    #[serde(flatten)]
    pub own: Construction,
    pub running: bool,
    pub done: usize,
    pub total: usize,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub total: usize,
    pub done: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntentView {
    /// "0012"
    pub id: String,
    /// "0012-monthly-transactions", unique in the project.
    #[serde(rename = "ref")]
    pub name: String,
    pub slug: String,
    pub project: String,
    pub title: String,
    pub status: Status,
    pub profile: Option<Profile>,
    #[serde(rename = "type")]
    pub work: Option<WorkType>,
    pub origin: Origin,
    pub stages: Vec<StageView>,
    /// The first one not finished.
    pub stage: StageView,
    /// Waiting or blocked: the Home shows it.
    pub needs_you: bool,
    pub proposal: Option<Proposal>,
    pub split: Option<Split>,
    pub requirements: Option<DocView>,
    /// Chosen at the start of the Spec.
    pub participation: Option<Level>,
    pub spec: Option<DocView>,
    pub plan: Option<Plan>,
    pub construction: Option<ConstructionView>,
    /// Of the plan as it is, while it holds.
    pub plan_approved: Option<Decision>,
    /// The changes asked for on it, until a new version comes.
    pub plan_request: Option<Decision>,
    pub parent: Option<Related>,
    /// The item of the parent's split it came from.
    pub key: Option<String>,
    pub order: Option<i64>,
    pub depends_on: Vec<Related>,
    /// From the dependencies; those of one phase can run in parallel.
    pub phase: usize,
    pub released: bool,
    /// Requirements approved, and waiting for what it depends on.
    pub held: bool,
    /// Only for a divided intent; canceled ones do not count.
    pub children: Option<Progress>,
    pub decisions: Vec<Decision>,
    pub created: Signed,
    /// The agent that created it; none: the user.
    pub made_by: Option<String>,
    pub last: Stamp,
    /// The file cannot be read, and why.
    pub invalid: Option<String>,
}

/// An agent at work that has said nothing for this long may have stopped. Computed when shown, never stored.
pub const STALLED: Duration = Duration::from_secs(15 * 60);

impl IntentView {
    pub fn stage_at(&self, id: StageId) -> Option<&StageView> {
        self.stages.iter().find(|s| s.id == id)
    }
    /// What was built is in the main branch: nothing is left to do or to cancel.
    pub fn is_closed(&self) -> bool {
        self.stage.id == StageId::Closing && self.stage.state == State::Done
    }
    pub fn is_short(&self) -> bool {
        is_short(self.profile)
    }
    /// `now`: milliseconds since 1970.
    pub fn is_stalled(&self, now: i64) -> bool {
        self.invalid.is_none()
            && self.status == Status::Active
            && self.stage.state == State::Running
            && clock::parse(&self.last.at).is_some_and(|at| now - at >= STALLED.as_millis() as i64)
    }
    /// What it still waits for before its Spec, whatever stage it is in.
    pub fn unmet(&self) -> Vec<&Related> {
        let open = self.depends_on.iter().filter(|d| !d.done);
        open.filter(|_| !self.released).collect()
    }
    /// It stops before its Spec until what it depends on is done, or the user lets it go on. One already started goes on.
    pub fn waits_before_spec(&self) -> bool {
        self.held && self.stage.id == StageId::Spec && self.stage.state == State::Pending && self.spec.is_none()
    }
    pub fn doc(&self, kind: DocKind) -> Option<&DocView> {
        match kind {
            DocKind::Prd => self.requirements.as_ref(),
            DocKind::Spec => self.spec.as_ref(),
        }
    }
    /// Agents have the document that waits for the user: another one reads it, or the one that wrote it corrects it.
    pub fn is_reviewing(&self) -> bool {
        DocKind::ALL
            .iter()
            .any(|k| self.stage.waiting_for == Some((*k).into()) && self.doc(*k).is_some_and(DocView::in_review))
    }
    pub fn standing(&self) -> Standing {
        // changes asked for are work for the agent, as much as a stage not started
        let ready = matches!(self.stage.state, State::Pending | State::Changes);
        if self.stage_at(StageId::Closing).is_some_and(|s| s.state == State::Done) {
            Standing::Done
        } else if self.needs_you {
            Standing::Waiting
        } else if self.stage.state == State::Running || self.is_reviewing() {
            Standing::Running
        } else if self.stage.available && ready && self.unmet().is_empty() {
            Standing::Ready
        } else {
            Standing::Later
        }
    }
    /// Every work unit there is to build: the plan's, and what the closing sent back.
    pub fn units(&self) -> Vec<&PlanUnit> {
        let plan = self.plan.iter().flat_map(|p| &p.units);
        plan.chain(self.construction.iter().flat_map(|c| &c.own.fixes))
            .collect()
    }
}
impl DocView {
    pub fn in_review(&self) -> bool {
        matches!(self.review.state, ReviewState::Running | ReviewState::Answering)
    }
}
/// Another type fits better, and nothing was built yet.
pub fn can_retype(profile: Option<Profile>, building: bool, split: bool) -> bool {
    profile.is_some_and(|p| p != Profile::Feature) && !building && !split
}

/// The open issues of one of the project's repos, or why they cannot be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IssueItem {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub labels: Vec<String>,
    pub updated: String,
    /// The active intent that started from it.
    pub intent: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IssueRepo {
    pub name: String,
    pub kind: Host,
    /// host/owner/name
    pub repo: String,
    pub issues: Vec<IssueItem>,
    pub error: Option<IssueError>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IssueError {
    pub code: &'static str,
    pub message: String,
    pub hint: Option<String>,
}

/// An agent, or a command, at work now.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct BuildNow {
    pub unit: String,
    pub role: BuildRole,
    pub agent: String,
    pub since: String,
    pub doing: String,
    pub tool: String,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct BuildRepo {
    /// None until it exists.
    pub key: Option<String>,
    pub name: String,
    pub path: String,
    /// When the plan creates it: from the project's folder, or a full path the user chose.
    pub folder: Option<String>,
    pub host: Option<Host>,
    pub state: RepoState,
    /// What goes in the first commit.
    pub files: Vec<String>,
    /// And what stays out of it.
    pub out: Vec<String>,
    /// The saved ones, or what the repo suggests.
    pub commands: Commands,
    /// By the user, on this machine.
    pub confirmed: bool,
    /// No code yet: its commands come with the first work unit.
    pub empty: bool,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct MergeWay {
    pub repo: String,
    pub name: String,
    pub into: String,
    /// What can be done with it, the suggested one first.
    pub modes: Vec<MergeMode>,
    pub remote: bool,
    /// Why the local one would not go through now.
    pub problem: Option<String>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct NamedFolder {
    pub name: String,
    pub path: String,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ClosingView {
    pub record: Option<ClosingRecord>,
    /// What the user evaluates.
    pub head: Option<String>,
    /// Where to try it.
    pub folders: Vec<NamedFolder>,
    pub ways: Vec<MergeWay>,
}
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub code: String,
    pub message: String,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct UnitView {
    pub unit: PlanUnit,
    pub record: Option<UnitRecord>,
    pub fix: bool,
}
/// What the app shows of the construction.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildView {
    pub repos: Vec<BuildRepo>,
    /// Why it cannot start here.
    pub problem: Option<Problem>,
    /// Whose commands wait for the user, by the repo's name.
    pub commands_for: Vec<String>,
    pub branch: String,
    /// Others review each unit.
    pub review: bool,
    pub running: bool,
    pub stopping: bool,
    pub units: Vec<UnitView>,
    pub now: Vec<BuildNow>,
    pub closing: ClosingView,
}

// ---------- an agent working inside Forge ----------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LiveItem {
    pub id: u64,
    pub at: String,
    #[serde(flatten)]
    pub item: NewItem,
}
/// Another agent reviewing a document, or the intent's own dealing with what that one found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LiveReview {
    pub doc: DocKind,
    pub agent: String,
    /// Running or answering.
    pub phase: ReviewState,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveView {
    /// Whose conversation it is.
    pub agent: Option<String>,
    /// Who goes on with the intent: an agent's id, with ":terminal" when it works there.
    pub chosen: Option<String>,
    pub state: LiveState,
    pub activity: Option<LiveItem>,
    /// Written while it works.
    pub queued: Vec<String>,
    /// Another agent, in a terminal, is on it now.
    pub busy_elsewhere: bool,
    pub usage: Option<Usage>,
    /// The terminal open in the app.
    pub terminal: Option<String>,
    /// This system can have one.
    pub can_terminal: bool,
    pub review: Option<LiveReview>,
    /// It answers with an API key, billed by use, and not with the user's plan.
    pub api_key: bool,
}
/// Who shows a terminal gets everything it wrote so far, then each piece.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalEvent {
    /// `first`: nobody had it before, so what the agent asked the terminal when it started has no answer yet.
    All {
        data: Vec<u8>,
        first: bool,
    },
    /// A piece can cut a character in half.
    Data {
        data: Vec<u8>,
    },
    End {
        code: Option<i32>,
        stopped: bool,
    },
    /// Another page shows it now.
    Taken,
}

// ---------- the files ----------

/// A record as a person or another version may have left it: what cannot be read is as if it were not there, and the rest
/// stays.
pub fn loose<T: Default + Serialize + DeserializeOwned>(v: &Value) -> T {
    if let Ok(whole) = T::deserialize(v) {
        return whole;
    }
    let (Value::Object(given), Ok(Value::Object(mut kept))) = (v, serde_json::to_value(T::default())) else {
        return T::default();
    };
    let reads = |m: &Map<String, Value>| T::deserialize(&Value::Object(m.clone())).is_ok();
    for (k, v) in given {
        let before = kept.insert(k.clone(), v.clone());
        if reads(&kept) {
            continue;
        }
        let mut list: Vec<Value> = Vec::new();
        for x in v.as_array().into_iter().flatten() {
            list.push(x.clone());
            kept.insert(k.clone(), json!(list));
            if !reads(&kept) {
                list.pop();
            }
        }
        match before {
            _ if !list.is_empty() => kept.insert(k.clone(), json!(list)),
            Some(v) => kept.insert(k.clone(), v),
            None => kept.shift_remove(k),
        };
    }
    T::deserialize(&Value::Object(kept)).unwrap_or_default()
}

/// Each of a list by itself, so that an odd one takes nothing else with it.
pub fn loose_all<T: Default + Serialize + DeserializeOwned>(v: &Value) -> Vec<T> {
    v.as_array().into_iter().flatten().map(loose).collect()
}

/// What a file says once `was`, read from it, became `now`: what Forge does not know stays, and so does the order of the
/// keys.
fn kept(raw: &Value, was: &Value, now: Value) -> Value {
    if now == *was {
        return raw.clone();
    }
    let same = |a: &Value, b: &Value| a == b || ["id", "key", "at"].iter().any(|k| a[k].is_string() && a[k] == b[k]);
    match (raw, was, now) {
        (Value::Object(raw), Value::Object(was), Value::Object(mut now)) => {
            let mut out = Map::new();
            for (k, v) in raw {
                match now.shift_remove(k) {
                    Some(x) => drop(out.insert(k.clone(), kept(v, was.get(k).unwrap_or(&Value::Null), x))),
                    None if !was.contains_key(k) => drop(out.insert(k.clone(), v.clone())),
                    None => {}
                }
            }
            // what the file does not say, and is as Forge takes it to be, stays unsaid
            out.extend(now.into_iter().filter(|(k, x)| was.get(k) != Some(x)));
            Value::Object(out)
        }
        (Value::Array(raw), Value::Array(was), Value::Array(now)) if raw.len() == was.len() => {
            let mut next = 0;
            let mut each = |x: Value| match (next..was.len()).find(|i| same(&was[*i], &x)) {
                Some(i) => {
                    next = i + 1;
                    kept(&raw[i], &was[i], x)
                }
                None => x,
            };
            now.into_iter().map(&mut each).collect()
        }
        (_, _, now) => now,
    }
}

/// Writes `now` over what the file says, which `read` understands. `whole`: keys that are written again as a whole when
/// they change.
pub(super) fn save<T: Serialize>(file: &Path, now: &T, whole: &[&str], read: impl Fn(&Value) -> T) -> Result<()> {
    let mut raw = read_file(file);
    let was = if raw.is_null() { Value::Null } else { json!(read(&raw)) };
    let now = json!(now);
    for k in whole.iter().filter(|k| was[**k] != now[**k]) {
        if let Some(v) = raw.get_mut(k) {
            *v = Value::Null;
        }
    }
    put(file, &format!("{}\n", yaml::stringify(&kept(&raw, &was, now))))
}
/// Null when it is not there or cannot be read.
pub(super) fn read_file(file: &Path) -> Value {
    let text = disk::read(file).ok();
    text.and_then(|t| yaml::parse(&t).ok()).unwrap_or_default()
}

/// The file whole or as it was, never half of it.
pub(super) fn put(file: &Path, text: &str) -> Result<()> {
    put_with(file, text, false)
}
/// The same, for the user's eyes only: what an agent said, the commands that run here.
pub(super) fn put_private(file: &Path, text: &str) -> Result<()> {
    put_with(file, text, true)
}
fn put_with(file: &Path, text: &str, private: bool) -> Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", ids::stamp()));
    let mut options = fs::OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    if private {
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    #[cfg(not(unix))]
    let _ = private;
    options.open(&tmp)?.write_all(text.as_bytes())?;
    Ok(fs::rename(&tmp, file)?)
}

// ---------- what comes in ----------

/// One of a closed list, or which ones there are.
pub fn pick<T: Word>(v: &Value, what: &str) -> Result<T> {
    pick_of(v, T::ALL, what)
}
pub fn pick_of<T: Word>(v: &Value, of: &[T], what: &str) -> Result<T> {
    let found = v.as_str().and_then(T::of).filter(|w| of.contains(w));
    found.map_or_else(
        || {
            let words: Vec<&str> = of.iter().map(|w| w.as_str()).collect();
            invalid(format!("{what} is one of: {}", words.join(", ")))
        },
        Ok,
    )
}
/// A text on one line, required.
pub fn one_line(v: &Value, what: &str, max: usize) -> Result<String> {
    let clean = v.as_str().map(crate::text::one_line).unwrap_or_default();
    if clean.is_empty() {
        return invalid(format!("{what} is required"));
    }
    if crate::text::len(&clean) > max {
        return invalid(format!("{what} takes up to {max} characters"));
    }
    Ok(clean)
}
/// Whether what was sent is this number, however it was written.
pub fn is_number(v: &Value, n: i64) -> bool {
    v.as_f64() == Some(n as f64)
}
/// What was sent, inside a sentence of Forge.
pub fn said(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(_)) => "[object Object]".into(),
        Some(Value::Array(a)) => {
            let each = |x: &Value| if x.is_null() { String::new() } else { said(Some(x)) };
            a.iter().map(each).collect::<Vec<_>>().join(",")
        }
        Some(v) => crate::text::json(v),
    }
}
pub fn whole(v: &Value) -> Option<i64> {
    v.as_f64().filter(|n| n.fract() == 0.0).map(|n| n as i64)
}
/// Given, and not empty.
pub fn is_given(v: &Value) -> bool {
    !(v.is_null() || *v == false || *v == "" || v.as_f64() == Some(0.0))
}
pub fn is_unit_key(s: &str) -> bool {
    crate::re!("^[a-z0-9][a-z0-9-]{0,39}$").is_match(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_keeps_what_forge_does_not_know() {
        let raw = json!({
            "mine": 1, "rounds": [
                { "at": "a", "stage": "spec", "x": 1, "questions": [{ "id": "Q1", "state": "open" }] },
                { "at": "b", "questions": [{ "id": "Q2", "state": "unspecified", "at": "t", "note": "n" }] },
            ], "schema": 1,
        });
        let mut now: Interview = loose(&raw);
        now.rounds.remove(0);
        now.rounds[0].questions[0].answer = Some("yes".into());
        now.rounds[0].questions[0].state = Answered::Answered;
        assert_eq!(
            kept(&raw, &json!(loose::<Interview>(&raw)), json!(now)).to_string(),
            r#"{"mine":1,"rounds":[{"at":"b","questions":[{"id":"Q2","state":"answered","at":"t","note":"n","answer":"yes"}]}],"schema":1}"#
        );
    }

    #[test]
    fn odd_values_do_not_take_the_rest_down() {
        let u: UnitRecord = loose(&json!({
            "key": "a", "state": "done", "attempt": "x", "runs": [{ "role": "code" }, { "role": "cook" }], "branch": "b",
        }));
        assert_eq!((u.state, u.attempt, u.runs.len()), (State::Done, 0, 1));
        let d: Decision = loose(&json!({ "what": "later", "verdict": "approved", "version": "2", "at": "x" }));
        assert_eq!(
            (d.what, d.version, d.stamp.at.as_str()),
            (What::Other("later".into()), None, "x")
        );
    }
}
