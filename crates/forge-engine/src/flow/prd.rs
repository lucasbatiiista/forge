//! The two documents of an intent, its requirements and its Spec: the agent submits the text, Forge checks it and keeps
//! every version, and the user approves one or asks for changes. In `projects/<id>/work/<intent>/`:
//! - `prd.md`, `spec.md`: the latest version, which the user can also edit by hand;
//! - `versions/prd-N.md`, `versions/spec-N.md`: each version as it was submitted;
//!
//! or, when the project keeps them in a repo, both on the intent's branch, each version a commit. Which version is the
//! latest, who made it and what was decided are in `intent.yaml`, never in the text: approving does not change the document.

use std::{
    path::{Path, PathBuf},
    rc::Rc,
};

use serde_json::Value;

use super::{
    intents::{
        Doc, Docs, change, doc_file, folder_of, get_intent, hash_of, latest_of, log, read_one, signed, stage_of,
        work_dir,
    },
    plan_list::placed,
    prd_text::{DocProblem, check_prd, check_short, check_spec, criteria_of, diff_lines, problem_text, section_text},
    repo_docs::{Head, Repo, Repos, Start, commit_text, head_of, missing_text, newest_of, text_at},
    reviews::need_no_review,
    types::*,
    units::is_built,
};
use crate::{
    disk,
    error::*,
    projects::{documents, settings},
    text::{len, one_line as on_one_line, trim, trim_end},
};

const TEXT_MAX: usize = 100_000;
const NOTE_MAX: usize = 600;
pub(super) const COMMENT_MAX: usize = 4_000;

impl DocKind {
    fn are(self) -> &'static str {
        match self {
            Self::Prd => "are",
            Self::Spec => "is",
        }
    }
}

/// Everything that is wrong with the text, for the caller to fix in one go.
fn refusal(kind: DocKind, problems: &[DocProblem]) -> Error {
    let have = if kind == DocKind::Prd { "have" } else { "has" };
    let how_many = match problems.len() {
        1 => "a problem".into(),
        n => format!("{n} problems"),
    };
    let line = |p: &DocProblem| format!("- {} · {}", p.code, problem_text(p));
    let lines: Vec<String> = problems.iter().map(line).collect();
    let message = format!("{} {have} {how_many}:\n{}", kind.name(), lines.join("\n"));
    Error::new(Code::Invalid, message)
}

fn version_file(home: &Path, project: &str, folder: &str, kind: DocKind, n: i64) -> PathBuf {
    let dir = work_dir(home, project).join(folder).join("versions");
    dir.join(format!("{kind}-{n}.md"))
}

/// `criteria`: of the approved requirements, for a Spec; none for a diagnosis or a mini-spec, which has its own.
fn problems_of(kind: DocKind, text: &str, criteria: Option<&[Criterion]>) -> Vec<DocProblem> {
    match (kind, criteria) {
        (DocKind::Prd, _) => check_prd(text),
        (DocKind::Spec, None) => check_short(text),
        (DocKind::Spec, Some(c)) => check_spec(text, &c.iter().map(|c| c.id.clone()).collect::<Vec<_>>()),
    }
}
fn need(kind: DocKind, text: &str, criteria: Option<&[Criterion]>) -> Result<()> {
    let problems = problems_of(kind, text, criteria);
    if problems.is_empty() {
        Ok(())
    } else {
        Err(refusal(kind, &problems))
    }
}

/// An intent being changed, with its documents.
struct Work<'a> {
    home: &'a Path,
    project: &'a str,
    folder: &'a str,
    docs: &'a Docs,
}
/// The repo and the branch as they are, for an intent whose documents are in one.
struct InRepo {
    repo: Rc<Repo>,
    head: Head,
}
/// What a version says beside its text.
#[derive(Default)]
struct About<'a> {
    note: Option<&'a str>,
    requirements: Option<i64>,
}

impl Work<'_> {
    fn repos(&self) -> Repos {
        Repos::new(self.home, self.project)
    }
    /// Where this intent's documents are, decided with the first version of its requirements: a change of the setting is
    /// for the next intents, and the Spec goes where the requirements are.
    fn place(&self, it: &mut IntentFile) -> Result<Option<InRepo>> {
        let (repo, branch) = if let Some(at) = &it.location {
            (self.repos().get(&at.repo)?, at.branch.clone())
        } else {
            let wanted = settings::read(self.home, self.project)?.documents;
            let Some(wanted) = wanted.filter(|_| it.documents.is_empty()) else {
                return Ok(None);
            };
            let repo = self.repos().need(&wanted.repo)?;
            let branch = format!("{}/{}/intent", it.work.unwrap_or_default(), self.folder);
            let (id, slug) = self.folder.split_once('-').unwrap_or((self.folder, ""));
            it.location = Some(DocLocation {
                path: documents::fill_path(&wanted.path, id, slug),
                branch: branch.clone(),
                repo: wanted.repo,
            });
            (Some(repo), branch)
        };
        Ok(repo.map(|repo| InRepo {
            head: head_of(&repo, &branch),
            repo,
        }))
    }

    /// The texts a write needs to be on this machine: a Spec is checked against its requirements.
    fn need_texts(&self, it: &IntentFile, kind: DocKind) -> Result<()> {
        let short = it.is_short();
        let kinds = [DocKind::Prd, DocKind::Spec].into_iter();
        for k in kinds.filter(|k| *k == kind || (*k == DocKind::Prd && !short)) {
            self.need_text(it, k)?;
        }
        Ok(())
    }
    fn need_text(&self, it: &IntentFile, kind: DocKind) -> Result<()> {
        let (Some(why), Some(at), Some(last)) = (self.docs.of(kind).missing, &it.location, it.latest(kind)) else {
            return Ok(());
        };
        let machine = last.stamp.machine.clone();
        let name = self.repos().name(&at.repo)?;
        not_found(missing_text(kind, at, &name, &Missing { why, machine }))
    }

    fn text(&self, it: &IntentFile, kind: DocKind, version: i64) -> Result<String> {
        if let Some(at) = &it.location {
            let v = it.versions(kind).iter().find(|v| v.version == version);
            let v = v.cloned().unwrap_or_default();
            let doc = self.docs.of(kind).in_repo.as_ref();
            if let Some((repo, head)) = doc.and_then(|d| Some((d.repo.as_ref()?, &d.head))) {
                let text = |commit: &String| text_at(repo, commit, &at.path, kind);
                // the same text in another commit: the branch was rebased and pushed from elsewhere
                let rebased = || head.tip.as_ref().and_then(text).filter(|t| hash_of(t) == v.hash);
                if let Some(text) = v.commit.as_ref().and_then(text).or_else(rebased) {
                    return Ok(text);
                }
            }
            let commit = v.commit.as_deref().unwrap_or("undefined");
            return not_found(format!(
                "the text of version {version} is not on this machine (commit {commit})"
            ));
        }
        let file = version_file(self.home, self.project, self.folder, kind, version);
        if file.exists() {
            return Ok(disk::read(&file)?.replace("\r\n", "\n"));
        }
        not_found(format!(
            "the text of version {version} is gone (versions/{kind}-{version}.md)"
        ))
    }
    /// The latest, as it is now.
    fn latest_text(&self, it: &IntentFile, kind: DocKind) -> Result<String> {
        match &self.docs.of(kind).outside {
            Some(text) => Ok(text.clone()),
            None => self.text(it, kind, latest_of(it, kind, self.docs)),
        }
    }

    /// What the approved requirements ask for: a Spec and a work plan answer to each one.
    fn criteria(&self, it: &IntentFile) -> Result<Vec<Criterion>> {
        let short = it.is_short();
        let kind = if short { DocKind::Spec } else { DocKind::Prd };
        Ok(criteria_of(&self.latest_text(it, kind)?, short))
    }
    /// What a document is checked against, as `problems_of` takes it.
    fn criteria_for(&self, it: &IntentFile, kind: DocKind) -> Result<Option<Vec<Criterion>>> {
        match kind {
            DocKind::Spec if !it.is_short() => self.criteria(it).map(Some),
            _ => Ok(None),
        }
    }

    /// Under the caller's lock, which writes `intent.yaml` last: cut before that, the text shows as changed outside Forge.
    fn add_version(
        &self,
        it: &mut IntentFile,
        kind: DocKind,
        text: &str,
        by: &Actor,
        at: Option<&mut InRepo>,
        about: &About,
    ) -> Result<i64> {
        let version = it.latest(kind).map_or(0, |v| v.version) + 1;
        let commit = match (at, &it.location) {
            (Some(at), Some(place)) => Some(self.commit(it, place, kind, text, version, by, at, about.note)?),
            _ => {
                let copy = version_file(self.home, self.project, self.folder, kind, version);
                put(&copy, text)?;
                put(&doc_file(self.home, self.project, self.folder, kind), text)?;
                None
            }
        };
        it.documents.entry(kind).or_default().push(DocVersion {
            version,
            hash: hash_of(text),
            commit,
            note: about.note.map(Into::into),
            requirements: about.requirements.filter(|n| *n != 0),
            stamp: Stamp::now(self.home, by),
        });
        Ok(version)
    }

    /// What was committed by hand is already in the repo; the rest is written now.
    #[allow(clippy::too_many_arguments)]
    fn commit(
        &self,
        it: &IntentFile,
        place: &DocLocation,
        kind: DocKind,
        text: &str,
        version: i64,
        by: &Actor,
        at: &mut InRepo,
        note: Option<&str>,
    ) -> Result<String> {
        if let Some(tip) = at.head.tip.clone().filter(|_| by.via == OUTSIDE) {
            if at.head.diverged {
                let message = format!(
                    "the branch {} of {} went two ways, here and on its remote; join them in git first",
                    place.branch, at.repo.name
                );
                return Err(Error::new(Code::Stale, message));
            }
            return Ok(tip);
        }
        let what = if kind == DocKind::Prd { "requirements" } else { "spec" };
        let id = self.folder.split('-').next().unwrap_or_default();
        let note = note.map_or_else(String::new, |n| format!("\n{n}\n"));
        let message = format!("docs: {what} of intent {id}, version {version}\n\n{}\n{note}", it.title);
        let last = DocKind::ALL.iter().filter_map(|k| it.latest(*k)?.commit.as_deref());
        let from = Start {
            head: &at.head,
            before: newest_of(&at.repo, last),
            first: it.latest(kind).is_none(),
        };
        let commit = commit_text(&at.repo, place, kind, text, &message, from)?;
        at.head = Head {
            tip: Some(commit.clone()),
            local: Some(commit.clone()),
            diverged: false,
        };
        Ok(commit)
    }

    /// A diagnosis or a mini-spec is built as one work unit, which Forge makes from it: there is no list to approve. With
    /// more than one repo in the project, who writes it says which it touches (`given`).
    fn plan(&self, it: &IntentFile, text: &str, spec: i64, given: &Value, by: &Actor) -> Result<Plan> {
        let known: Vec<String> = settings::read(self.home, self.project)?
            .repos
            .into_iter()
            .map(|r| r.name)
            .collect();
        let names = format!("the project's repos: {}", known.join(", "));
        let mut asked: Vec<String> = Vec::new();
        match given {
            Value::Null => {}
            Value::Array(a) if a.iter().all(Value::is_string) => {
                for r in a.iter().filter_map(Value::as_str) {
                    if !asked.iter().any(|x| x == r) {
                        asked.push(r.into());
                    }
                }
            }
            _ => return invalid(format!("repos is a list of names of {names}")),
        }
        let had = it.plan.as_ref();
        let last = had.and_then(|p| p.units.first());
        if asked.is_empty() {
            asked = last.map_or_else(Vec::new, |u| u.repos.clone());
            asked.retain(|r| known.contains(r));
        }
        let wrong: Vec<&str> = asked
            .iter()
            .filter(|r| !known.contains(r))
            .map(String::as_str)
            .collect();
        if !wrong.is_empty() {
            return invalid(format!("\"{}\" is not one of {names}", wrong.join(", ")));
        }
        if asked.is_empty() && known.len() > 1 {
            return invalid(format!("say which repos it touches (repos), from {names}"));
        }
        let version = had.map_or(0, |p| p.version) + 1;
        // what is in the intent's branch stays there: what changed is another unit, on top of it
        let mut key = last.map_or(SHORT_UNIT, |u| &u.key).to_string();
        if is_built(self.home, self.project, self.folder, &key) {
            key = format!("{SHORT_UNIT}-{version}");
        }
        let new = had.iter().flat_map(|p| &p.repos).filter(|r| !known.contains(&r.name));
        let section = if it.profile == Some(Profile::Bugfix) { 1 } else { 2 };
        let unit = PlanUnit {
            key,
            title: it.title.clone(),
            description: section_text(text, section, 600),
            criteria: criteria_of(text, true).into_iter().map(|c| c.id).collect(),
            repos: if asked.is_empty() { known.clone() } else { asked },
            depends_on: Vec::new(),
        };
        let (repos, units) = placed(self.project, &known, new.cloned().collect(), vec![unit]);
        Ok(Plan {
            version,
            spec,
            units,
            repos,
            note: None,
            stamp: Stamp::now(self.home, by),
        })
    }
}

/// What the approved requirements ask for, of an intent being changed.
pub fn criteria_from(home: &Path, project: &str, folder: &str, it: &IntentFile, docs: &Docs) -> Result<Vec<Criterion>> {
    let work = Work {
        home,
        project,
        folder,
        docs,
    };
    work.criteria(it)
}
/// For who only shows them; empty when there are none yet, or their text is not on this machine.
pub fn read_criteria(home: &Path, project: &str, name: &str) -> Vec<Criterion> {
    let read = || {
        let folder = folder_of(home, project, name)?;
        let (it, docs) = read_one(home, project, &folder)?;
        let kind = if it.is_short() { DocKind::Spec } else { DocKind::Prd };
        if it.latest(kind).is_none() || docs.of(kind).missing.is_some() {
            return Ok(Vec::new());
        }
        criteria_from(home, project, &folder, &it, &docs)
    };
    read().unwrap_or_default()
}

fn stale(kind: DocKind, latest: i64, given: &Value) -> Error {
    let message = match (kind, latest) {
        (DocKind::Prd, 0) => "there are no requirements yet; the first submission has base 0".into(),
        (DocKind::Spec, 0) => "there is no Spec yet; the first submission has base 0".into(),
        _ => format!(
            "{} {} at version {latest}{}; read it again",
            kind.name(),
            kind.are(),
            not_that(given)
        ),
    };
    Error::new(Code::Stale, message)
}
fn not_that(given: &Value) -> String {
    if given.is_number() {
        format!(", not {}", said(Some(given)))
    } else {
        String::new()
    }
}

/// The document an event is about; the requirements when it does not say.
fn about(i: &IntentView, kind: DocKind) -> Option<&'static str> {
    (kind == DocKind::Spec).then(|| stage_key(i.profile, StageId::Spec))
}
fn outside() -> Actor {
    Actor::new(OUTSIDE)
}

/// A new version, from the agent or edited by the user: `text`, `base`, `note`, `requirements`, `repos`. It names the version
/// it was made from, so that nobody's change is lost, and it always goes back to the user: an approval is of one exact text.
/// A Spec also names the version of the requirements it was written from, which has to be the approved one.
pub fn submit_doc(
    home: &Path,
    project: &str,
    name: &str,
    kind: DocKind,
    input: &Value,
    by: &Actor,
) -> Result<IntentView> {
    let Some(text) = input["text"].as_str().filter(|t| !trim(t).is_empty()) else {
        return invalid("the text is required");
    };
    if len(text) > TEXT_MAX {
        let take = if kind == DocKind::Prd { "take" } else { "takes" };
        return invalid(format!("{} {take} up to {TEXT_MAX} characters", kind.name()));
    }
    let note = match &input["note"] {
        Value::Null => None,
        Value::String(s) => Some(on_one_line(s)).filter(|n| !n.is_empty()),
        _ => return invalid("the note is a text"),
    };
    if note.as_ref().is_some_and(|n| len(n) > NOTE_MAX) {
        return invalid(format!("the note takes up to {NOTE_MAX} characters"));
    }
    let text = format!("{}\n", trim_end(&text.replace("\r\n", "\n")));
    if kind == DocKind::Prd {
        need(kind, &text, None)?;
    }
    let mut version = 0;
    let r = change(home, project, name, by, |it, folder, docs| {
        let work = Work {
            home,
            project,
            folder,
            docs,
        };
        let id = StageId::from(kind);
        it.need_active()?;
        if !by.is_agent() {
            need_no_review(home, project, folder, kind)?;
        }
        work.need_texts(it, kind)?;
        let state = it.state(id).unwrap_or_default();
        let at_work = matches!(state, State::Running | State::Changes | State::Waiting);
        if state != State::Done && !(stage_of(it).id == id && at_work) {
            let what = if kind == DocKind::Prd { "requirements" } else { "Spec" };
            return invalid(format!("this intent is not at its {what}; call next_step"));
        }
        if it.waits_for(id) == Some(WaitingFor::Answers) {
            return invalid("there are questions waiting for the user; call next_step");
        }
        let latest = latest_of(it, kind, docs);
        if !is_number(&input["base"], latest) {
            return Err(stale(kind, latest, &input["base"]));
        }
        let short = kind == DocKind::Spec && it.is_short();
        let mut from = None;
        if short {
            need(kind, &text, None)?;
        } else if kind == DocKind::Spec {
            let prd = latest_of(it, DocKind::Prd, docs);
            let given = &input["requirements"];
            if !is_number(given, prd) {
                let wrong = if given.is_number() {
                    not_that(given)
                } else {
                    "; say which version this Spec was made from (requirements)".into()
                };
                return Err(Error::new(
                    Code::Stale,
                    format!("the approved requirements are at version {prd}{wrong}; read them again"),
                ));
            }
            from = Some(prd);
            need(kind, &text, Some(&work.criteria(it)?))?;
        }
        let made_from = it.latest(kind).and_then(|v| v.requirements);
        // a Spec can be right as it is for new requirements, or for an answer that changed: it is confirmed as a version
        let asked = it.last_decision(&kind.into());
        let asked = asked.is_some_and(|d| d.verdict == Verdict::Changes && d.version == Some(latest));
        let confirms = kind == DocKind::Spec && state == State::Running && !asked;
        if latest > 0 && work.latest_text(it, kind)? == text && !confirms {
            return invalid(format!("this is the same text as version {latest}"));
        }
        let mut at = work.place(it)?;
        if let Some(theirs) = &docs.of(kind).outside {
            let more = About {
                note: None,
                requirements: made_from,
            };
            work.add_version(it, kind, theirs, &outside(), at.as_mut(), &more)?;
        }
        let more = About {
            note: note.as_deref(),
            requirements: from,
        };
        version = work.add_version(it, kind, &text, by, at.as_mut(), &more)?;
        let made = it.latest(kind).map(|v| v.stamp.at.clone()).unwrap_or_default();
        if short {
            it.plan = Some(work.plan(it, &text, version, &input["repos"], by)?);
        }
        // A diagnosis asks for no approval: the user reads it and starts the correction, or not. Their own edit is saved
        // like any other, and one made after something was built from it waits for them.
        let is_bugfix = short && it.profile == Some(Profile::Bugfix);
        if is_bugfix && it.construction.is_none() && by.via != "ui" {
            it.set(id, State::Done, made);
        } else {
            it.wait(id, kind.into(), made);
        }
        Ok(true)
    })?;
    let doc = about(&r.view, kind);
    log(
        home,
        project,
        by,
        "intent.submitted",
        &r,
        doc,
        Some(version.to_string()),
    );
    Ok(r.view)
}

/// The verdict and the comment of a decision on a document or on the plan.
pub(super) fn verdict_in(input: &Value, what: &str) -> Result<(Verdict, Option<String>)> {
    let verdict = match &input["verdict"] {
        Value::Null => Verdict::Approved,
        v if *v == "approved" => Verdict::Approved,
        v if *v == "changes" => Verdict::Changes,
        _ => return invalid(format!("the verdict on {what} is one of: approved, changes")),
    };
    let comment = trim(input["comment"].as_str().unwrap_or_default());
    if verdict == Verdict::Changes && comment.is_empty() {
        return invalid("say what to change: the comment is required");
    }
    if len(comment) > COMMENT_MAX {
        return invalid(format!("the comment takes up to {COMMENT_MAX} characters"));
    }
    Ok((verdict, Some(comment.to_string()).filter(|c| !c.is_empty())))
}
/// How a decision is told in the activity.
pub(super) fn event_of(verdict: &Verdict) -> &'static str {
    match verdict {
        Verdict::Approved => "intent.approved",
        _ => "intent.changes",
    }
}

/// The user approves the version they read, or says what to change: `verdict`, `version`, `comment`, `hash`. Changes can
/// also be asked for after the approval, which drops it.
pub fn decide_doc(
    home: &Path,
    project: &str,
    name: &str,
    kind: DocKind,
    input: &Value,
    by: &Actor,
) -> Result<IntentView> {
    let (verdict, comment) = verdict_in(input, kind.name())?;
    let approves = verdict == Verdict::Approved;
    let mut latest = 0;
    let r = change(home, project, name, by, |it, folder, docs| {
        let work = Work {
            home,
            project,
            folder,
            docs,
        };
        let id = StageId::from(kind);
        it.need_active()?;
        need_no_review(home, project, folder, kind)?;
        work.need_texts(it, kind)?;
        if it.is_done(StageId::Closing) {
            return invalid("this intent is done; what is new is another intent");
        }
        latest = latest_of(it, kind, docs);
        let done = it.is_done(id);
        if latest == 0 || !(it.waits_for(id) == Some(kind.into()) || (done && !approves)) {
            return invalid(match kind {
                _ if done => format!("{} {} already approved", kind.name(), kind.are()),
                DocKind::Prd => "there are no requirements waiting for a decision".into(),
                DocKind::Spec => "there is no Spec waiting for a decision".into(),
            });
        }
        if !is_number(&input["version"], latest) {
            return Err(stale(kind, latest, &input["version"]));
        }
        if let Some(theirs) = &docs.of(kind).outside {
            // a file changed by hand again keeps its number until someone decides on it
            if input.get("hash").is_some_and(|h| *h != hash_of(theirs).as_str()) {
                return Err(Error::new(
                    Code::Stale,
                    "the text changed after you read it; read it again",
                ));
            }
            if approves {
                need(kind, theirs, work.criteria_for(it, kind)?.as_deref())?;
            }
            let more = About {
                note: None,
                requirements: it.latest(kind).and_then(|v| v.requirements),
            };
            let mut at = work.place(it)?;
            work.add_version(it, kind, theirs, &outside(), at.as_mut(), &more)?;
            if kind == DocKind::Spec && it.is_short() && approves {
                it.plan = Some(work.plan(it, theirs, latest, &Value::Null, by)?);
            }
        }
        let by = signed(home, by);
        let commit = it.latest(kind).and_then(|v| v.commit.clone());
        let decision = it.decide(&by, kind.into(), verdict.clone());
        decision.version = Some(latest);
        decision.comment = comment;
        decision.commit = commit;
        let state = if approves { State::Done } else { State::Changes };
        it.set(id, state, &by.stamp.at);
        Ok(true)
    })?;
    let doc = about(&r.view, kind);
    log(home, project, by, event_of(&verdict), &r, doc, Some(latest.to_string()));
    Ok(r.view)
}

/// One version (`want.version`), the latest by default, and what changed since another (`want.compare`).
pub fn read_doc(home: &Path, project: &str, name: &str, kind: DocKind, want: &Value) -> Result<DocRead> {
    let folder = folder_of(home, project, name)?;
    let i = get_intent(home, project, &folder)?;
    if let Some(why) = &i.invalid {
        return invalid(format!("{folder}: {why}"));
    }
    let Some(doc) = i.doc(kind) else {
        let what = if kind == DocKind::Prd { "requirements" } else { "Spec" };
        return not_found(format!("this intent has no {what} yet"));
    };
    let (it, docs) = read_one(home, project, &folder)?;
    let work = Work {
        home,
        project,
        folder: &folder,
        docs: &docs,
    };
    work.need_text(&it, kind)?;
    let latest = doc.version;
    let Doc { outside, .. } = docs.of(kind);
    let number = |v: &Value| match whole(v).filter(|n| (1..=latest).contains(n)) {
        Some(n) => Ok(n),
        None => not_found(format!("no version {}; the latest is {latest}", said(Some(v)))),
    };
    let text_of = |n: i64| match outside {
        Some(text) if n == latest => Ok(text.clone()),
        _ => work.text(&it, kind, n),
    };
    let version = match &want["version"] {
        Value::Null => latest,
        v => number(v)?,
    };
    let text = text_of(version)?;
    let old = match &want["compare"] {
        Value::Null => None,
        v => {
            let n = number(v)?;
            match text_of(n) {
                Ok(old) => Some((n, old)),
                // an old commit can be on another machine only: the text asked for is still worth showing
                Err(_) if it.location.is_some() => None,
                Err(e) => return Err(e),
            }
        }
    };
    let to_check = kind == DocKind::Prd || it.is_short() || docs.prd.missing.is_none();
    let problems = if doc.outside && version == latest && to_check {
        problems_of(kind, &text, work.criteria_for(&it, kind)?.as_deref())
    } else {
        Vec::new()
    };
    Ok(DocRead {
        version,
        latest,
        hash: hash_of(&text),
        versions: doc.versions.clone(),
        problems,
        compare: old.as_ref().map(|(n, _)| *n),
        changes: old.map(|(_, old)| diff_lines(&old, &text)),
        text,
    })
}
