//! The intents of the software factory: what they are, and what the user and the agents say on their way. Who works on
//! them, a conversation or the construction, is in `flow`.

use serde_json::{Value, json};

use super::{
    Action, Context,
    projects::REVIEW,
    schema::{Field, Kind, Kind::*, may, need},
    tasks::TRASH,
    writing,
};
use crate::{
    clock,
    error::{Result, invalid},
    flow::{
        delete, intents, issues, plan, prd, review_settings, reviews, rounds, split,
        types::{Actor, DocKind, IntentView, State, Status},
    },
    llm::agent,
    projects::{
        areas, comments, home, notes, project,
        pulse::Status as Pulse,
        resume::{self, Standing},
        tasks,
    },
};

pub(super) const PROFILES: &[&str] = &["bugfix", "express", "refactor", "feature", "exploration"];
pub(super) const TYPES: &[&str] = &["feat", "fix", "refactor", "perf", "docs", "test", "build", "chore"];
pub(super) const LEVELS: &[&str] = &["all", "impact", "auto"];

pub(super) const INTENT: Field = need(
    "intent",
    Text,
    "Intent number or full name, e.g. \"0012\" or \"0012-monthly-transactions\" (from list_intents)",
);
/// Never one of the scopes without a project.
pub(super) const OWN: Field = need("project", Scope, "Project id or name");
pub(super) const IN: Field = may(
    "project",
    Scope,
    "Project id or name. Leave out when only one project has that intent.",
);
pub(super) const VERSION: Field = may("version", Whole, "Leave out for the latest");
pub(super) const COMPARE: Field = may(
    "compare",
    Whole,
    "An earlier version: adds the lines gone and new since it",
);
pub(super) const DOCUMENT: Field = need("document", Choice(&["requirements", "spec"]), "Which document");
pub(super) const BASE: Field = need("base", Whole, "The version it was made from; 0 for the first");
pub(super) const NOTE: Field = may(
    "note",
    Text,
    "What changed from that version, in one or two sentences for the user",
);
pub(super) const TEXT: Field = need(
    "text",
    Text,
    "The whole document in markdown, in the user's language, with the sections next_step describes",
);
const WORDS: Kind = List(&Text);

pub(super) const SPLIT_ITEM: &[Field] = &[
    need(
        "key",
        Text,
        "Short name used in depends_on: lowercase letters, numbers and hyphens, e.g. \"sign-in\"",
    ),
    need("title", Text, "The result for the user, one line"),
    need("description", Text, "What it delivers, in markdown, readable by itself"),
    need("profile", Choice(PROFILES), "Workflow profile"),
    need("type", Choice(TYPES), "Kind of change"),
    need("reason", Text, "Why it is a delivery of its own, one line"),
    may("depends_on", WORDS, "Keys of the deliveries it needs ready"),
];
pub(super) const PLAN_UNIT: &[Field] = &[
    need(
        "key",
        Text,
        "Short name used in depends_on: lowercase letters, numbers and hyphens, e.g. \"sign-in\"",
    ),
    need("title", Text, "What it delivers, 3 to 8 words"),
    need("description", Text, "What can be demonstrated when it is done"),
    may(
        "criteria",
        WORDS,
        "Criteria of the requirements it covers (C1, C2…); empty only for one that prepares others",
    ),
    may(
        "repos",
        WORDS,
        "Names of the repos it touches: the project's, or those of repos (to create)",
    ),
    may("depends_on", WORDS, "Keys of the work units it needs ready"),
];
/// `host` and `private` are only the user's: the tools do not take them.
const REPO: &[Field] = &[
    need("name", Text, "Name of the repo, e.g. \"store-api\""),
    need(
        "folder",
        Text,
        "Its folder; \".\" when the project's folder itself is the repo",
    ),
    may("host", Choice(&["github", "gitlab"]), "Also create it there, private").or_null(),
];
pub(super) const PLAN_REPO: &[Field] = &[
    need("name", Text, "Name of the repo, e.g. \"store-api\""),
    need(
        "folder",
        Text,
        "Its folder inside the project's folder; \".\" when that folder itself is the repo",
    ),
];
pub(super) const REPOS_ASKED: Field = may(
    "repos",
    List(&Object(REPO)),
    "The repos to create, when the user changed them",
);
const QUESTION: &[Field] = &[
    need("text", Text, "The question, one line"),
    need("recommended", Text, "The answer you recommend"),
    may("options", WORDS, "Up to 8 short answers to choose from"),
    may("why", Text, "Why you recommend it, one line"),
];
const ANSWER: &[Field] = &[
    need("id", Text, "Question id, e.g. Q2"),
    may("answer", Text, "What the user answered"),
    may("recommended", Flag, "The user accepted the recommended answer"),
    may("out_of_scope", Flag, "The user leaves it out of this intent"),
    may("unspecified", Flag, "The user does not know yet: it is decided later"),
];
const FACT: &[Field] = &[
    need("text", Text, "The fact, in one plain sentence"),
    need(
        "source",
        Text,
        "Where you saw it: a file from the project's folder with the line (\"src/a.ts:42\"), a note (\"notes/Plans/x.md\"), a link, or \"origin\" for what the intent started from",
    ),
];
const FINDING: &[Field] = &[
    need("id", Text, "The finding, e.g. F1"),
    need("outcome", Choice(&["fixed", "kept"]), "What was done"),
    need(
        "note",
        Text,
        "What changed, or why it stays, in one or two sentences for the user, in their language",
    ),
];

// What each takes, the same for the app, the terminal and the agents.
pub(super) const CREATE: &[Field] = &[
    OWN,
    may("task", Text, "Task id the intent starts from (from list_tasks)"),
    may(
        "title",
        Text,
        "Short title. Optional: without it, the task's title or the start of the idea is used",
    ),
    may(
        "idea",
        Text,
        "What the user wants to solve, in their words (markdown); only without a task or an issue",
    ),
    may(
        "issue",
        Text,
        "Link of the GitHub or GitLab issue the intent starts from (from list_issues, or given by the user)",
    ),
    may("parent", Text, "A split intent this one is another delivery of"),
    may(
        "depends_on",
        WORDS,
        "Intents that have to be ready before this one is built, by number or name",
    ),
    may("profile", Choice(PROFILES), "Workflow profile the user confirmed"),
    may("type", Choice(TYPES), "Kind of change the user confirmed"),
];
pub(super) const DECIDE: &[Field] = &[
    INTENT,
    IN,
    need(
        "what",
        Choice(&["triage", "split", "prd", "level", "spec", "plan"]),
        "What the decision is about",
    ),
    may(
        "verdict",
        Choice(&["approved", "split", "one", "changes"]),
        "approved (the default), split (triage only), one (split only) or changes (prd, spec and plan)",
    ),
    may("profile", Choice(PROFILES), "Workflow profile the user confirmed"),
    may("type", Choice(TYPES), "Kind of change the user confirmed"),
    may(
        "title",
        Text,
        "Title the user confirmed; leave out to keep the current one",
    ),
    may(
        "version",
        Whole,
        "For a split, the requirements, the Spec or the work plan: the version the user saw",
    ),
    may(
        "level",
        Choice(LEVELS),
        "For what: level. all: every technical choice goes through the user; impact: only those with impact; auto: none",
    ),
    may(
        "units",
        List(&Object(PLAN_UNIT)),
        "For a work plan the user adjusted here: the full list as they want it",
    ),
    may(
        "items",
        List(&Object(SPLIT_ITEM)),
        "For a split: the full list the user confirmed",
    ),
    may("comment", Text, "For changes: what to change, in the user's words"),
    REPOS_ASKED.about("For a work plan: the repos to create, when the user changed them here"),
    may(
        "hash",
        Text,
        "The text that was read: refused when it is another by now",
    ),
];
pub(super) const ASK: &[Field] = &[
    INTENT,
    IN,
    need(
        "questions",
        List(&Object(QUESTION)),
        "From 1 to 12, in the user's language",
    ),
];
pub(super) const ANSWERS: &[Field] = &[
    INTENT,
    IN,
    may(
        "answers",
        List(&Object(ANSWER)),
        "One per question answered: id with answer, recommended, out_of_scope or unspecified",
    ),
    may(
        "all_recommended",
        Flag,
        "The user accepted the recommended answer of every question still open",
    ),
    may(
        "comment",
        Text,
        "Anything else the user said that should be taken into account, in their words",
    ),
];
pub(super) const FACTS: &[Field] = &[
    INTENT,
    IN,
    need("facts", List(&Object(FACT)), "From 1 to 20, in the user's language"),
];
pub(super) const PROPOSE: &[Field] = &[
    INTENT,
    IN,
    need("profile", Choice(PROFILES), "Workflow profile"),
    need("type", Choice(TYPES), "Kind of change"),
    need(
        "title",
        Text,
        "3 to 8 words, up to 60 characters, in the user's language: what will exist when it is done, not their sentence",
    ),
    need(
        "reason",
        Text,
        "Why, in one or two sentences on one line, in the user's language",
    ),
    may(
        "large",
        Flag,
        "True when it holds several results that could be used and approved separately: the user is then offered to split it",
    ),
];
pub(super) const SPLIT: &[Field] = &[
    INTENT,
    IN,
    need(
        "overview",
        Text,
        "What every delivery needs to know: the whole, who it is for, the decisions taken, what stays out",
    ),
    need(
        "items",
        List(&Object(SPLIT_ITEM)),
        "From 2 to 20 deliveries, in the suggested order",
    ),
];
pub(super) const PLAN: &[Field] = &[
    INTENT,
    IN,
    need(
        "units",
        List(&Object(PLAN_UNIT)),
        "Every work unit, in the suggested order",
    ),
    may(
        "repos",
        List(&Object(PLAN_REPO)),
        "Repos the plan needs and the project does not have: Forge creates them when the construction starts. Leave out when there is none",
    ),
    BASE.about("The version of the plan it replaces; 0 for the first"),
    need("spec", Whole, "The version of the approved Spec it was made from"),
    NOTE,
];
pub(super) const RELATE: &[Field] = &[
    INTENT,
    IN,
    may(
        "depends_on",
        WORDS,
        "The full list of intents it depends on, by number or name; [] for none",
    ),
    may("order", Whole, "Place among the others, from 1; null for none").or_null(),
    may("parent", Text, "The split intent it is a delivery of; null for none").or_null(),
    may(
        "release",
        Flag,
        "true: go on without waiting for its dependencies; false: wait again",
    ),
];
pub(super) const FINDINGS: &[Field] = &[
    INTENT,
    IN,
    need("findings", List(&Object(FINDING)), "What became of each"),
];
pub(super) const SPEC_FIELDS: [Field; 2] = [
    may(
        "requirements",
        Whole,
        "The version of the approved requirements it answers to; not for a diagnosis or a mini-spec",
    ),
    may(
        "repos",
        WORDS,
        "For a diagnosis or a mini-spec, in a project with more than one repo: the names of those it touches",
    ),
];

// ---------- the same for every entry ----------

/// Who acts: the agent that called, or the user by the app or by the terminal.
pub(super) fn by(c: &Context) -> Actor {
    Actor::new(match &c.agent {
        Some(agent) => agent,
        None if c.entry == "app" => "ui",
        None => "cli",
    })
}
/// The project and the name of the intent asked for.
pub(super) fn at(c: &Context) -> Result<(String, String)> {
    let name = c.text("intent").trim();
    if name.is_empty() {
        return invalid("intent is required");
    }
    if c.has("project") {
        return Ok((c.project().into(), name.into()));
    }
    intents::find_intent(&c.home, name).map(|f| (f.project, f.name))
}
pub(super) fn the_intent(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    intents::get_intent(&c.home, &project, &name)
}
pub(super) fn kind(c: &Context) -> Result<DocKind> {
    match c.text("document") {
        "requirements" => Ok(DocKind::Prd),
        "spec" => Ok(DocKind::Spec),
        _ => invalid("document is requirements or spec"),
    }
}

/// Reads the issue first, which takes seconds and writes nothing.
pub(super) fn create(c: &Context) -> Result<intents::Created> {
    let issue = intents::issue_for(&c.home, c.project(), &c.input)?;
    let _turn = writing();
    intents::create_intent(&c.home, c.project(), &c.input, &by(c), issue.as_ref())
}
pub(super) fn decide(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    split::decide_on(&c.home, &project, &name, &c.input, &by(c))
}
pub(super) fn ask(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    rounds::ask_questions(&c.home, &project, &name, &c.input["questions"], &by(c))
}
pub(super) fn answer(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    rounds::answer_questions(&c.home, &project, &name, &c.input, &by(c))
}
pub(super) fn facts(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    rounds::record_facts(&c.home, &project, &name, &c.input["facts"], &by(c))
}
pub(super) fn close(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    rounds::close_interview(&c.home, &project, &name, &by(c))
}
pub(super) fn propose(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    intents::propose_profile(&c.home, &project, &name, &c.input, &by(c))
}
pub(super) fn divide(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    split::propose_split(&c.home, &project, &name, &c.input, &by(c))
}
pub(super) fn propose_plan(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    plan::propose_plan(&c.home, &project, &name, &c.input, &by(c))
}
pub(super) fn submit(c: &Context, kind: DocKind) -> Result<IntentView> {
    let (project, name) = at(c)?;
    prd::submit_doc(&c.home, &project, &name, kind, &c.input, &by(c))
}
pub(super) fn relate(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    split::set_relations(&c.home, &project, &name, &c.input, &by(c))
}
pub(super) fn reopen(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    intents::reopen_intent(&c.home, &project, &name, &by(c))
}
/// The findings answered are those of the document that has some open.
pub(super) fn answer_findings(c: &Context) -> Result<(IntentView, DocKind)> {
    let i = the_intent(c)?;
    let open = i.spec.as_ref().is_some_and(|d| d.review.open > 0);
    let kind = if open { DocKind::Spec } else { DocKind::Prd };
    reviews::answer_findings(&c.home, &i, &json!({ "findings": c.input["findings"] }))?;
    Ok((intents::get_intent(&c.home, &i.project, &i.name)?, kind))
}

fn review_shown(c: &Context) -> Value {
    json!({ "review": review_settings::read(&c.home), "agents": agent::answering() })
}

fn standing(i: &IntentView) -> Standing {
    if i.is_closed() {
        Standing::Done
    } else if i.needs_you {
        Standing::Waiting
    } else if i.stage.state == State::Running || i.is_reviewing() {
        Standing::Running
    } else if i.stage.available && matches!(i.stage.state, State::Pending | State::Changes) && i.unmet().is_empty() {
        // changes asked for are work for the agent, as much as a stage not started
        Standing::Ready
    } else {
        Standing::Later
    }
}

fn here(c: &Context) -> Result<Vec<String>> {
    let shown = home::load(&c.home, &clock::now())?;
    Ok(shown.projects.into_iter().map(|p| p.id).collect())
}

/// What was left halfway in the current area.
fn left_off(c: &Context) -> Result<Value> {
    let dir = &c.home;
    let shown = home::load(dir, &clock::now())?;
    let moving = shown
        .projects
        .iter()
        .filter(|p| matches!(p.status, Pulse::Active | Pulse::Waiting))
        .map(|p| p.id.clone());
    let all = areas::read(dir);
    let current = areas::current(dir, &all);
    let mut ids: Vec<String> = all
        .iter()
        .filter(|a| current == areas::ALL_AREAS || a.id == current)
        .map(|a| areas::loose_id(&a.id))
        .collect();
    ids.extend(moving);
    let mut boards = Vec::new();
    let mut said = Vec::new();
    for id in &ids {
        let Ok(board) = tasks::board(dir, id) else { continue };
        for t in board.tasks.iter().filter(|t| t.comments.unwrap_or(0) > 0) {
            for x in comments::list(dir, id, &t.id)? {
                said.push((id.clone(), t.id.clone(), x.created));
            }
        }
        boards.push((id.clone(), board));
    }
    let real: Vec<String> = ids.iter().filter(|id| !areas::is_loose(id)).cloned().collect();
    let list: Vec<(Value, Standing)> = intents::list_intents_across(dir, &real)?
        .iter()
        .map(|i| (json!(i), standing(i)))
        .collect();
    let (notes, _) = notes::recent(dir, &ids, 100);
    Ok(json!(resume::of(&resume::From {
        projects: &boards,
        comments: &said,
        notes: &notes,
        intents: &list,
        now: clock::now().timestamp().as_millisecond(),
    })))
}

pub const ACTIONS: &[Action] = &[
    Action::read(
        "home.resume",
        "Where you left off",
        "The unfinished things last worked on in the current area, and what to start when there are few",
        &[],
        left_off,
    )
    .gives("Resume")
    .by_tool("overview"),
    Action::read(
        "intent.list",
        "The intents",
        "The intents of a project, or of the current area's projects",
        &[may("project", Scope, "Left out: every project of the current area")],
        |c| {
            Ok(json!(if c.has("project") {
                intents::list_intents(&c.home, c.project())?
            } else {
                intents::list_intents_across(&c.home, &here(c)?)?
            }))
        },
    )
    .gives("IntentView[]")
    .by_tool("list_intents"),
    Action::read(
        "intent.get",
        "An intent",
        "One intent with its history, answers, facts and, when divided, its own intents",
        &[INTENT, IN],
        |c| {
            let i = the_intent(c)?;
            let (home, project, name) = (&c.home, &i.project, &i.name);
            let asked = rounds::read_interview(home, project, name)?;
            let issue = intents::read_issue(home, project, name)?;
            Ok(json!({
                "intent": i,
                "history": intents::intent_history(home, project, name)?,
                "rounds": asked.rounds,
                "facts": asked.facts,
                "children": intents::children_of(home, project, name)?,
                "issue": issue.as_deref().map(issues::issue_to_show),
                "criteria": prd::read_criteria(home, project, name),
            }))
        },
    )
    .gives("IntentPage")
    .by_tool("get_intent"),
    Action::work(
        "intent.create",
        "Start an intent",
        "From an idea, a task or an issue; the one already in progress for it comes back instead",
        CREATE,
        |c| create(c).map(|r| json!(r)),
    )
    .gives("{ intent: IntentView; existing: boolean }")
    .by_tool("create_intent"),
    Action::write(
        "intent.decide",
        "Decide",
        "The user's answer to what an intent waits for: the triage, a split, the requirements, the Spec, how much they take part, the work plan",
        DECIDE,
        |c| super::flow::and_go_on(c, decide),
    )
    .gives("IntentView")
    .by_tool("record_decision"),
    Action::write(
        "intent.answer",
        "Answer the questions",
        "The user's answers to what the agent asked: some or all, and they can change until the stage ends",
        ANSWERS,
        |c| super::flow::and_go_on(c, answer),
    )
    .gives("IntentView")
    .by_tool("answer_questions"),
    Action::write(
        "intent.relate",
        "Relate intents",
        "What an intent depends on, its order, the divided one it belongs to, or going on without waiting; what is left out stays",
        RELATE,
        |c| relate(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .by_tool("set_intent_relations"),
    Action::write(
        "intent.reopen",
        "Reopen an intent",
        "Bring a canceled intent back to the stage it was in",
        &[INTENT, IN],
        |c| reopen(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .by_tool("reopen_intent"),
    Action::write(
        "intent.restore",
        "Restore an intent",
        "Bring back a deleted intent, with the canceled ones that came from it",
        &[OWN, TRASH],
        |c| Ok(json!({ "refs": delete::restore_intent(&c.home, c.project(), c.text("trash"))? })),
    )
    .gives("{ refs: string[] }")
    .tool("restore_intent"),
    Action::read(
        "intent.document",
        "Read a document",
        "The requirements or the Spec of an intent: a version, and what changed since another",
        &[INTENT, IN, DOCUMENT, VERSION, COMPARE],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(prd::read_doc(&c.home, &project, &name, kind(c)?, &c.input)?))
        },
    )
    .gives("DocRead")
    .by_tool("read_spec"),
    Action::write(
        "intent.submit",
        "Send a document",
        "A new version of the requirements or the Spec, whole, for the user to approve",
        &[INTENT, IN, DOCUMENT, TEXT, BASE, NOTE, SPEC_FIELDS[0], SPEC_FIELDS[1]],
        |c| submit(c, kind(c)?).map(|i| json!(i)),
    )
    .gives("IntentView")
    .by_tool("submit_spec"),
    Action::write(
        "intent.propose",
        "Suggest the type",
        "The workflow profile, the type of change and a title, for the user to confirm",
        PROPOSE,
        |c| propose(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("propose_profile"),
    Action::write(
        "intent.divide",
        "Suggest how to divide it",
        "The overview and the list of intents a large one becomes, for the user to confirm",
        SPLIT,
        |c| divide(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("propose_split"),
    Action::write(
        "intent.plan",
        "Suggest the work plan",
        "The work units of an approved Spec, for the user to adjust and approve",
        PLAN,
        |c| propose_plan(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("propose_plan"),
    Action::write(
        "interview.ask",
        "Ask the user",
        "A round of questions, each with a recommended answer; the intent then waits",
        ASK,
        |c| ask(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("ask_questions"),
    Action::write(
        "interview.fact",
        "Record what was found",
        "What an agent found out by itself, each with where it saw it",
        FACTS,
        |c| facts(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("record_fact"),
    Action::write(
        "interview.close",
        "End the interview",
        "When nothing else is needed for the requirements; refused with a question open",
        &[INTENT, IN],
        |c| close(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("close_interview"),
    Action::write(
        "review.answer",
        "Answer a review",
        "What became of each point another agent found: corrected, or why it stays",
        FINDINGS,
        |c| answer_findings(c).map(|(i, _)| json!(i)),
    )
    .gives("IntentView")
    .no_app(OF_AGENTS)
    .by_tool("answer_findings"),
    Action::work(
        "issue.list",
        "Open issues",
        "The open issues of the project's repos, read with the user's gh or glab, each with the intent that started from it",
        &[OWN, may("query", Text, "Only issues that match this text")],
        |c| {
            let query = Some(c.text("query")).filter(|q| !q.is_empty());
            Ok(json!(issues::list_issues(&c.home, c.project(), query)?))
        },
    )
    .gives("IssueRepo[]")
    .by_tool("list_issues"),
    Action::read(
        "review.settings",
        "Who reviews",
        "Whether another agent reads the documents and the code before the user, and which one, for every project",
        &[],
        |c| Ok(review_shown(c)),
    )
    .gives("ReviewSettings")
    .by_tool("get_intent_settings"),
    Action::write(
        "review.configure",
        "Change who reviews",
        "For every project; what is left out stays. One project's own is in its settings",
        REVIEW,
        |c| {
            review_settings::write(&c.home, &c.input, &agent::usable())?;
            Ok(review_shown(c))
        },
    )
    .gives("ReviewSettings")
    .by_tool("set_intent_settings"),
];

const OF_AGENTS: &str = "it is what an agent delivers at a stage; the user answers it in the app";

/// Whether one that is canceled or done, which is what can be deleted, counts for a list.
pub(super) fn is_active(i: &IntentView) -> bool {
    i.status == Status::Active
}
pub(super) fn live_projects(c: &Context) -> Result<Vec<String>> {
    let all = project::list(&c.home)?;
    Ok(super::tools::views::live(&c.home, &all)
        .into_iter()
        .filter(|id| !areas::is_loose(id))
        .collect())
}
