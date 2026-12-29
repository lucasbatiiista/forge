//! What an agent does now on an intent: the stage, the instructions, what to read and what to deliver. Enough to run the
//! stage with nothing of Forge installed in the agent. The texts are in `prompts/intents/`.

use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value, json};

use super::{
    intents::{children_of, get_intent, read_issue, start_stage, unreadable},
    live,
    plan_list::full_path,
    prd::{read_criteria, read_doc},
    prd_text::{DiffKind, problem_text},
    repo_docs::missing_text,
    reviews::open_findings,
    rounds::{open_in, read_interview, read_rounds},
    types::*,
    units::{read_closing, read_unit},
};
use crate::{
    error::*,
    projects::{comments, settings, tasks},
    prompts::{fill, piece, whole},
    text::trim,
};

/// `Work`: do the instructions. `AskTheUser`: only their answer moves it on. `Stop`: nothing to do now.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Work,
    AskTheUser,
    #[default]
    Stop,
}
#[derive(Debug, Clone, Default, Serialize)]
pub struct NextStep {
    pub intent: IntentView,
    pub action: Action,
    pub instructions: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deliver: Option<Delivery>,
    /// The other thing the stage can deliver.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub or: Option<Delivery>,
    /// What can be recorded on the way, as many times as needed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub also: Option<Delivery>,
}
#[derive(Debug, Clone, Serialize)]
pub struct Delivery {
    pub tool: &'static str,
    pub cli: String,
    pub fields: Map<String, Value>,
}

pub fn next_step(home: &Path, project: &str, name: &str, by: &Actor) -> Result<NextStep> {
    let mut step = step_of(home, project, name, by)?;
    if step.action != Action::Stop {
        // the user changed agents: what they told the other one in the app and no record holds
        let talk = live::talk_before(home, &step.intent, &by.via);
        if !talk.is_empty() {
            step.instructions = format!("{}\n{}", step.instructions, say("other-agent"));
            let read = step.read.get_or_insert_default();
            read.insert("conversation".into(), json!(talk));
        }
    }
    Ok(step)
}

// ---------- the pieces of a step ----------

fn say(name: &str) -> &'static str {
    whole(&format!("intents/{name}"))
}
fn short(name: &str) -> &'static str {
    piece("intents/short", name)
}
fn stops(name: &str) -> &'static str {
    piece("intents/stops", name)
}
fn lines(texts: &[(bool, &str)]) -> String {
    let said = texts.iter().filter(|(on, _)| *on).map(|(_, text)| *text);
    said.collect::<Vec<_>>().join("\n")
}

/// What there is to read, in the order it is said; what is not there is left out.
#[derive(Default)]
struct Read(Map<String, Value>);
impl Read {
    fn put(mut self, key: &str, v: impl Serialize) -> Self {
        self.0.insert(key.into(), json!(v));
        self
    }
    fn some(self, key: &str, v: Option<impl Serialize>) -> Self {
        match v {
            Some(v) => self.put(key, v),
            None => self,
        }
    }
    fn any(self, key: &str, v: Vec<impl Serialize>) -> Self {
        if v.is_empty() { self } else { self.put(key, v) }
    }
    fn with(mut self, more: Self) -> Self {
        self.0.extend(more.0);
        self
    }
}

type Fields<'a> = &'a [(&'a str, &'a str)];
fn delivery(tool: &'static str, cli: String, fields: Fields) -> Delivery {
    let fields = fields.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    Delivery { tool, cli, fields }
}

/// An intent at a stage, with what most steps say of it.
struct At<'a> {
    home: &'a Path,
    i: &'a IntentView,
}

impl At<'_> {
    fn step(&self, action: Action, instructions: impl Into<String>, read: Option<Read>) -> NextStep {
        NextStep {
            intent: self.i.clone(),
            action,
            instructions: instructions.into(),
            read: read.map(|r| r.0),
            ..NextStep::default()
        }
    }
    fn stop(&self, instructions: impl Into<String>) -> NextStep {
        self.step(Action::Stop, instructions, None)
    }
    /// `<intent> --project <project>`
    fn place(&self) -> String {
        format!("{} --project {}", self.i.name, self.i.project)
    }

    fn doc(&self, kind: DocKind) -> Result<DocRead> {
        self.version(kind, json!({}))
    }
    fn version(&self, kind: DocKind, want: Value) -> Result<DocRead> {
        read_doc(self.home, &self.i.project, &self.i.name, kind, &want)
    }
    fn interview(&self) -> Result<Interview> {
        read_interview(self.home, &self.i.project, &self.i.name)
    }

    // ---------- what is read ----------

    /// Where it started, in full: the task as it is now, or the idea as it was written.
    fn origin(&self) -> Result<Value> {
        let (home, i) = (self.home, self.i);
        let mut said = json!(i.origin);
        if i.origin.issue().is_some() {
            let issue = read_issue(home, &i.project, &i.name)?;
            said["note"] = json!(say("issue"));
            said["issue"] =
                json!(issue.unwrap_or_else(|| "the imported copy (issue.md) is gone; only the title is known".into()));
        }
        let Some(id) = i.origin.task() else { return Ok(said) };
        let Some(task) = tasks::board(home, &i.project)?.tasks.into_iter().find(|t| t.id == id) else {
            said["note"] = json!("this task no longer exists; only its title is known");
            return Ok(said);
        };
        let comments = comments::list(home, &i.project, id)?;
        let comments = comments
            .iter()
            .map(|c| json!({ "author": c.author, "at": c.created, "text": c.body }));
        Ok(json!({
            "kind": "task", "task": task.id, "title": task.title, "description": task.body, "priority": task.priority,
            "due": task.due, "labels": task.labels, "comments": comments.collect::<Vec<_>>(),
        }))
    }

    /// What a delivery needs from the intent it came from.
    fn parent(&self) -> Result<Option<Value>> {
        let (home, i) = (self.home, self.i);
        let Some(parent) = &i.parent else { return Ok(None) };
        if parent.status == Status::Missing {
            let read = Read::default().put("name", &parent.name);
            return Ok(Some(json!(read.put("note", "the parent intent no longer exists").0)));
        }
        let split = get_intent(home, &i.project, &parent.name)?.split;
        let talk = read_interview(home, &i.project, &parent.name)?;
        let others = children_of(home, &i.project, &parent.name)?;
        let others = others.iter().filter(|c| c.name != i.name && c.status == Status::Active);
        let others = others.map(|c| json!({ "intent": c.name, "title": c.title, "phase": c.phase }));
        let read = Read::default()
            .put("name", &parent.name)
            .put("title", &parent.title)
            .some("overview", split.map(|s| s.overview))
            .put("answers", answers(talk.rounds.iter()))
            .any("user_comments", comments_in(talk.rounds.iter()))
            .any("facts", facts(talk.facts.iter()))
            .put("other_deliveries", others.collect::<Vec<_>>());
        Ok(Some(json!(read.0)))
    }

    fn needs(&self) -> Read {
        let one = |d: &Related| {
            let status = if d.done { "done" } else { d.status.as_str() };
            json!({ "intent": d.name, "title": d.title, "status": status })
        };
        Read::default().any("depends_on", self.i.depends_on.iter().map(one).collect())
    }

    /// The project and its folders on this machine.
    fn place_read(&self) -> Result<Read> {
        let s = settings::read(self.home, &self.i.project)?;
        let repos = s.repos.iter().map(|r| {
            let path = r.path.as_deref().filter(|_| r.found).map(settings::expand);
            json!({ "name": r.name, "remote": r.remote, "path": path })
        });
        let folder = s.folder.filter(|f| f.exists).map(|f| settings::expand(&f.path));
        Ok(Read::default()
            .put("project", json!({ "id": self.i.project, "description": s.description }))
            .put("folder", folder)
            .put("repos", repos.collect::<Vec<_>>()))
    }
    /// Its parent, what it depends on and where it is: the end of every stage's reading.
    fn around(&self) -> Result<Read> {
        let parent = Read::default().some("parent", self.parent()?);
        Ok(parent.with(self.needs()).with(self.place_read()?))
    }

    /// The diagnosis or the mini-spec of an intent that became a larger type: a Spec is always made from requirements.
    fn written_before(&self) -> bool {
        let made_from = |d: &DocView| d.versions.last().and_then(|v| v.requirements).unwrap_or(0);
        self.i.spec.as_ref().is_some_and(|d| made_from(d) == 0)
    }
    fn escalated(&self) -> Result<Read> {
        if !self.written_before() {
            return Ok(Read::default());
        }
        Ok(Read::default().put("already_written", self.doc(DocKind::Spec)?.text))
    }

    /// What was asked for on the latest version, and that version.
    fn revised(&self, doc: Option<&DocView>, current: Option<&DocRead>) -> (Read, Read) {
        let asked = doc.and_then(|d| d.request.as_ref()).map(asked_for);
        let current = current.map(|c| json!({ "version": c.version, "text": c.text }));
        (
            Read::default().some("asked_for", asked),
            Read::default().some("current", current),
        )
    }

    /// The lines gone and new since the version it was made from; none when that is the same, or not on this machine.
    fn changes(&self, kind: DocKind, from: Option<i64>, now: i64) -> Result<Option<Value>> {
        let Some(from) = from.filter(|from| *from != 0 && *from != now) else {
            return Ok(None);
        };
        let Some(changes) = self.version(kind, json!({ "compare": from }))?.changes else {
            return Ok(None);
        };
        let told = changes
            .iter()
            .filter(|c| c.kind != DiffKind::Same && !trim(&c.text).is_empty());
        let lines = told.map(|c| format!("{} {}", if c.kind == DiffKind::Gone { "-" } else { "+" }, c.text));
        Ok(Some(
            json!({ "from_version": from, "lines": lines.collect::<Vec<_>>() }),
        ))
    }

    fn findings(&self, kind: DocKind) -> Vec<Value> {
        let one = |f: &Finding| {
            json!({
                "id": f.id, "section": f.section, "serious": f.serious, "problem": f.problem, "evidence": f.evidence,
                "suggestion": f.suggestion,
            })
        };
        open_findings(self.i, kind).into_iter().map(one).collect()
    }

    // ---------- what is delivered ----------

    fn ask(&self) -> Delivery {
        delivery(
            "ask_questions",
            format!("forge interview ask {} --questions @<file>", self.place()),
            &[(
                "questions",
                "list of { text, recommended, options?, why? }, one line each",
            )],
        )
    }
    fn fact(&self) -> Delivery {
        delivery(
            "record_fact",
            format!("forge interview fact {} --facts @<file>", self.place()),
            &[(
                "facts",
                "list of { text, source }; the source is a file from the project's folder with the line (\"src/a.ts:42\"), a note (\"notes/Plans/x.md\"), a link, or \"origin\"",
            )],
        )
    }
    fn answer_findings(&self) -> Delivery {
        delivery(
            "answer_findings",
            format!("forge review answer {} --findings @<file>", self.place()),
            &[(
                "findings",
                "list of { id, outcome: fixed | kept, note: what changed, or why it stays }",
            )],
        )
    }
    fn answer_questions(&self) -> Delivery {
        delivery(
            "answer_questions",
            format!("forge intent answer {} --answers @<file>", self.place()),
            &[
                (
                    "answers",
                    "list of { id, answer } with what the user said, or { id, recommended: true }, or { id, out_of_scope: true } when they leave it out, or { id, unspecified: true } when they do not know yet",
                ),
                (
                    "all_recommended",
                    "true when the user accepted every recommended answer still open",
                ),
                (
                    "comment",
                    "anything else the user said that should be taken into account, in their words; leave out when there is nothing",
                ),
            ],
        )
    }
    fn decide_doc(&self, kind: DocKind, version: i64) -> Delivery {
        let i = self.i;
        delivery(
            "record_decision",
            format!(
                "forge intent decide {name} {kind} --project {project} --version {version} --verdict <approved|changes> [--comment @<file>]",
                name = i.name,
                project = i.project,
            ),
            &[
                ("what", kind.as_str()),
                ("verdict", "approved, or changes"),
                ("version", "the version in read.version"),
                ("comment", "what to change, in the user's words; required for changes"),
            ],
        )
    }

    // ---------- the stages ----------

    fn interview_step(&self) -> Result<NextStep> {
        let Interview {
            rounds, facts: found, ..
        } = self.interview()?;
        let texts = [
            (true, say("interview")),
            (self.i.parent.is_some(), say("interview-child")),
            (self.written_before(), short("escalated")),
        ];
        let read = self
            .escalated()?
            .put("origin", self.origin()?)
            .with(self.around()?)
            .put("answers", answers(product(&rounds)))
            .any("user_comments", comments_in(product(&rounds)))
            .put("facts", facts(of_product(&found)));
        let close = format!("forge interview close {}", self.place());
        Ok(NextStep {
            deliver: Some(self.ask()),
            or: Some(delivery("close_interview", close, &[])),
            also: Some(self.fact()),
            ..self.step(Action::Work, lines(&texts), Some(read))
        })
    }

    /// The document waits for the user, and another agent comes before them: to read it, or because it found something.
    fn review_step(&self, kind: DocKind, by: &Actor) -> Result<Option<NextStep>> {
        let Some(doc) = self.i.doc(kind) else { return Ok(None) };
        if matches!(doc.review.state, ReviewState::Due | ReviewState::Running) {
            if live::in_page(self.home, self.i, &by.via) {
                return Ok(Some(self.stop(say("review-due-page"))));
            }
            let document = match kind {
                DocKind::Prd => "requirements",
                DocKind::Spec => "spec",
            };
            let (i, text) = (self.i, fill(say("review-due"), &[("version", &doc.version)]));
            let cli = format!("forge review run {} {document} --project {}", i.name, i.project);
            return Ok(Some(NextStep {
                deliver: Some(delivery("review_document", cli, &[("document", document)])),
                ..self.step(Action::Work, text, None)
            }));
        }
        let Some(last) = doc.review.last.as_ref().filter(|_| doc.review.open > 0) else {
            return Ok(None);
        };
        let step = match kind {
            DocKind::Prd => self.prd_work()?,
            DocKind::Spec => self.spec_work()?,
        };
        Ok(Some(NextStep {
            instructions: fill(say("review-findings"), &[("version", &last.version)]),
            also: Some(self.answer_findings()),
            ..step
        }))
    }

    /// The document waits for the user's decision.
    fn approval(&self, kind: DocKind, doc: &DocView, text: &str) -> Result<NextStep> {
        let mut problems = Vec::new();
        if doc.outside && kind == DocKind::Spec {
            problems = self.doc(kind)?.problems.iter().map(problem_text).collect();
        }
        let note = "the file was changed by hand after the last version";
        let read = Read::default()
            .put("version", doc.version)
            .some("note", doc.outside.then_some(note))
            .any("cannot_be_approved_until_fixed", problems);
        Ok(NextStep {
            deliver: Some(self.decide_doc(kind, doc.version)),
            ..self.step(Action::AskTheUser, fill(text, &[("version", &doc.version)]), Some(read))
        })
    }

    fn prd_work(&self) -> Result<NextStep> {
        let doc = self.i.requirements.as_ref();
        let Interview {
            rounds, facts: found, ..
        } = self.interview()?;
        let current = doc.map(|_| self.doc(DocKind::Prd)).transpose()?;
        let findings = self.findings(DocKind::Prd);
        let texts = [
            (true, say("requirements")),
            (current.is_some(), say("requirements-revision")),
            (self.written_before(), short("escalated")),
            (!findings.is_empty(), say("review-open")),
        ];
        let also = (!findings.is_empty()).then(|| self.answer_findings());
        let (asked, current) = self.revised(doc, current.as_ref());
        let read = self
            .escalated()?
            .with(asked)
            .with(current)
            .any("findings", findings)
            .put("answers", answers(product(&rounds)))
            .any("user_comments", comments_in(product(&rounds)))
            .put("facts", facts(of_product(&found)))
            .put("origin", self.origin()?)
            .with(self.around()?);
        let base = doc.map_or(0, |d| d.version).to_string();
        let cli = format!(
            "forge intent submit {} --document requirements --base {base} --text @<file>",
            self.place()
        );
        Ok(NextStep {
            deliver: Some(delivery("submit_prd", cli, &[("text", WHOLE), ("base", &base)]).noted(doc.is_some())),
            or: Some(self.ask()),
            also,
            ..self.step(Action::Work, lines(&texts), Some(read))
        })
    }

    fn spec_work(&self) -> Result<NextStep> {
        let doc = self.i.spec.as_ref();
        let findings = self.findings(DocKind::Spec);
        let Interview {
            rounds, facts: found, ..
        } = self.interview()?;
        let requirements = self.doc(DocKind::Prd)?;
        let doc_now = doc.filter(|_| !self.written_before());
        let current = doc_now.map(|_| self.doc(DocKind::Spec)).transpose()?;
        let from = doc_now.and_then(|d| d.versions.last()?.requirements);
        let changes = self.changes(DocKind::Prd, from, requirements.version)?;
        let level = self.i.participation.unwrap_or_default();
        let texts = [
            (true, say("spec")),
            (current.is_some(), say("spec-revision")),
            (!findings.is_empty(), say("review-open")),
        ];
        let also = if findings.is_empty() {
            self.fact()
        } else {
            self.answer_findings()
        };
        let (asked, current) = self.revised(doc, current.as_ref());
        let read = Read::default()
            .put("participation", piece("intents/participation-levels", level.as_str()))
            .with(asked)
            .put(
                "requirements",
                json!({ "version": requirements.version, "text": requirements.text }),
            )
            .some("requirements_changes", changes)
            .with(current)
            .any("findings", findings)
            .put("answers", answers(technical(&rounds)))
            .any("user_comments", comments_in(technical(&rounds)))
            .put("product_answers", answers(product(&rounds)))
            .put("facts", facts(found.iter()))
            .put("origin", self.origin()?)
            .with(self.around()?);
        let (base, made_from) = (
            doc.map_or(0, |d| d.version).to_string(),
            requirements.version.to_string(),
        );
        let cli = format!(
            "forge intent submit {} --document spec --base {base} --requirements {made_from} --text @<file>",
            self.place()
        );
        let fields = [("text", WHOLE), ("base", &base), ("requirements", &made_from)];
        Ok(NextStep {
            deliver: Some(delivery("submit_spec", cli, &fields).noted(doc.is_some())),
            or: (level != Level::Auto).then(|| self.ask()),
            also: Some(also),
            ..self.step(Action::Work, lines(&texts), Some(read))
        })
    }

    /// The diagnosis of a Bugfix, or the mini-spec of an Express or a Refactor.
    fn short_step(&self) -> Result<NextStep> {
        let (i, doc) = (self.i, self.i.spec.as_ref());
        let bug = i.profile == Some(Profile::Bugfix);
        if let Some(doc) = doc.filter(|_| i.stage.waiting_for == Some(WaitingFor::Spec)) {
            let text = short(if bug { "approval-diagnosis" } else { "approval-mini" });
            return self.approval(DocKind::Spec, doc, text);
        }
        let Interview {
            rounds, facts: found, ..
        } = self.interview()?;
        let current = doc.map(|_| self.doc(DocKind::Spec)).transpose()?;
        let repos = settings::read(self.home, &i.project)?.repos.len();
        let texts = [
            (true, say(if bug { "diagnosis" } else { "mini-spec" })),
            (i.profile == Some(Profile::Refactor), short("refactor")),
            (repos > 1, short("repos")),
            (repos == 0, short("no-repos")),
            (current.is_some(), short("revision")),
            (true, short("larger")),
            (true, short("end")),
        ];
        let (asked, current) = self.revised(doc, current.as_ref());
        let read = asked
            .with(current)
            .put("answers", answers(rounds.iter()))
            .any("user_comments", comments_in(rounds.iter()))
            .put("facts", facts(found.iter()))
            .put("origin", self.origin()?)
            .with(self.around()?);
        let base = doc.map_or(0, |d| d.version).to_string();
        let which = if repos > 1 {
            " --repos <name> --repos <name>"
        } else {
            ""
        };
        let cli = format!(
            "forge intent submit {} --document spec --base {base}{which} --text @<file>",
            self.place()
        );
        let fields = [
            ("text", WHOLE),
            ("base", &base),
            ("repos", "list of the names of the repos it touches"),
        ];
        let fields = &fields[..if repos > 1 { 3 } else { 2 }];
        Ok(NextStep {
            deliver: Some(delivery("submit_spec", cli, fields).noted(doc.is_some())),
            or: Some(self.ask()),
            also: Some(self.fact()),
            ..self.step(Action::Work, lines(&texts), Some(read))
        })
    }

    fn plan_step(&self) -> Result<NextStep> {
        let (home, i, plan) = (self.home, self.i, self.i.plan.as_ref());
        let made_from = i.spec.as_ref().map_or(0, |s| s.version);
        let criteria = read_criteria(home, &i.project, &i.name);
        let (base, spec) = (plan.map_or(0, |p| p.version).to_string(), made_from.to_string());
        let place = self.place();
        let propose = delivery(
            "propose_plan",
            format!("forge intent plan {place} --base {base} --spec {spec} --units @<file>"),
            &[
                (
                    "units",
                    "list of { key, title, description, criteria: [C1…], repos: [names], depends_on: [keys of other units] }",
                ),
                (
                    "repos",
                    "list of { name, folder } of the repos to create; leave out when every one is in read.repos",
                ),
                ("base", &base),
                ("spec", &spec),
            ],
        )
        .noted(plan.is_some());
        if let Some(plan) = plan.filter(|_| i.stage.waiting_for == Some(WaitingFor::Plan)) {
            // each with where it goes on this machine: the user has to see it before approving
            let folder = settings::read(home, &i.project)?.folder;
            let root = folder.as_ref().map(|f| f.path.as_str());
            let repos = plan.repos.iter().map(|r| {
                let at = full_path(&r.folder, root);
                let mut r = json!(r);
                r["created_in"] = json!((!at.is_empty()).then_some(at));
                r
            });
            let read = Read::default()
                .put("version", plan.version)
                .put("units", &plan.units)
                .put("repos_to_create", repos.collect::<Vec<_>>())
                .put("criteria", criteria);
            let fields = [
                ("what", "plan"),
                ("verdict", "approved"),
                ("version", "the version in read.version"),
            ];
            let cli = format!(
                "forge intent decide {} plan --project {} --version {base}",
                i.name, i.project
            );
            let text = fill(say("work-plan-approval"), &[("version", &base)]);
            return Ok(NextStep {
                deliver: Some(delivery("record_decision", cli, &fields)),
                or: Some(propose),
                ..self.step(Action::AskTheUser, text, Some(read))
            });
        }
        let spec = self.doc(DocKind::Spec)?;
        let changes = self.changes(DocKind::Spec, plan.map(|p| p.spec), spec.version)?;
        let texts = [(true, say("work-plan")), (plan.is_some(), say("work-plan-revision"))];
        let current = plan.map(|p| json!({ "version": p.version, "units": p.units, "repos": p.repos }));
        let read = Read::default()
            .some("asked_for", i.plan_request.as_ref().map(asked_for))
            .put("spec", json!({ "version": spec.version, "text": spec.text }))
            .some("spec_changes", changes)
            .put("criteria", criteria)
            .some("current", current)
            .with(self.needs())
            .with(self.place_read()?);
        Ok(NextStep {
            deliver: Some(propose),
            ..self.step(Action::Work, lines(&texts), Some(read))
        })
    }

    fn split_step(&self) -> Result<NextStep> {
        let (home, i, split) = (self.home, self.i, self.i.split.as_ref());
        let cli = format!(
            "forge intent divide {} --overview @<file> --items @<file>",
            self.place()
        );
        let overview = split.map(|s| &s.overview);
        if i.stage.waiting_for == Some(WaitingFor::Split) {
            let version = split.map_or_else(|| "<n>".into(), |s| s.version.to_string());
            let read = Read::default()
                .some("version", split.map(|s| s.version))
                .some("overview", overview)
                .some("items", split.map(|s| &s.items));
            let approve = format!(
                "forge intent decide {} split --project {} --version {version}",
                i.name, i.project
            );
            let fields = [
                ("what", "split"),
                (
                    "verdict",
                    "approved; or \"one\" when the user prefers to keep a single intent after all",
                ),
                ("version", "the version in read.version"),
                ("items", "the full list the user confirmed, as in read.items"),
            ];
            let again = [("overview", "as before, or changed"), ("items", "the changed list")];
            return Ok(NextStep {
                deliver: Some(delivery("record_decision", approve, &fields)),
                or: Some(delivery("propose_split", cli, &again)),
                ..self.step(Action::AskTheUser, say("split-approval"), Some(read))
            });
        }
        if i.stage.state == State::Done {
            let children = children_of(home, &i.project, &i.name)?;
            let children = children.iter().filter(|c| c.status == Status::Active).map(|c| {
                let waits: Vec<&String> = c.unmet().into_iter().map(|d| &d.name).collect();
                json!({
                    "intent": c.name, "title": c.title, "phase": c.phase, "stage": c.stage.id, "state": c.stage.state,
                    "waits_for": waits,
                })
            });
            let read = Read::default()
                .some("overview", overview)
                .put("deliveries", children.collect::<Vec<_>>());
            return Ok(self.step(Action::Stop, say("split-done"), Some(read)));
        }
        let last = split.map(|s| json!({ "overview": s.overview, "items": s.items }));
        let read = Read::default()
            .put("origin", self.origin()?)
            .with(self.place_read()?)
            .some("why_large", i.proposal.as_ref().map(|p| &p.reason))
            .put("rounds", read_rounds(home, &i.project, &i.name)?)
            .some("last_proposal", last)
            .put("profiles", profiles());
        let items = format!(
            "list of {{ key, title, description, profile: {}, type: {}, reason, depends_on: keys of other items }}",
            words::<Profile>(),
            words::<WorkType>()
        );
        Ok(NextStep {
            deliver: Some(self.ask()),
            or: Some(delivery(
                "propose_split",
                cli,
                &[("overview", "a few paragraphs in markdown"), ("items", &items)],
            )),
            ..self.step(Action::Work, say("split"), Some(read))
        })
    }

    fn triage_approval(&self) -> NextStep {
        let i = self.i;
        let large = i.proposal.as_ref().is_some_and(|p| p.large == Some(true));
        let choices = match &i.parent {
            Some(_) => String::new(),
            None => {
                let which = if large { "large" } else { "fits" };
                format!(" {}", piece("intents/triage-choices", which))
            }
        };
        let read = Read::default().put("proposal", &i.proposal).put("profiles", profiles());
        let cli = format!(
            "forge intent decide {} triage --project {} --profile <profile> --type <type> [--title \"<title>\"]",
            i.name, i.project
        );
        let fields = [
            ("what", "triage"),
            ("profile", "the profile the user confirmed"),
            ("type", "the type the user confirmed"),
            (
                "title",
                "the title, when the user confirmed the proposed one or gave another",
            ),
            (
                "verdict",
                "\"split\" when the user chose to split it; then leave profile and type out",
            ),
        ];
        let fields = &fields[..if i.parent.is_some() { 4 } else { 5 }];
        NextStep {
            deliver: Some(delivery("record_decision", cli, fields)),
            ..self.step(
                Action::AskTheUser,
                fill(say("triage-approval"), &[("choices", &choices)]),
                Some(read),
            )
        }
    }

    fn triage_step(&self) -> Result<NextStep> {
        let (i, child) = (self.i, self.i.parent.is_some());
        let second = say(if child { "triage-child" } else { "triage-large" });
        let read = Read::default()
            .put("origin", self.origin()?)
            .some("parent", self.parent()?)
            .some("proposal", child.then_some(&i.proposal))
            .with(self.needs())
            .with(self.place_read()?)
            .put("profiles", profiles());
        let cli = format!(
            "forge intent propose {} --profile <profile> --type <type> --title \"<title>\" --reason \"<reason>\"",
            self.place()
        );
        let fields = [
            ("profile", &*words::<Profile>()),
            ("type", &*words::<WorkType>()),
            (
                "title",
                "3 to 8 words, up to 60 characters: what will exist when it is done, not the user's sentence",
            ),
            ("reason", "one or two sentences, on one line"),
            (
                "large",
                "true when it holds several deliveries (--large in the terminal)",
            ),
        ];
        let fields = &fields[..if child { 4 } else { 5 }];
        Ok(NextStep {
            deliver: Some(delivery("propose_profile", cli, fields)),
            ..self.step(
                Action::Work,
                lines(&[(true, say("triage")), (true, second)]),
                Some(read),
            )
        })
    }

    /// Forge itself runs it, and only by the user.
    fn building(&self) -> NextStep {
        let (home, i) = (self.home, self.i);
        let id = i.stage.id;
        let closing = (id == StageId::Closing).then(|| read_closing(home, &i.project, &i.name));
        let closing = closing.flatten().map(|c| {
            let read = Read::default()
                .put("step", c.step)
                .some("stopped_by", c.block)
                .put("merges", c.merges);
            read.0
        });
        let units = i.units().into_iter().map(|u| {
            let r = read_unit(home, &i.project, &i.name, &u.key);
            let read = Read::default()
                .put("unit", &u.key)
                .put("title", &u.title)
                .put("state", r.as_ref().map_or(State::Pending, |r| r.state))
                .some("step", r.as_ref().map(|r| r.step))
                .some("stopped_by", r.and_then(|r| r.block));
            read.0
        });
        let read = Read::default()
            .some("mode", i.construction.as_ref().map(|c| c.own.mode))
            .put("waits_for", i.stage.waiting_for)
            .put("units", units.collect::<Vec<_>>())
            .some("closing", closing);
        let text = if i.is_closed() {
            stops("closed").to_string()
        } else {
            let runs = fill(stops(id.as_str()), &[("intent", &i.name), ("project", &i.project)]);
            let diagnosed = i.profile == Some(Profile::Bugfix) && i.construction.is_none();
            lines(&[(true, &runs), (diagnosed, short("diagnosed"))])
        };
        self.step(Action::Stop, text, Some(read))
    }

    fn not_available(&self) -> NextStep {
        let i = self.i;
        if i.profile == Some(Profile::Exploration) {
            let work = i.work.map(|w| w.to_string()).unwrap_or_default();
            return self.stop(fill(
                stops("profile-not-available"),
                &[("profile", &Profile::Exploration), ("type", &work)],
            ));
        }
        let work = i.work.map_or("null", WorkType::as_str); // only in a file changed by hand
        let chosen = i.profile.map(|p| format!(" ({p} · {work})")).unwrap_or_default();
        let mut text = fill(
            stops("stage-not-available"),
            &[("stage", &i.stage.id), ("chosen", &chosen)],
        );
        if i.held {
            text = format!("{text} {}", fill(stops("stage-waits"), &[("waits_for", &waits_for(i))]));
        }
        self.stop(text)
    }
}

const WHOLE: &str = "the whole document, in markdown";
impl Delivery {
    /// A version after the first says what changed.
    fn noted(mut self, again: bool) -> Self {
        if again {
            let note = "what changed from the last version, in one or two sentences for the user";
            self.fields.insert("note".into(), json!(note));
        }
        self
    }
}

fn step_of(home: &Path, project: &str, name: &str, by: &Actor) -> Result<NextStep> {
    let before = get_intent(home, project, name)?;
    if let Some(why) = &before.invalid {
        return invalid(format!("{}: {why}", before.name));
    }
    let i = &start_stage(home, project, name, by)?;
    let at = At { home, i };
    if i.status == Status::Canceled {
        return Ok(at.stop(stops("canceled")));
    }
    let StageView {
        id, state, waiting_for, ..
    } = i.stage;
    if !i.stage.available {
        return Ok(at.not_available());
    }
    if matches!(id, StageId::Construction | StageId::Closing) {
        return Ok(at.building());
    }
    if i.waits_before_spec() {
        let text = fill(stops("spec-waits"), &[("waits_for", &waits_for(i))]);
        return Ok(at.stop(text));
    }
    if waiting_for == Some(WaitingFor::Level) {
        let cli = format!(
            "forge intent decide {} level --project {} --level <all|impact|auto>",
            i.name, i.project
        );
        let fields = [("what", "level"), ("level", "all | impact | auto")];
        return Ok(NextStep {
            deliver: Some(delivery("record_decision", cli, &fields)),
            ..at.step(Action::AskTheUser, say("participation"), None)
        });
    }
    if waiting_for == Some(WaitingFor::Answers) {
        let rounds = read_rounds(home, project, &i.name)?;
        let read = Read::default().put("questions", open_in(&rounds, id));
        return Ok(NextStep {
            deliver: Some(at.answer_questions()),
            ..at.step(Action::AskTheUser, say("answers"), Some(read))
        });
    }
    match id {
        StageId::Split => return at.split_step(),
        StageId::Interview => return at.interview_step(),
        _ => {}
    }
    let missing = |kind| i.doc(kind).is_some_and(|d| d.missing.is_some());
    if let Some(kind) = unreadable(id, missing(DocKind::Prd), missing(DocKind::Spec)) {
        let doc = i
            .doc(kind)
            .and_then(|d| Some((d.location.as_ref()?, d.missing.as_ref()?)));
        let why = doc.map(|(place, m)| missing_text(kind, &place.at, &place.name, m));
        return Ok(at.stop(fill(stops("text-not-here"), &[("why", &why.unwrap_or_default())])));
    }
    let waits = DocKind::ALL.iter().copied().find(|k| waiting_for == Some((*k).into()));
    if let Some(step) = waits.map(|k| at.review_step(k, by)).transpose()?.flatten() {
        return Ok(step);
    }
    let on = |what: WaitingFor| state == State::Running || waiting_for == Some(what);
    match id {
        StageId::Spec if on(WaitingFor::Spec) && i.is_short() => at.short_step(),
        StageId::Spec if on(WaitingFor::Spec) => match i.spec.as_ref().filter(|_| waits.is_some()) {
            Some(doc) => at.approval(DocKind::Spec, doc, say("spec-approval")),
            None => at.spec_work(),
        },
        StageId::Plan if on(WaitingFor::Plan) => at.plan_step(),
        StageId::Prd if on(WaitingFor::Prd) => match i.requirements.as_ref().filter(|_| waits.is_some()) {
            Some(doc) => at.approval(DocKind::Prd, doc, say("requirements-approval")),
            None => at.prd_work(),
        },
        _ if state == State::Waiting && waiting_for == Some(WaitingFor::Profile) => Ok(at.triage_approval()),
        _ if state == State::Running => at.triage_step(),
        _ => {
            let why = i.stage.reason.as_ref().filter(|r| !r.is_empty());
            let now = why.map_or_else(|| state.to_string(), |r| format!("{state}: {r}"));
            Ok(at.stop(fill(stops("other"), &[("stage", &id), ("state", &now)])))
        }
    }
}

// ---------- what was said and found ----------

/// What was asked and found for the product, or for the Spec: a technical answer never gets into the requirements.
fn product(rounds: &[Round]) -> impl Iterator<Item = &Round> + Clone {
    rounds.iter().filter(|r| r.stage != StageId::Spec)
}
fn technical(rounds: &[Round]) -> impl Iterator<Item = &Round> + Clone {
    rounds.iter().filter(|r| r.stage == StageId::Spec)
}
fn of_product(facts: &[Fact]) -> impl Iterator<Item = &Fact> {
    facts.iter().filter(|f| f.stage != Some(StageId::Spec))
}
fn facts<'a>(all: impl Iterator<Item = &'a Fact>) -> Vec<Value> {
    all.map(|f| json!({ "text": f.text, "source": f.source })).collect()
}
/// The settled questions, for who goes on from them.
fn answers<'a>(rounds: impl Iterator<Item = &'a Round>) -> Vec<Map<String, Value>> {
    let settled = rounds.flat_map(|r| &r.questions).filter(|q| q.state != Answered::Open);
    let one = |q: &Question| {
        let answer = match q.state {
            Answered::Answered => q.answer.as_deref(),
            Answered::Unspecified => Some("not decided yet"),
            _ => Some("out of scope"),
        };
        Read::default().put("question", &q.text).some("answer", answer).0
    };
    settled.map(one).collect()
}
/// What the user added beside the answers.
fn comments_in<'a>(rounds: impl Iterator<Item = &'a Round>) -> Vec<&'a String> {
    rounds.flat_map(|r| &r.comments).map(|c| &c.text).collect()
}
fn asked_for(d: &Decision) -> Value {
    let read = Read::default()
        .some("version", d.version)
        .some("comment", d.comment.as_ref());
    json!(read.0)
}
fn waits_for(i: &IntentView) -> String {
    let all = i.unmet().into_iter().map(|d| format!("{} ({})", d.id, d.title));
    all.collect::<Vec<_>>().join(", ")
}
fn profiles() -> Map<String, Value> {
    let about = |p: &Profile| (p.to_string(), json!(piece("intents/profiles", p.as_str())));
    Profile::ALL.iter().map(about).collect()
}
fn words<T: Word>() -> String {
    T::ALL.iter().map(|w| w.as_str()).collect::<Vec<_>>().join(" | ")
}

/// What a document has to respect, for the agent that reviews it.
pub fn review_material(home: &Path, i: &IntentView, kind: DocKind) -> Result<String> {
    let at = At { home, i };
    let Interview {
        rounds, facts: found, ..
    } = at.interview()?;
    let mut parts: Vec<(&str, Value)> = Vec::new();
    if kind == DocKind::Spec {
        let level = piece(
            "intents/participation-levels",
            i.participation.unwrap_or_default().as_str(),
        );
        parts.extend([
            ("The approved requirements", json!(at.doc(DocKind::Prd)?.text)),
            ("How much the user takes part in the technical choices", json!(level)),
            (
                "What the user answered on the technical choices",
                json!(answers(technical(&rounds))),
            ),
            ("What the user added on their own", json!(comments_in(rounds.iter()))),
            (
                "What the user answered on the product",
                json!(answers(product(&rounds))),
            ),
        ]);
    } else {
        parts.extend([
            ("Where it started", at.origin()?),
            ("What the user answered", json!(answers(product(&rounds)))),
            ("What the user added on their own", json!(comments_in(product(&rounds)))),
        ]);
    }
    let asked = i
        .decisions
        .iter()
        .filter(|d| d.what == kind.into() && d.verdict == Verdict::Changes);
    let asked: Vec<_> = asked.map(|d| &d.comment).collect();
    parts.push(("Changes the user asked for in earlier versions", json!(asked)));
    let found = match kind {
        DocKind::Spec => facts(found.iter()),
        DocKind::Prd => facts(of_product(&found)),
    };
    parts.push(("Facts found", json!(found)));
    parts.extend(at.parent()?.map(|p| ("The larger intent it is a part of", p)));
    let is_there = |v: &Value| v.as_array().is_none_or(|a| !a.is_empty());
    let shown = parts.iter().filter(|(_, v)| is_there(v)).map(|(title, v)| {
        let text = match v {
            Value::String(s) => trim(s).to_string(),
            v => serde_json::to_string_pretty(v).unwrap_or_default(),
        };
        format!("## {title}\n\n{text}")
    });
    Ok(shown.collect::<Vec<_>>().join("\n\n"))
}
