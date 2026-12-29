//! Intents, the unit of the software factory: from an idea, a Forge task or an issue to what was built. In
//! `projects/<id>/work/<number>-<slug>/`:
//! - `intent.yaml`: the origin, the profile, the state of each stage, the decisions, the work plan;
//! - `issue.md`: the issue it started from, as it was then;
//! - `interview.yaml`, `prd.md`, `spec.md`, `reviews.yaml`, `units/`, `closing.yaml`: what came of each stage.
//!
//! Forge stores, validates and says where an intent stands; the thinking is the agent's.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{
    graph::{cycle_in, phases_of, relation_nodes},
    issues::{IssueSnapshot, fetch_issue, parse_issue_link, same_issue},
    repo_docs::{self, RepoDoc, Repos, is_branch, is_commit, is_location},
    reviews::with_reviews,
    types::*,
    units::{is_building, with_build},
};
use crate::{
    clock, config, disk,
    error::*,
    formats::yaml,
    lock::with_lock,
    projects::{activity, areas::is_loose, project, settings, tasks},
    re,
    text::{collate, cut, len, slug_cut, trim},
};

pub const TITLE_MAX: usize = 160;
pub const REASON_MAX: usize = 600;
const IDEA_MAX: usize = 20_000;
/// A title made from the idea, or by the agent.
const AUTO_TITLE: usize = 80;

// ---------- files ----------

pub fn check_project(home: &Path, project: &str) -> Result<()> {
    if is_loose(project) {
        return invalid("an intent needs a project; move the task to a project first");
    }
    project::existing(home, project).map(drop)
}
pub fn work_dir(home: &Path, project: &str) -> PathBuf {
    home.join("projects").join(project).join("work")
}
/// The number and the slug in the name of an intent's folder.
pub fn parts_of(folder: &str) -> Option<(&str, &str)> {
    let m = re!("^([0-9]{4,6})-([a-z0-9][a-z0-9-]{0,63})$").captures(folder)?;
    Some((m.get(1)?.as_str(), m.get(2)?.as_str()))
}
fn number_of(folder: &str) -> u32 {
    parts_of(folder).and_then(|(id, _)| id.parse().ok()).unwrap_or(0)
}
fn all_folders(home: &Path, project: &str) -> Vec<String> {
    let mut names = disk::names(&work_dir(home, project));
    names.retain(|n| parts_of(n).is_some());
    names
}
fn file_of(home: &Path, project: &str, folder: &str) -> PathBuf {
    work_dir(home, project).join(folder).join("intent.yaml")
}
/// Those with an intent in them.
fn folders(home: &Path, project: &str) -> Vec<String> {
    let mut all = all_folders(home, project);
    all.retain(|f| file_of(home, project, f).exists());
    all
}

fn has(v: &Value, keys: &[&str]) -> bool {
    keys.iter().all(|k| v[*k].is_string())
}
const STAMP: [&str; 3] = ["at", "via", "machine"];

/// Reads what a person or another version may have touched: refused with the reason instead of guessing.
fn parse(text: &str) -> Result<IntentFile> {
    match yaml::parse(text) {
        Ok(raw) => from_file(&raw),
        Err(e) => invalid(format!("intent.yaml is not valid YAML: {e}")),
    }
}
fn from_file(raw: &Value) -> Result<IntentFile> {
    let need = |good: bool, message: &str| {
        if good {
            Ok(())
        } else {
            invalid(format!("intent.yaml {message}"))
        }
    };
    let texts = |v: &Value| v.as_array().is_some_and(|a| a.iter().all(Value::is_string));
    let word = |v: &Value, what: &str| match v {
        Value::Null => Ok(None),
        v => v
            .as_str()
            .and_then(Profile::of)
            .map(Some)
            .map_or_else(|| invalid(format!("unknown {what} \"{}\"", said(Some(v)))), Ok),
    };
    need(raw.is_object(), "is empty")?;
    let newer = raw["schema"].as_f64().is_none_or(|n| n > 1.0);
    need(!newer, "was written by a newer Forge; update this one")?;
    need(raw["title"].as_str().is_some_and(|t| !t.is_empty()), "has no title")?;
    let origin = &raw["origin"];
    let complete = match origin["kind"].as_str() {
        Some("idea") => has(origin, &["text"]),
        Some("task") => has(origin, &["task", "title"]),
        Some("github" | "gitlab") => has(origin, &["url", "title"]) && origin["number"].is_number(),
        _ => return invalid("intent.yaml has no valid origin"),
    };
    let profile = word(&raw["profile"], "profile")?;
    need(complete, "has an incomplete origin")?;
    for k in ["created", "last"] {
        need(has(&raw[k], &STAMP), &format!("has no valid \"{k}\""))?;
    }

    let mut it = IntentFile {
        schema: 1,
        title: raw["title"].as_str().unwrap_or_default().into(),
        status: if raw["status"] == "canceled" {
            Status::Canceled
        } else {
            Status::Active
        },
        profile,
        work: raw["type"].as_str().and_then(WorkType::of),
        origin: loose(origin),
        parent: raw["parent"].as_str().map(Into::into),
        key: raw["key"].as_str().map(Into::into),
        order: whole(&raw["order"]),
        depends_on: loose_texts(&raw["depends_on"]),
        created: loose(&raw["created"]),
        made_by: raw["made_by"].as_str().map(Into::into),
        last: loose(&raw["last"]),
        released: is_given(&raw["released"]).then(|| loose(&raw["released"])),
        ..IntentFile::default()
    };

    need(raw["stages"].is_object(), "has no stages")?;
    for id in StageId::ALL {
        let Some(s) = raw["stages"].get(id.as_str()) else {
            continue;
        };
        if s["state"].as_str().and_then(State::of).is_none() {
            return invalid(format!("stage \"{id}\" has no valid state"));
        }
        it.stages.insert(*id, loose(s));
    }
    let is_kind = |v: &Value| {
        v["profile"].as_str().and_then(Profile::of).is_some() && v["type"].as_str().and_then(WorkType::of).is_some()
    };
    let p = &raw["proposal"];
    if has(p, &["title", "reason"]) && has(p, &STAMP) && is_kind(p) {
        it.proposal = Some(loose(p));
    }
    if let Some(s) = raw.get("split") {
        let item = |x: &Value| has(x, &["key", "title", "description"]) && is_kind(x) && x["depends_on"].is_array();
        let items = s["items"].as_array().is_some_and(|a| a.iter().all(item));
        let good = has(s, &["overview"]) && has(s, &STAMP) && s["version"].is_number() && items;
        need(good, "has an invalid split")?;
        it.split = Some(Split {
            items: loose_all(&s["items"]),
            ..loose(s)
        });
    }
    for kind in DocKind::ALL {
        let Some(docs) = raw["documents"].get(kind.as_str()) else {
            continue;
        };
        let is_good = |d: &Value| {
            has(d, &["hash"])
                && has(d, &STAMP)
                && d["version"].is_number()
                && d.get("commit").is_none_or(|c| c.as_str().is_some_and(is_commit))
                // a diagnosis or a mini-spec is made from no requirements
                && d.get("requirements").is_none_or(Value::is_number)
        };
        let what = match kind {
            DocKind::Prd => "requirements",
            DocKind::Spec => "Spec",
        };
        let good = docs.as_array().is_some_and(|a| !a.is_empty() && a.iter().all(is_good));
        need(good, &format!("has invalid versions of the {what}"))?;
        it.documents.insert(*kind, loose_all(docs));
    }
    if let Some(p) = raw.get("plan") {
        let unit = |u: &Value| {
            has(u, &["key", "title", "description"])
                && ["criteria", "repos", "depends_on"].iter().all(|k| texts(&u[*k]))
        };
        let units = p["units"].as_array().is_some_and(|a| a.iter().all(unit));
        let good = has(p, &STAMP) && p["version"].is_number() && p["spec"].is_number() && units;
        need(good, "has an invalid work plan")?;
        it.plan = Some(Plan {
            units: loose_all(&p["units"]),
            repos: loose_all(&p["repos"]),
            ..loose(p)
        });
    }
    if let Some(c) = raw.get("construction") {
        let fix = |u: &Value| has(u, &["key", "title", "description"]) && u["repos"].is_array();
        let good = has(c, &["at", "repo"])
            && c["mode"].as_str().and_then(BuildMode::of).is_some()
            && c["branch"].as_str().is_some_and(is_branch)
            && c.get("fixes")
                .is_none_or(|f| f.as_array().is_some_and(|a| a.iter().all(fix)));
        need(good, "has an invalid construction")?;
        it.construction = Some(Construction {
            fixes: loose_all(&c["fixes"]),
            ..loose(c)
        });
    }
    if let Some(p) = raw.get("participation") {
        let good = p["level"].as_str().and_then(Level::of).is_some();
        need(good, "has an invalid level of participation")?;
        it.participation = Some(loose(p));
    }
    if let Some(at) = raw.get("location").filter(|at| !at.is_null()) {
        need(is_location(at), "has an invalid location of the documents")?;
        it.location = Some(loose(at));
    }
    let decisions = raw["decisions"].as_array().into_iter().flatten();
    let decisions = decisions.filter(|d| has(d, &["what", "verdict", "at"]));
    it.decisions = decisions.map(loose).collect();
    Ok(it)
}
fn loose_texts(v: &Value) -> Vec<String> {
    let all = v.as_array().into_iter().flatten();
    all.filter_map(Value::as_str).map(Into::into).collect()
}

pub fn write_intent(home: &Path, project: &str, folder: &str, it: &IntentFile) -> Result<()> {
    let read = |raw: &Value| from_file(raw).unwrap_or_default();
    save(&file_of(home, project, folder), it, &["proposal", "plan"], read)
}

// ---------- the documents' files ----------

pub fn doc_file(home: &Path, project: &str, folder: &str, kind: DocKind) -> PathBuf {
    work_dir(home, project).join(folder).join(kind.file())
}
pub fn hash_of(text: &str) -> String {
    let hash = Sha256::digest(text.replace("\r\n", "\n"));
    let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    format!("sha256:{hex}")
}

/// A document as it is now.
#[derive(Debug, Clone, Default)]
pub struct Doc {
    /// The text, when it is not what the latest version recorded; a file that is gone changes nothing, since every version
    /// has its copy.
    pub outside: Option<String>,
    /// In a repo, and not on this machine yet.
    pub missing: Option<MissingWhy>,
    pub in_repo: Option<RepoDoc>,
}
#[derive(Debug, Clone, Default)]
pub struct Docs {
    pub prd: Doc,
    pub spec: Doc,
}
impl Docs {
    pub fn of(&self, kind: DocKind) -> &Doc {
        match kind {
            DocKind::Prd => &self.prd,
            DocKind::Spec => &self.spec,
        }
    }
    /// The document a stage needs and this machine does not have.
    pub fn unreadable(&self, stage: StageId) -> Option<DocKind> {
        unreadable(stage, self.prd.missing.is_some(), self.spec.missing.is_some())
    }
}
/// `prd`, `spec`: the text of each is not on this machine.
pub fn unreadable(stage: StageId, prd: bool, spec: bool) -> Option<DocKind> {
    match stage {
        StageId::Prd | StageId::Spec | StageId::Plan if prd => Some(DocKind::Prd),
        StageId::Spec | StageId::Plan if spec => Some(DocKind::Spec),
        _ => None,
    }
}

fn doc_of(home: &Path, project: &str, folder: &str, it: &IntentFile, repos: &Repos, kind: DocKind) -> Result<Doc> {
    let Some(last) = it.latest(kind) else {
        return Ok(Doc::default());
    };
    if let Some(at) = &it.location {
        let doc = repo_docs::doc_in_repo(repos, at, kind, last, hash_of)?;
        return Ok(Doc {
            outside: doc.outside.clone(),
            missing: doc.missing,
            in_repo: Some(doc),
        });
    }
    let file = doc_file(home, project, folder, kind);
    if !file.exists() {
        return Ok(Doc::default());
    }
    let text = disk::read(&file)?.replace("\r\n", "\n");
    Ok(Doc {
        outside: (hash_of(&text) != last.hash).then_some(text),
        ..Doc::default()
    })
}

/// The number of a document's latest version; one changed outside Forge is a version more. 0 without any.
pub fn latest_of(it: &IntentFile, kind: DocKind, docs: &Docs) -> i64 {
    it.latest(kind).map_or(0, |v| v.version) + i64::from(docs.of(kind).outside.is_some())
}

/// Every reader and writer takes the intent from here: an approval holds only for the text that was approved, and what was
/// made from an earlier version of the document before it goes back to the agent. What it is made from is compared by
/// version, so a text that is only missing on this machine changes nothing.
fn read_intent(home: &Path, project: &str, folder: &str, repos: &Repos) -> Result<(IntentFile, Docs)> {
    let mut it = parse(&disk::read(&file_of(home, project, folder))?)?;
    let docs = Docs {
        prd: doc_of(home, project, folder, &it, repos, DocKind::Prd)?,
        spec: doc_of(home, project, folder, &it, repos, DocKind::Spec)?,
    };
    for kind in DocKind::ALL {
        if let Some(s) = it.stages.get_mut(&(*kind).into())
            && docs.of(*kind).outside.is_some()
            && s.state == State::Done
        {
            s.state = State::Waiting;
            s.waiting_for = Some((*kind).into());
        }
    }
    let drop = |it: &mut IntentFile, id: StageId, waits: WaitingFor| {
        if let Some(s) = it.stages.get_mut(&id)
            && (s.state == State::Done || s.waiting_for == Some(waits))
        {
            *s = StageRecord {
                at: s.at.take(),
                ..StageRecord::default()
            };
        }
    };
    let from = it.latest(DocKind::Spec).and_then(|v| v.requirements);
    let prd = latest_of(&it, DocKind::Prd, &docs);
    if !it.is_short() && !(it.is_done(StageId::Prd) && from == Some(prd)) {
        drop(&mut it, StageId::Spec, WaitingFor::Spec);
    }
    let spec = latest_of(&it, DocKind::Spec, &docs);
    if !(it.is_done(StageId::Spec) && it.plan.as_ref().is_some_and(|p| p.spec == spec)) {
        drop(&mut it, StageId::Plan, WaitingFor::Plan);
    }
    Ok((it, docs))
}
/// One intent with its documents as they are now, for who reads their text.
pub fn read_one(home: &Path, project: &str, folder: &str) -> Result<(IntentFile, Docs)> {
    read_intent(home, project, folder, &Repos::new(home, project))
}

// ---------- views ----------

fn doc_view(it: &IntentFile, kind: DocKind, doc: &Doc, repos: &Repos) -> Result<Option<DocView>> {
    let mut versions = it.versions(kind).to_vec();
    let Some(last) = versions.last().cloned() else {
        return Ok(None);
    };
    let decided = it
        .last_decision(&kind.into())
        .filter(|d| d.version == Some(last.version));
    let with = |verdict: Verdict| decided.filter(|d| d.verdict == verdict).cloned();
    if doc.outside.is_some() {
        versions.push(DocVersion {
            version: last.version + 1,
            requirements: last.requirements.filter(|n| *n != 0),
            stamp: Stamp {
                via: OUTSIDE.into(),
                ..last.stamp.clone()
            },
            ..DocVersion::default()
        });
    }
    let place = |at: &DocLocation| -> Result<DocPlace> {
        Ok(DocPlace {
            name: repos.name(&at.repo)?,
            at: at.clone(),
        })
    };
    Ok(Some(DocView {
        version: last.version + i64::from(doc.outside.is_some()),
        versions,
        outside: doc.outside.is_some(),
        approved: with(Verdict::Approved).filter(|_| it.is_done(kind.into())),
        request: with(Verdict::Changes),
        location: it.location.as_ref().map(place).transpose()?,
        missing: doc.missing.map(|why| Missing {
            why,
            machine: last.stamp.machine,
        }),
        // `with_reviews` knows what goes on now
        review: ReviewView::default(),
    }))
}

fn plan_decision(it: &IntentFile, verdict: Verdict) -> Option<Decision> {
    let version = it.plan.as_ref()?.version;
    let last = it.last_decision(&What::Plan)?;
    (last.version == Some(version) && last.verdict == verdict).then(|| last.clone())
}

fn stage_views(it: &IntentFile) -> Vec<StageView> {
    use StageId::{Interview, Plan, Prd, Spec, Split, Triage};
    let (short, split) = (it.is_short(), it.stages.contains_key(&Split));
    // a divided intent has nothing after the split; the others have no split
    let shown = |id: &StageId| match id {
        Triage => true,
        Split => split,
        Interview | Prd | Plan => !split && !short,
        _ => !split,
    };
    // Exploration stops after the triage for now
    let run = it.profile != Some(Profile::Exploration);
    // the first question of the Spec, asked by Forge itself: it waits for the user before any agent
    let asks_level = run && !short && !split && it.is_done(Prd) && it.participation.is_none();
    let one = |id: StageId| {
        let own = it.stages.get(&id);
        let mut s = own.cloned().unwrap_or_default();
        if id == Spec && asks_level && s.state != State::Done {
            let at = s.at.or_else(|| it.stages.get(&Prd)?.at.clone());
            s = StageRecord {
                at,
                ..StageRecord::waiting(WaitingFor::Level, "")
            };
        }
        StageView {
            id,
            state: s.state,
            at: s.at,
            waiting_for: s.waiting_for.filter(|_| s.state == State::Waiting),
            reason: s.reason,
            available: run || matches!(id, Triage | Split),
        }
    };
    StageId::ALL.iter().copied().filter(shown).map(one).collect()
}
fn current(stages: &[StageView]) -> StageView {
    let open = |s: &&StageView| !matches!(s.state, State::Done | State::Skipped);
    stages.iter().find(open).or(stages.last()).cloned().unwrap_or_default()
}
/// The stage an intent is at, for who writes on it.
pub fn stage_of(it: &IntentFile) -> StageView {
    current(&stage_views(it))
}

/// Only what its name says; `with_relations` fills in the rest from the project's other intents.
fn named(folder: &str) -> Related {
    let (id, title) = parts_of(folder).unwrap_or((folder, folder));
    Related {
        name: folder.into(),
        id: id.into(),
        title: title.into(),
        status: Status::Missing,
        done: false,
    }
}

fn blank(project: &str, folder: &str) -> IntentView {
    let (id, slug) = parts_of(folder).unwrap_or_default();
    IntentView {
        id: id.into(),
        name: folder.into(),
        slug: slug.into(),
        project: project.into(),
        phase: 1,
        ..IntentView::default()
    }
}
fn view(project: &str, folder: &str, it: IntentFile, docs: &Docs, repos: &Repos) -> Result<IntentView> {
    let stages = stage_views(&it);
    let stage = current(&stages);
    let by_agent = Some(&it.created.stamp.via).filter(|via| !via.is_empty() && is_agent(via));
    let made_by = it.made_by.clone().or_else(|| by_agent.cloned());
    let calls = matches!(stage.state, State::Waiting | State::Blocked);
    Ok(IntentView {
        needs_you: it.status == Status::Active && calls,
        requirements: doc_view(&it, DocKind::Prd, &docs.prd, repos)?,
        participation: it.participation.as_ref().map(|p| p.level),
        spec: doc_view(&it, DocKind::Spec, &docs.spec, repos)?,
        plan_approved: plan_decision(&it, Verdict::Approved).filter(|_| it.is_done(StageId::Plan)),
        plan_request: plan_decision(&it, Verdict::Changes),
        title: it.title,
        status: it.status,
        profile: it.profile,
        work: it.work,
        origin: it.origin,
        stages,
        stage,
        proposal: it.proposal,
        split: it.split,
        plan: it.plan,
        construction: it.construction.map(|own| ConstructionView {
            own,
            ..ConstructionView::default()
        }),
        parent: it.parent.as_deref().filter(|p| !p.is_empty()).map(named),
        key: it.key,
        order: it.order,
        depends_on: it.depends_on.iter().map(|d| named(d)).collect(),
        released: it.released.is_some(),
        decisions: it.decisions,
        created: it.created,
        made_by,
        last: it.last,
        ..blank(project, folder)
    })
}
fn invalid_view(project: &str, folder: &str, reason: String) -> IntentView {
    let shown = StageId::ALL.iter().filter(|s| **s != StageId::Split);
    let stages: Vec<StageView> = shown
        .map(|id| StageView {
            id: *id,
            ..StageView::default()
        })
        .collect();
    let mut i = blank(project, folder);
    i.title.clone_from(&i.slug);
    i.stage = current(&stages);
    i.stages = stages;
    i.invalid = Some(reason);
    i
}
fn load(home: &Path, project: &str, folder: &str, repos: &Repos) -> IntentView {
    let read = read_intent(home, project, folder, repos);
    match read.and_then(|(it, docs)| view(project, folder, it, &docs, repos)) {
        Ok(i) => with_build(home, with_reviews(home, i)),
        Err(e) => invalid_view(project, folder, e.message),
    }
}

/// Only the child knows its parent, and only the one that depends knows on what: titles, progress and phases come from
/// reading the project's intents together.
fn with_relations(mut all: Vec<IntentView>) -> Vec<IntentView> {
    let nodes: Vec<(String, Vec<String>)> = all
        .iter()
        .map(|i| (i.name.clone(), i.depends_on.iter().map(|d| d.name.clone()).collect()))
        .collect();
    let phases = phases_of(&nodes);
    let of = |parent: &str| -> Vec<&IntentView> {
        let is_child =
            |c: &&IntentView| c.status == Status::Active && c.parent.as_ref().is_some_and(|p| p.name == parent);
        all.iter().filter(is_child).collect()
    };
    let is_built = |i: &IntentView| i.stage_at(StageId::Closing).is_some_and(|s| s.state == State::Done);
    // a parent is never the child of another, so this goes one level down at most
    let is_done = |i: &IntentView| {
        if i.stage.id != StageId::Split {
            return is_built(i);
        }
        let children = of(&i.name);
        i.stage.state == State::Done && !children.is_empty() && children.iter().all(|c| is_built(c))
    };
    let known: HashMap<String, Related> = all
        .iter()
        .map(|i| {
            let about = Related {
                name: i.name.clone(),
                id: i.id.clone(),
                title: i.title.clone(),
                status: i.status,
                done: is_done(i),
            };
            (i.name.clone(), about)
        })
        .collect();
    let progress: Vec<Option<Progress>> = all
        .iter()
        .map(|i| {
            (i.stage.id == StageId::Split && i.stage.state == State::Done).then(|| {
                let children = of(&i.name);
                Progress {
                    total: children.len(),
                    done: children.iter().filter(|c| is_done(c)).count(),
                }
            })
        })
        .collect();
    for (i, children) in all.iter_mut().zip(progress) {
        for r in i.parent.iter_mut().chain(&mut i.depends_on) {
            if let Some(about) = known.get(&r.name) {
                r.clone_from(about);
            }
        }
        i.children = children;
        i.phase = phases.get(&i.name).copied().unwrap_or(1);
        let before = if i.is_short() { StageId::Triage } else { StageId::Prd };
        let approved = i.stage_at(before).is_some_and(|s| s.state == State::Done);
        i.held = approved && !i.released && i.depends_on.iter().any(|d| !d.done);
        if i.held && i.stage.waiting_for == Some(WaitingFor::Level) {
            // its Spec does not even ask its first question while it waits for others
            for s in i
                .stages
                .iter_mut()
                .filter(|s| s.id == StageId::Spec)
                .chain([&mut i.stage])
            {
                s.state = State::Pending;
                s.waiting_for = None;
            }
            i.needs_you = false;
        }
    }
    all
}

fn load_all(home: &Path, project: &str) -> Vec<IntentView> {
    let repos = Repos::new(home, project);
    let all = folders(home, project);
    with_relations(all.iter().map(|f| load(home, project, f, &repos)).collect())
}

/// Those waiting for the user first, then the latest activity.
fn sort(all: &mut [IntentView]) {
    all.sort_by_cached_key(|i| (!i.needs_you, -clock::parse(&i.last.at).unwrap_or(0)));
}
pub fn list_intents(home: &Path, project: &str) -> Result<Vec<IntentView>> {
    check_project(home, project)?;
    let mut all = load_all(home, project);
    sort(&mut all);
    Ok(all)
}
pub fn list_intents_across(home: &Path, projects: &[String]) -> Result<Vec<IntentView>> {
    let mut all = Vec::new();
    for p in projects {
        all.append(&mut list_intents(home, p)?);
    }
    sort(&mut all);
    Ok(all)
}

/// "0012" or "0012-slug" → the folder; an ambiguous number (two offline machines) lists the candidates.
pub fn folder_of(home: &Path, project: &str, name: &str) -> Result<String> {
    check_project(home, project)?;
    let wanted = trim(name).to_lowercase();
    if wanted.is_empty() {
        return invalid("the intent is required");
    }
    let mut hits = folders(home, project);
    if hits.contains(&wanted) {
        return Ok(wanted);
    }
    let id = re!("^[0-9]{1,6}$").is_match(&wanted).then(|| format!("{wanted:0>4}"));
    hits.retain(|f| parts_of(f).map(|p| p.0) == id.as_deref());
    match hits.as_slice() {
        [] => not_found(format!("no intent \"{name}\" in {project}")),
        [one] => Ok(one.clone()),
        many => invalid(format!(
            "\"{name}\" is more than one intent: {}; use the full name",
            many.join(", ")
        )),
    }
}

pub fn get_intent(home: &Path, project: &str, name: &str) -> Result<IntentView> {
    let folder = folder_of(home, project, name)?;
    let found = load_all(home, project).into_iter().find(|i| i.name == folder);
    found.map_or_else(|| not_found(format!("no intent \"{name}\" in {project}")), Ok)
}

/// The intents a divided one became, in the suggested order.
pub fn children_of(home: &Path, project: &str, name: &str) -> Result<Vec<IntentView>> {
    let folder = folder_of(home, project, name)?;
    let mut all = load_all(home, project);
    all.retain(|i| i.parent.as_ref().is_some_and(|p| p.name == folder));
    let place = |i: &IntentView| (i.phase, i.order.unwrap_or(1_000_000_000));
    all.sort_by(|a, b| place(a).cmp(&place(b)).then_with(|| collate(&a.name, &b.name)));
    Ok(all)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Found {
    pub project: String,
    #[serde(rename = "ref")]
    pub name: String,
}
/// An intent named without its project (the terminal, an agent): the only one with that number or name.
pub fn find_intent(home: &Path, name: &str) -> Result<Found> {
    let mut hits = Vec::new();
    for project in project::ids(home)? {
        match folder_of(home, &project, name) {
            Ok(name) => hits.push(Found { project, name }),
            Err(e) if e.code == Code::Invalid => return Err(e),
            Err(_) => {}
        }
    }
    if hits.len() > 1 {
        let projects: Vec<&str> = hits.iter().map(|h| h.project.as_str()).collect();
        return invalid(format!(
            "\"{name}\" exists in more than one project ({}); say which project",
            projects.join(", ")
        ));
    }
    hits.pop()
        .map_or_else(|| not_found(format!("no intent \"{name}\"")), Ok)
}

/// The intent a task started: the active one, else the latest. The task knows nothing of it.
pub fn intent_of_task(home: &Path, project: &str, task: &str) -> Result<Option<IntentView>> {
    if is_loose(project) {
        return Ok(None);
    }
    let mut mine = list_intents(home, project)?;
    mine.retain(|i| i.origin.task() == Some(task));
    let at = mine.iter().position(|i| i.status == Status::Active).unwrap_or(0);
    Ok((!mine.is_empty()).then(|| mine.swap_remove(at)))
}

/// The active intent that started from this issue.
pub fn intent_of_issue(home: &Path, project: &str, url: &str) -> Result<Option<IntentView>> {
    let from = |i: &IntentView| i.origin.issue().is_some_and(|(_, o)| same_issue(&o.url, url));
    let all = list_intents(home, project)?;
    Ok(all
        .into_iter()
        .find(|i| i.status == Status::Active && i.invalid.is_none() && from(i)))
}

/// The issue as it was imported, with its header; none without one.
pub fn read_issue(home: &Path, project: &str, name: &str) -> Result<Option<String>> {
    let folder = folder_of(home, project, name)?;
    let file = work_dir(home, project).join(folder).join("issue.md");
    Ok(if file.exists() { Some(disk::read(&file)?) } else { None })
}

/// The project's activity about this intent, newest first.
pub fn intent_history(home: &Path, project: &str, name: &str) -> Result<Vec<Value>> {
    let folder = folder_of(home, project, name)?;
    let mut all = activity::read(home, project, usize::MAX, None);
    all.retain(|e| e["ref"]["intent"] == folder.as_str());
    Ok(all)
}

// ---------- writes ----------

pub fn user(home: &Path) -> String {
    config::user_name(home).unwrap_or_default()
}
pub fn signed(home: &Path, by: &Actor) -> Signed {
    Signed {
        stamp: Stamp::now(home, by),
        who: user(home),
    }
}

/// The beginning of an idea as its title: its first sentence, without the markdown, cut at a word.
pub fn title_from(idea: &str) -> String {
    let clean = |l: &str| {
        let l = re!(r"^\s*(?:#{1,6}\s+|>\s*|(?:[-*+]|[0-9]+[.)])\s+(?:\[[ xX]\]\s+)?)+").replace(l, "");
        let l = re!(r"!?\[([^\]]*)\]\([^)]*\)").replace_all(&l, "$1");
        crate::text::one_line(&re!("[*`~]+").replace_all(&l, ""))
    };
    let line = idea.split('\n').map(clean).find(|l| re!(r"[\p{L}\p{N}]").is_match(l));
    let line = line.unwrap_or_default();
    let sentence = re!(r"^(.+?[.!?])(?:\s|$)").captures(&line);
    let sentence = sentence.and_then(|m| m.get(1)).map_or(line.as_str(), |m| m.as_str());
    let sentence = sentence.trim_end_matches(['.', ':', ';', ',']);
    if sentence.is_empty() {
        return "Idea".into();
    }
    if sentence.chars().count() <= AUTO_TITLE {
        return sentence.into();
    }
    let cut: String = sentence.chars().take(AUTO_TITLE - 1).collect();
    let word = re!(r"\s+\S*$").replace(&cut, "");
    format!("{}…", if word.is_empty() { &cut } else { &*word })
}
/// Nobody chose it: it is only the beginning of the idea, until an agent writes a better one.
fn is_auto_title(it: &IntentFile) -> bool {
    matches!(&it.origin, Origin::Idea { text } if it.title == title_from(text))
}

pub fn need_folder(home: &Path, project: &str) -> Result<()> {
    if settings::read(home, project)?.folder.is_some_and(|f| f.exists) {
        return Ok(());
    }
    invalid(
        "this project has no implementation folder on this machine, where the agent works; set it in the project's settings",
    )
}

#[derive(Debug, Clone, Serialize)]
pub struct Created {
    pub intent: IntentView,
    /// It was already in progress.
    pub existing: bool,
}
const ONE_ORIGIN: &str = "an intent has one origin: an idea, a task or an issue";

/// What the entries call. With an issue's link, the issue is read first, so a failure leaves no intent behind: that takes
/// seconds, and `issue_for` and `create_intent` do it in two steps.
pub fn start_intent(home: &Path, project: &str, input: &Value, by: &Actor) -> Result<Created> {
    let issue = issue_for(home, project, input)?;
    create_intent(home, project, input, by, issue.as_ref())
}
/// The issue the input names, as it is now, still with nothing written. None when it names none, or an intent already
/// started from it, which `create_intent` answers.
pub fn issue_for(home: &Path, project: &str, input: &Value) -> Result<Option<IssueSnapshot>> {
    if input["issue"].is_null() {
        return Ok(None);
    }
    check_project(home, project)?;
    need_folder(home, project)?;
    if is_given(&input["idea"]) || is_given(&input["task"]) {
        return invalid(ONE_ORIGIN);
    }
    let link = parse_issue_link(&input["issue"])?;
    if intent_of_issue(home, project, &link.url)?.is_some() {
        return Ok(None);
    }
    fetch_issue(home, project, &link).map(Some)
}

/// Creates an intent, or returns the one already in progress for the task or the issue. `profile` and `type` are given only
/// when the user already confirmed them in a conversation: the triage is then done.
pub fn create_intent(
    home: &Path,
    project: &str,
    input: &Value,
    by: &Actor,
    issue: Option<&IssueSnapshot>,
) -> Result<Created> {
    check_project(home, project)?;
    need_folder(home, project)?;
    if issue.is_none() && !input["issue"].is_null() {
        let link = parse_issue_link(&input["issue"])?;
        return match intent_of_issue(home, project, &link.url)? {
            Some(intent) => Ok(Created { intent, existing: true }),
            None => invalid("the issue was not read; try again"),
        };
    }
    if input.get("profile").is_some() != input.get("type").is_some() {
        return invalid("profile and type go together");
    }
    let kind = match (input.get("profile"), input.get("type")) {
        (Some(p), Some(t)) => Some((pick::<Profile>(p, "profile")?, pick::<WorkType>(t, "type")?)),
        _ => None,
    };
    let given = is_given(&input["title"])
        .then(|| one_line(&input["title"], "the title", TITLE_MAX))
        .transpose();
    let (title, origin) = if let Some(i) = issue {
        let title = given?.unwrap_or_else(|| cut(&i.title, TITLE_MAX).into());
        let from = IssueOrigin {
            url: i.url.clone(),
            number: i.number,
            title: i.title.clone(),
            imported: now(),
        };
        let origin = match i.kind {
            Host::Github => Origin::Github(from),
            Host::Gitlab => Origin::Gitlab(from),
        };
        (title, origin)
    } else if !input["task"].is_null() {
        if is_given(&input["idea"]) {
            return invalid(ONE_ORIGIN);
        }
        let all = tasks::board(home, project)?.tasks;
        let Some(task) = all.into_iter().find(|t| input["task"] == t.id.as_str()) else {
            return not_found(format!("no task \"{}\" in {project}", said(input.get("task"))));
        };
        let own = Some(task.title).filter(|t| !t.is_empty());
        let title = given?.unwrap_or_else(|| {
            let long = own.clone().unwrap_or_else(|| title_from(&task.body));
            cut(&long, TITLE_MAX).into()
        });
        let origin = Origin::Task {
            task: task.id,
            title: own.unwrap_or_else(|| title.clone()),
        };
        (title, origin)
    } else {
        let idea = match &input["idea"] {
            Value::Null => "",
            v => match v.as_str().filter(|s| len(s) <= IDEA_MAX) {
                Some(idea) => idea,
                None => return invalid(format!("the idea takes up to {IDEA_MAX} characters")),
            },
        };
        if trim(idea).is_empty() && !is_given(&input["title"]) {
            return invalid("say what you want to solve");
        }
        let title = given?.unwrap_or_else(|| title_from(idea));
        let text = trim(idea).into();
        (title, Origin::Idea { text })
    };

    with_lock(home, &format!("{project}.intents"), || {
        let parent = match &input["parent"] {
            Value::Null => None,
            v => Some(parent_of(home, project, v.as_str().unwrap_or_default())?),
        };
        let depends_on = match input.get("depends_on") {
            None => Vec::new(),
            Some(refs) => dependencies(home, project, None, refs, parent.as_deref())?,
        };
        let running = match (&origin, origin.issue()) {
            (Origin::Task { task, .. }, _) => intent_of_task(home, project, task)?,
            (_, Some((_, o))) => intent_of_issue(home, project, &o.url)?,
            _ => None,
        };
        if let Some(intent) = running.filter(|i| i.status == Status::Active) {
            return Ok(Created { intent, existing: true });
        }
        let order = match &parent {
            None => None,
            Some(p) => {
                let orders = children_of(home, project, p)?.into_iter().filter_map(|c| c.order);
                Some(1 + orders.max().unwrap_or(0).max(0))
            }
        };
        let by_user = signed(home, by);
        let at = &by_user.stamp;
        let triage = StageRecord::new(if kind.is_some() { State::Done } else { State::Pending }, &at.at);
        let decided = kind.map(|_| Decision {
            what: What::Triage,
            verdict: Verdict::Approved,
            who: by_user.who.clone(),
            stamp: at.clone(),
            ..Decision::default()
        });
        let data = IntentFile {
            title,
            profile: kind.map(|k| k.0),
            work: kind.map(|k| k.1),
            origin,
            parent,
            order,
            depends_on,
            stages: from_triage(triage),
            decisions: decided.into_iter().collect(),
            last: at.clone(),
            created: by_user,
            ..IntentFile::default()
        };
        let folder = write_new(home, project, data, by, issue.map(|i| i.text.as_str()))?;
        let intent = get_intent(home, project, &folder)?;
        Ok(Created {
            intent,
            existing: false,
        })
    })
}
/// The stages an intent starts with.
pub(super) fn from_triage(triage: StageRecord) -> std::collections::BTreeMap<StageId, StageRecord> {
    [
        (StageId::Triage, triage),
        (StageId::Interview, StageRecord::default()),
        (StageId::Prd, StageRecord::default()),
    ]
    .into()
}

/// Deleted ones, by when. Their numbers are not used again, so that an Undo finds its place free.
pub fn trashed_intents(home: &Path, project: &str) -> PathBuf {
    home.join("local").join("trash").join("intents").join(project)
}

/// A new folder with the next number, under the caller's lock. Numbers are never reused: canceled intents stay in `work/`.
pub fn write_new(home: &Path, project: &str, mut data: IntentFile, by: &Actor, issue: Option<&str>) -> Result<String> {
    let trash = trashed_intents(home, project);
    let deleted = disk::names(&trash)
        .into_iter()
        .flat_map(|t| disk::names(&trash.join(t).join("work")));
    let mut used: Vec<u32> = all_folders(home, project)
        .into_iter()
        .chain(deleted)
        .map(|f| number_of(&f))
        .collect();
    if let Some(place) = settings::read(home, project)?.documents {
        used.append(&mut repo_docs::numbers_in(&Repos::new(home, project), &place)?);
    }
    let next = 1 + used.into_iter().max().unwrap_or(0);
    let slug = Some(slug_cut(&data.title, 48)).filter(|s| !s.is_empty());
    let folder = format!("{next:04}-{}", slug.as_deref().unwrap_or("project"));
    let dir = work_dir(home, project).join(&folder);
    fs::create_dir_all(&dir)?;
    if let Some(issue) = issue.filter(|i| !i.is_empty()) {
        fs::write(dir.join("issue.md"), issue)?;
    }
    data.schema = 1;
    write_intent(home, project, &folder, &data)?;
    activity::log(
        home,
        project,
        json!({ "kind": "intent.created", "ref": {
            "intent": folder, "title": data.title, "via": by.via, "task": data.origin.task(),
        } }),
    );
    Ok(folder)
}

// ---------- relations, checked under the caller's lock ----------

/// A divided intent that can take one more delivery.
pub fn parent_of(home: &Path, project: &str, name: &str) -> Result<String> {
    let p = get_intent(home, project, name)?;
    if p.status == Status::Canceled {
        return invalid(format!("intent {} is canceled", p.id));
    }
    if p.stage.id != StageId::Split || p.stage.state != State::Done {
        return invalid(format!(
            "intent {} was not split; only a split intent takes other intents under it",
            p.id
        ));
    }
    Ok(p.name)
}

/// The full names of what `own` (none: one being created) may depend on. A dependency it already has stays valid even if
/// canceled meanwhile.
pub fn dependencies(
    home: &Path,
    project: &str,
    own: Option<&str>,
    refs: &Value,
    parent: Option<&str>,
) -> Result<Vec<String>> {
    let Some(refs) = refs.as_array() else {
        return invalid("depends_on is a list of intents");
    };
    let mut all = load_all(home, project);
    let me = all
        .iter()
        .position(|i| Some(i.name.as_str()) == own)
        .map(|at| all.remove(at));
    let had: Vec<&str> = me.iter().flat_map(|i| &i.depends_on).map(|d| d.name.as_str()).collect();
    let mut names: Vec<String> = Vec::new();
    for r in refs {
        let r = r.as_str().unwrap_or_default();
        let name = if had.contains(&r) {
            r.into()
        } else {
            folder_of(home, project, r)?
        };
        if !names.contains(&name) {
            names.push(name);
        }
    }
    let canceled = |n: &&String| {
        let is_off = |i: &IntentView| i.name == **n && i.status == Status::Canceled;
        !had.contains(&n.as_str()) && all.iter().any(is_off)
    };
    if let Some(n) = names.iter().find(canceled) {
        return invalid(format!("intent {} is canceled; nothing can depend on it", named(n).id));
    }
    // first, so a circle is told starting from it
    let me = IntentView {
        name: own.unwrap_or_default().into(),
        depends_on: names.iter().map(|n| named(n)).collect(),
        parent: parent.map(named),
        ..IntentView::default()
    };
    all.insert(0, me);
    if let Some(cycle) = cycle_in(&relation_nodes(&all)) {
        let name = |c: &String| {
            if c.is_empty() {
                "the new one".into()
            } else {
                named(c).id
            }
        };
        let around: Vec<String> = cycle.iter().map(name).collect();
        return invalid(format!("that would go around in a circle: {}", around.join(" → ")));
    }
    Ok(names)
}

/// What a write left.
#[derive(Debug, Clone)]
pub struct Changed {
    pub view: IntentView,
    pub folder: String,
}
/// Every other write: re-reads under the lock, changes, records who touched it last. `f` answers false when there is nothing
/// to write.
pub fn change(
    home: &Path,
    project: &str,
    name: &str,
    by: &Actor,
    f: impl FnOnce(&mut IntentFile, &str, &Docs) -> Result<bool>,
) -> Result<Changed> {
    change_if(home, project, name, by, false, f)
}
/// The same, for what does not change what is being built.
pub fn change_building(
    home: &Path,
    project: &str,
    name: &str,
    by: &Actor,
    f: impl FnOnce(&mut IntentFile, &str, &Docs) -> Result<bool>,
) -> Result<Changed> {
    change_if(home, project, name, by, true, f)
}
fn change_if(
    home: &Path,
    project: &str,
    name: &str,
    by: &Actor,
    building: bool,
    f: impl FnOnce(&mut IntentFile, &str, &Docs) -> Result<bool>,
) -> Result<Changed> {
    let folder = folder_of(home, project, name)?;
    with_lock(home, &format!("{project}.intents"), || {
        let (mut it, docs) = match read_one(home, project, &folder) {
            Ok(read) => read,
            Err(e) => return invalid(format!("{folder}: {}", e.message)),
        };
        if !building && is_building(home, project, &folder) {
            return invalid("agents are building this intent; stop the construction first");
        }
        if f(&mut it, &folder, &docs)? {
            it.last = Stamp::now(home, by);
            write_intent(home, project, &folder, &it)?;
        }
        let view = get_intent(home, project, &folder)?;
        Ok(Changed { view, folder })
    })
}
/// The trace of a change. `doc`: the document it is about.
pub fn log(home: &Path, project: &str, by: &Actor, kind: &str, r: &Changed, doc: Option<&str>, to: Option<String>) {
    let mut event = json!({ "kind": kind, "ref": {
        "intent": r.folder, "title": r.view.title, "via": by.via, "doc": doc,
    } });
    if let Some(to) = to {
        event["to"] = json!(to);
    }
    activity::log(home, project, event);
}

/// Out of the active list, readable, and back to the same stage when reopened.
pub fn cancel_intent(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let r = change_building(home, project, name, by, |it, _, _| {
        if it.status == Status::Canceled {
            return invalid("this intent is already canceled");
        }
        if stage_views(it)
            .iter()
            .any(|s| s.id == StageId::Closing && s.state == State::Done)
        {
            return invalid("this intent is done; there is nothing to cancel");
        }
        it.status = Status::Canceled;
        Ok(true)
    })?;
    log(home, project, by, "intent.canceled", &r, None, None);
    Ok(r.view)
}

pub fn reopen_intent(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let r = change(home, project, name, by, |it, folder, _| {
        if it.status == Status::Active {
            return invalid("this intent is not canceled");
        }
        let (other, what) = match (it.origin.task(), it.origin.issue()) {
            (Some(task), _) => (intent_of_task(home, project, task)?, "task"),
            (_, Some((_, o))) => (intent_of_issue(home, project, &o.url)?, "issue"),
            _ => (None, ""),
        };
        if let Some(other) = other.filter(|o| o.status == Status::Active && o.name != folder) {
            return Err(Error::new(
                Code::Exists,
                format!("its {what} already has another intent in progress: {}", other.name),
            ));
        }
        it.status = Status::Active;
        Ok(true)
    })?;
    log(home, project, by, "intent.reopened", &r, None, None);
    Ok(r.view)
}

// ---------- triage ----------

impl IntentFile {
    pub fn need_active(&self) -> Result<()> {
        if self.status == Status::Canceled {
            return invalid("this intent is canceled; the user can reopen it first");
        }
        Ok(())
    }
    fn need_triage(&self) -> Result<()> {
        self.need_active()?;
        let split = self.stages.contains_key(&StageId::Split);
        if !self.is_done(StageId::Triage) || can_retype(self.profile, self.construction.is_some(), split) {
            return Ok(());
        }
        let decided = if split {
            "split into several intents".into()
        } else {
            let profile = self.profile.map_or("null", Word::as_str);
            format!("{profile} · {}", self.work.map_or("null", Word::as_str))
        };
        invalid(format!("the triage is already decided: {decided}"))
    }
    /// A decision of the user on it, made now.
    pub fn decide(&mut self, by: &Signed, what: What, verdict: Verdict) -> &mut Decision {
        self.decisions.push(Decision {
            what,
            verdict,
            who: by.who.clone(),
            stamp: by.stamp.clone(),
            ..Decision::default()
        });
        let last = self.decisions.len() - 1;
        &mut self.decisions[last]
    }
}

/// An agent is at work on the current stage: a stage not started becomes `running`, one running shows it is alive. What
/// waits for the user is left exactly as it is.
pub fn start_stage(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let r = change_building(home, project, name, by, |it, folder, docs| {
        let stage = stage_of(it);
        // the construction and the closing only start by the user
        let by_user = matches!(stage.id, StageId::Construction | StageId::Closing);
        if it.status == Status::Canceled || !stage.available || by_user || docs.unreadable(stage.id).is_some() {
            return Ok(false);
        }
        if stage.id == StageId::Spec && get_intent(home, project, folder)?.waits_before_spec() {
            return Ok(false);
        }
        Ok(match stage.state {
            // what was asked to change stays in the decisions
            State::Pending | State::Changes => {
                it.set(stage.id, State::Running, now());
                true
            }
            state => state == State::Running,
        })
    })?;
    Ok(r.view)
}

fn title_in(input: &Value, max: usize) -> Result<Option<String>> {
    input.get("title").map(|t| one_line(t, "the title", max)).transpose()
}

/// The agent suggests, and the intent waits for the user. A new suggestion replaces the one still open.
pub fn propose_profile(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let profile: Profile = pick(&input["profile"], "profile")?;
    let work: WorkType = pick(&input["type"], "type")?;
    let reason = one_line(&input["reason"], "the reason", REASON_MAX)?;
    let title = title_in(input, AUTO_TITLE)?;
    let large = input["large"] == true;
    let r = change(home, project, name, by, |it, _, _| {
        it.need_triage()?;
        if let Some(title) = title.as_ref().filter(|_| is_auto_title(it)) {
            it.title.clone_from(title);
        }
        if large && it.parent.as_ref().is_some_and(|p| !p.is_empty()) {
            return invalid(ONE_LEVEL);
        }
        it.proposal = Some(Proposal {
            profile,
            work,
            title: title.unwrap_or_else(|| it.title.clone()),
            reason,
            large: large.then_some(true),
            stamp: Stamp::now(home, by),
        });
        it.wait(StageId::Triage, WaitingFor::Profile, now());
        Ok(true)
    })?;
    log(
        home,
        project,
        by,
        "intent.proposed",
        &r,
        None,
        Some(format!("{profile} · {work}")),
    );
    Ok(r.view)
}

/// The user's decision on the triage. It carries the profile and the type they saw, never "whatever is proposed now": a
/// suggestion that changed meanwhile cannot be approved by accident.
pub fn decide(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    if input["what"] != "triage" {
        return invalid("what is one of: triage");
    }
    match input.get("verdict").map(|v| v.as_str().unwrap_or_default()) {
        None | Some("approved") => {}
        Some("split") => return choose_split(home, project, name, input, by),
        Some(_) => return invalid("the verdict on the triage is one of: approved, split"),
    }
    let profile: Profile = pick(&input["profile"], "profile")?;
    let work: WorkType = pick(&input["type"], "type")?;
    let title = title_in(input, TITLE_MAX)?;
    let r = change(home, project, name, by, |it, _, _| {
        it.need_triage()?;
        let by = signed(home, by);
        // it goes on from what is known: the answers, the facts and the text stay, and are looked at again
        if it.profile.is_some_and(|p| p != profile) {
            let mut stages = from_triage(StageRecord::default());
            stages.append(&mut it.stages);
            stages.retain(|id, _| matches!(id, StageId::Triage | StageId::Interview | StageId::Prd));
            it.stages = stages;
            it.plan = None;
        }
        it.profile = Some(profile);
        it.work = Some(work);
        if let Some(title) = title {
            // the folder keeps its name, which every link uses
            it.title = title;
        }
        it.set(StageId::Triage, State::Done, &by.stamp.at);
        it.decide(&by, What::Triage, Verdict::Approved);
        Ok(true)
    })?;
    log(
        home,
        project,
        by,
        "intent.profile",
        &r,
        None,
        Some(format!("{profile} · {work}")),
    );
    Ok(r.view)
}

pub const ONE_LEVEL: &str = "this intent is already a delivery of a split one, and there is only one level; suggest adding another delivery to its parent instead";

/// The user divides the intent instead of giving it a profile: the split takes the place of the other stages.
fn choose_split(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let title = title_in(input, TITLE_MAX)?;
    let r = change(home, project, name, by, |it, _, _| {
        it.need_triage()?;
        if it.parent.as_ref().is_some_and(|p| !p.is_empty()) {
            return invalid(ONE_LEVEL);
        }
        let proposed = it
            .proposal
            .as_ref()
            .filter(|_| is_auto_title(it))
            .map(|p| p.title.clone());
        if let Some(title) = title.or(proposed) {
            it.title = title;
        }
        let by = signed(home, by);
        // it may have been a smaller type before
        it.plan = None;
        it.profile = None;
        it.work = None;
        it.stages.clear();
        it.set(StageId::Triage, State::Done, &by.stamp.at);
        it.set(StageId::Split, State::Pending, &by.stamp.at);
        it.decide(&by, What::Triage, Verdict::Split);
        Ok(true)
    })?;
    log(home, project, by, "intent.dividing", &r, None, None);
    Ok(r.view)
}
