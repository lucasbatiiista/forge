//! The interview: questions to the user, in rounds, answered on the page or in the chat, and the facts the agent found,
//! each with its source, in `projects/<id>/work/<intent>/interview.yaml`. A round waits until every question of it is
//! settled. The split of a large idea and the Spec ask in the same file.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    intents::{Changed, change, folder_of, get_intent, log, signed, stage_of, user, work_dir},
    reviews::open_findings,
    types::*,
};
use crate::{
    disk,
    error::*,
    formats::yaml,
    projects::settings::{self, expand},
    re, system,
    text::{len, trim},
};

const QUESTIONS_MAX: usize = 12;
const OPTIONS_MAX: usize = 8;
const TEXT_MAX: usize = 600;
const ANSWER_MAX: usize = 4_000;
const FACTS_MAX: usize = 20;
const SOURCE_MAX: usize = 500;

fn file_of(home: &Path, project: &str, folder: &str) -> PathBuf {
    work_dir(home, project).join(folder).join("interview.yaml")
}

fn from_file(raw: &Value) -> Interview {
    let rounds = raw["rounds"].as_array().into_iter().flatten();
    let round = |r: &Value| Round {
        questions: loose_all(&r["questions"]),
        ..loose(r)
    };
    Interview {
        schema: 1,
        rounds: rounds.map(round).collect(),
        facts: loose_all(&raw["facts"]),
    }
}
fn read(home: &Path, project: &str, folder: &str) -> Result<Interview> {
    let file = file_of(home, project, folder);
    if !file.exists() {
        return Ok(from_file(&Value::Null));
    }
    let raw = match yaml::parse(&disk::read(&file)?) {
        Ok(raw) => raw,
        Err(e) => return invalid(format!("{folder}: interview.yaml is not valid YAML: {e}")),
    };
    let all = |v: &Value, good: fn(&Value) -> bool| v.as_array().is_some_and(|a| a.iter().all(good));
    let is_round = |r: &Value| {
        let questions = r["questions"].as_array();
        questions.is_some_and(|q| q.iter().all(|q| is_given(&q["id"])))
    };
    if !all(&raw["rounds"], is_round) {
        return invalid(format!("{folder}: interview.yaml has no valid rounds"));
    }
    let is_fact = |f: &Value| ["id", "text", "source"].iter().all(|k| f[*k].is_string());
    if !raw["facts"].is_null() && !all(&raw["facts"], is_fact) {
        return invalid(format!("{folder}: interview.yaml has no valid facts"));
    }
    Ok(from_file(&raw))
}
fn write(home: &Path, project: &str, folder: &str, all: &Interview) -> Result<()> {
    save(&file_of(home, project, folder), all, &[], from_file)
}

pub fn read_interview(home: &Path, project: &str, name: &str) -> Result<Interview> {
    read(home, project, &folder_of(home, project, name)?)
}
pub fn read_rounds(home: &Path, project: &str, name: &str) -> Result<Vec<Round>> {
    Ok(read_interview(home, project, name)?.rounds)
}

/// Only the current stage's questions count as open: a split given up can leave some that nobody will answer.
pub fn open_in(rounds: &[Round], stage: StageId) -> Vec<&Question> {
    let of = rounds.iter().filter(|r| r.stage == stage);
    of.flat_map(|r| &r.questions)
        .filter(|q| q.state == Answered::Open)
        .collect()
}
/// The highest number of these ids (Q1, F2…).
fn last_of<'a>(ids: impl Iterator<Item = &'a String>) -> u32 {
    let number = |id: &String| id.get(1..).and_then(|n| n.parse().ok());
    ids.filter_map(number).max().unwrap_or(0)
}

/// The stage that asks and is running now, never one still to come.
fn asking(it: &IntentFile) -> Result<Option<StageId>> {
    it.need_active()?;
    let now = stage_of(it);
    let asks = matches!(now.id, StageId::Split | StageId::Interview | StageId::Spec);
    let good = asks && now.available && now.state != State::Done && now.waiting_for != Some(WaitingFor::Level);
    Ok(good.then_some(now.id))
}
/// The requirements are being written: what comes up then goes back to the interview.
fn is_writing(it: &IntentFile) -> Result<bool> {
    it.need_active()?;
    let now = stage_of(it);
    Ok(now.id == StageId::Prd && now.available && now.state == State::Running)
}

/// Takes the open questions out of the rounds; what was answered or said stays.
fn drop_open(rounds: &mut Vec<Round>, stage: StageId) {
    for r in rounds.iter_mut().filter(|r| r.stage == stage) {
        r.questions.retain(|q| q.state != Answered::Open);
    }
    rounds.retain(|r| !r.questions.is_empty() || !r.comments.is_empty());
}

/// A diagnosis or a mini-spec asks and finds in its own stage. When the intent becomes a larger type, that is what is known
/// of the product, for the interview to start from.
pub fn to_interview(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let r = change(home, project, name, by, |_, folder, _| {
        let mut all = read(home, project, folder)?;
        drop_open(&mut all.rounds, StageId::Spec);
        for r in all.rounds.iter_mut().filter(|r| r.stage == StageId::Spec) {
            r.stage = StageId::Interview;
        }
        for f in all.facts.iter_mut().filter(|f| f.stage == Some(StageId::Spec)) {
            f.stage = Some(StageId::Interview);
        }
        write(home, project, folder, &all)?;
        Ok(true)
    })?;
    Ok(r.view)
}

/// How much of the technical decisions goes through the user. It can change while the Spec is being made and holds from
/// there on: with less asked, what was still open goes back to the agent.
pub fn choose_level(home: &Path, project: &str, name: &str, level: &Value, by: &Actor) -> Result<IntentView> {
    let chosen: Level = pick(level, "the level of participation")?;
    let r = change(home, project, name, by, |it, folder, _| {
        it.need_active()?;
        let now = stage_of(it);
        if now.id != StageId::Spec || !now.available {
            return invalid("the level of participation is chosen while the Spec is being made");
        }
        if get_intent(home, project, folder)?.waits_before_spec() {
            return invalid(
                "this intent waits for the ones it depends on before its Spec; the user can let it go on without waiting",
            );
        }
        let before = it.participation.as_ref().map(|p| p.level);
        if before == Some(chosen) {
            return Ok(false);
        }
        let by = signed(home, by);
        it.participation = Some(Participation {
            level: chosen,
            who: by.who.clone(),
            stamp: by.stamp.clone(),
        });
        it.decide(&by, What::Level, Verdict::Approved).level = Some(chosen);
        let less = before.is_some_and(|b| chosen > b) && it.waits_for(StageId::Spec) == Some(WaitingFor::Answers);
        if less {
            let mut all = read(home, project, folder)?;
            drop_open(&mut all.rounds, StageId::Spec);
            write(home, project, folder, &all)?;
        }
        if less || !it.stages.contains_key(&StageId::Spec) {
            it.set(StageId::Spec, State::Pending, &by.stamp.at);
        }
        Ok(true)
    })?;
    log(home, project, by, "intent.level", &r, None, Some(chosen.to_string()));
    Ok(r.view)
}

fn question_in(q: &Value, n: usize) -> Result<Question> {
    let at = format!("question {n}");
    if !q.is_object() {
        return invalid(format!("{at} is not an object"));
    }
    let options = match &q["options"] {
        Value::Null => None,
        Value::Array(a) if a.is_empty() => None,
        Value::Array(a) if a.len() <= OPTIONS_MAX => {
            let option = |o| one_line(o, &format!("{at}: an option"), 200);
            Some(a.iter().map(option).collect::<Result<_>>()?)
        }
        _ => return invalid(format!("{at}: options is a list of up to {OPTIONS_MAX} texts")),
    };
    let line = |k: &str, what: &str| one_line(&q[k], &format!("{at}: {what}"), TEXT_MAX);
    Ok(Question {
        text: line("text", "the text")?,
        options,
        recommended: line("recommended", "the recommended answer")?,
        why: is_given(&q["why"]).then(|| line("why", "the reason")).transpose()?,
        ..Question::default()
    })
}

/// One more round, from the agent; the intent then waits for the user.
pub fn ask_questions(home: &Path, project: &str, name: &str, questions: &Value, by: &Actor) -> Result<IntentView> {
    let Some(given) = questions.as_array().filter(|q| (1..=QUESTIONS_MAX).contains(&q.len())) else {
        return invalid(format!("a round has from 1 to {QUESTIONS_MAX} questions"));
    };
    let numbered = given.iter().enumerate();
    let mut clean = numbered
        .map(|(n, q)| question_in(q, n + 1))
        .collect::<Result<Vec<_>>>()?;
    let r = change(home, project, name, by, |it, folder, _| {
        // a finding of the review can be a choice of the user's: asked before they read the document
        let view = get_intent(home, project, folder)?;
        let found = |kind| !open_findings(&view, kind).is_empty();
        let reopens = is_writing(it)? || (stage_of(it).waiting_for == Some(WaitingFor::Prd) && found(DocKind::Prd));
        let stage = if reopens { Some(StageId::Interview) } else { asking(it)? };
        let Some(stage) = stage else {
            return invalid("this intent is not at a stage that asks questions; call next_step");
        };
        let mut all = read(home, project, folder)?;
        let at_spec = stage == StageId::Spec;
        let found = found(if at_spec { DocKind::Spec } else { DocKind::Prd });
        let waits = it.state(stage) == Some(State::Waiting);
        if waits && !(found && it.waits_for(stage) == Some(WaitingFor::Spec)) {
            return invalid("the intent already waits for the user; call next_step to see for what");
        }
        if at_spec {
            if it.state(stage) != Some(State::Running) && !found {
                return invalid("this intent is not at its Spec yet; call next_step");
            }
            if it.participation.as_ref().is_some_and(|p| p.level == Level::Auto) {
                return invalid(
                    "the user left every technical choice to you: decide, and list each choice with its reason in the Spec",
                );
            }
        }
        let last = last_of(all.rounds.iter().flat_map(|r| &r.questions).map(|q| &q.id));
        for (n, q) in (last + 1..).zip(&mut clean) {
            q.id = format!("Q{n}");
        }
        // Still open while the stage is not waiting: a write cut in the middle, or a split given up and taken again. This
        // round takes the place of what is open.
        drop_open(&mut all.rounds, stage);
        all.rounds.push(Round {
            at: now(),
            via: by.via.clone(),
            stage,
            questions: clean,
            comments: Vec::new(),
        });
        write(home, project, folder, &all)?;
        it.wait(stage, WaitingFor::Answers, now());
        if reopens {
            it.set(StageId::Prd, State::Pending, now());
        }
        Ok(true)
    })?;
    log(
        home,
        project,
        by,
        "intent.asked",
        &r,
        None,
        Some(given.len().to_string()),
    );
    Ok(r.view)
}

/// Whether it changed; an earlier answer is kept.
fn settle(q: &mut Question, state: Answered, answer: Option<&str>, who: &str, by: &Actor) -> bool {
    if q.state == state && q.answer.as_deref() == answer {
        return false;
    }
    let before = PastAnswer {
        answer: q.answer.take().unwrap_or_default(),
        at: q.at.take().unwrap_or_default(),
        via: q.via.take().unwrap_or_default(),
    };
    if q.state == Answered::Answered {
        q.previous.push(before);
    }
    q.state = state;
    q.answer = answer.map(Into::into);
    q.who = Some(who.into());
    q.via = Some(by.via.clone());
    q.at = Some(now());
    true
}

/// The user's answers (`answers`): a text, the recommended one, "leave it out" or "not decided yet". Some can come now and
/// the rest later; one already given can change. `all_recommended`: for those still open. `comment`: anything else they want
/// taken into account.
pub fn answer_questions(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let given = match &input["answers"] {
        Value::Null => &[],
        Value::Array(a) if a.iter().all(Value::is_object) => a.as_slice(),
        _ => return invalid("answers is a list"),
    };
    let comment = match &input["comment"] {
        Value::Null => "",
        Value::String(s) => trim(s),
        _ => return invalid("the comment is a text"),
    };
    if len(comment) > ANSWER_MAX {
        return invalid(format!("the comment takes up to {ANSWER_MAX} characters"));
    }
    let all_recommended = input["all_recommended"] == true;
    if given.is_empty() && !all_recommended && comment.is_empty() {
        return invalid("there is no answer to record");
    }
    let mut n = 0;
    let r = change(home, project, name, by, |it, folder, _| {
        let stage = asking(it)?;
        let mut file = read(home, project, folder)?;
        if file.rounds.is_empty() {
            return invalid("this intent has no questions");
        }
        let Some(stage) = stage else {
            return invalid("this stage is already closed; its answers do not change");
        };
        let who = user(home);
        let mut rounds: Vec<&mut Round> = file.rounds.iter_mut().filter(|r| r.stage == stage).collect();
        if !comment.is_empty() && rounds.is_empty() {
            return invalid("nothing was asked at this stage yet, so there is no round to comment on");
        }
        for a in given {
            let mut all = rounds.iter_mut().flat_map(|r| &mut r.questions);
            let Some(q) = all.find(|q| a["id"] == q.id.as_str()) else {
                return not_found(format!("no question \"{}\" at this stage", said(a.get("id"))));
            };
            let recommended = q.recommended.clone();
            let (state, answer) = if a["out_of_scope"] == true {
                (Answered::OutOfScope, None)
            } else if a["unspecified"] == true {
                (Answered::Unspecified, None)
            } else if a["recommended"] == true {
                (Answered::Answered, Some(recommended.as_str()))
            } else {
                match a["answer"].as_str() {
                    Some(s) if len(s) > ANSWER_MAX && !trim(s).is_empty() => {
                        return invalid(format!("{}: an answer takes up to {ANSWER_MAX} characters", q.id));
                    }
                    Some(s) if !trim(s).is_empty() => (Answered::Answered, Some(trim(s))),
                    _ => {
                        return invalid(format!(
                            "{}: give an answer, recommended, out_of_scope or unspecified",
                            q.id
                        ));
                    }
                }
            };
            n += usize::from(settle(q, state, answer, &who, by));
        }
        if all_recommended {
            let all = rounds.iter_mut().flat_map(|r| &mut r.questions);
            for q in all.filter(|q| q.state == Answered::Open) {
                let recommended = q.recommended.clone();
                n += usize::from(settle(q, Answered::Answered, Some(&recommended), &who, by));
            }
        }
        if n == 0 && comment.is_empty() {
            return Ok(false);
        }
        if let Some(round) = rounds.last_mut().filter(|_| !comment.is_empty()) {
            round.comments.push(RoundComment {
                text: comment.into(),
                who: who.clone(),
                at: now(),
                via: by.via.clone(),
            });
        }
        write(home, project, folder, &file)?;
        let goes_on = match it.waits_for(stage) {
            Some(WaitingFor::Answers) => open_in(&file.rounds, stage).is_empty(),
            // a Spec already written came from the answers before: it goes back to the agent
            waits => waits == Some(WaitingFor::Spec),
        };
        if goes_on {
            // answered in the chat, the agent goes on by itself; on the page, it has to be called
            let state = if by.is_agent() { State::Running } else { State::Pending };
            it.set(stage, state, now());
        }
        Ok(true)
    })?;
    if n > 0 {
        log(home, project, by, "intent.answered", &r, None, Some(n.to_string()));
    } else if !comment.is_empty() {
        log(home, project, by, "intent.commented", &r, None, None);
    }
    Ok(r.view)
}

/// "origin", a link, or a file that exists in the project: a source nobody can open proves nothing. An absolute path is
/// kept from the project's implementation folder (or as "<repo>/…"), since the file syncs to machines with other folders.
fn source_of(home: &Path, project: &str, v: &Value, at: &str) -> Result<String> {
    let s = one_line(v, &format!("{at}: the source"), SOURCE_MAX)?;
    if s == "origin" {
        return Ok(s);
    }
    if re!("(?i)^https?://").is_match(&s) {
        if url::Url::parse(&s).is_err() {
            return invalid(format!("{at}: \"{s}\" is not a valid link"));
        }
        return Ok(s);
    }
    let end = re!("(?::[0-9]+(?:-[0-9]+)?)?$").find(&s).map_or(s.len(), |m| m.start());
    let (path, line) = s.split_at(end);
    let set = settings::read(home, project)?;
    let folder = set.folder.iter().filter(|f| f.exists);
    let repos = set.repos.iter().filter(|r| r.found);
    let roots = folder
        .map(|f| (expand(&f.path), String::new()))
        .chain(repos.filter_map(|r| Some((expand(r.path.as_deref()?), format!("{}/", r.name)))))
        .chain([(home.join("projects").join(project).join("notes"), "notes/".into())]);
    for (dir, prefix) in roots {
        let given = path.strip_prefix(&prefix).unwrap_or(path);
        let inside = system::within(&dir, &dir.join(given));
        // the folder itself is no source
        let good = !inside.is_empty() && !Path::new(&inside).is_absolute() && inside.split('/').next() != Some("..");
        if good && dir.join(&inside).exists() {
            return Ok(format!("{prefix}{inside}{line}"));
        }
    }
    invalid(format!(
        "{at}: \"{s}\" is not a file of the project; a source is a file (from the project's implementation folder, with \":line\"), a note (\"notes/…\"), a link, or \"origin\" for what the intent started from"
    ))
}

/// What the agent found by itself, so the user is not asked about it. Also while a round waits: finding out does not depend
/// on the answers. One already recorded is not repeated.
pub fn record_facts(home: &Path, project: &str, name: &str, facts: &Value, by: &Actor) -> Result<IntentView> {
    let Some(given) = facts.as_array().filter(|f| (1..=FACTS_MAX).contains(&f.len())) else {
        return invalid(format!("record from 1 to {FACTS_MAX} facts at a time"));
    };
    let mut clean = Vec::new();
    for (n, f) in given.iter().enumerate() {
        let at = format!("fact {}", n + 1);
        if !f.is_object() {
            return invalid(format!("{at} is not an object"));
        }
        let text = one_line(&f["text"], &format!("{at}: the text"), TEXT_MAX)?;
        clean.push((text, source_of(home, project, &f["source"], &at)?));
    }
    let mut added = 0;
    let r = change(home, project, name, by, |it, folder, _| {
        let stage = asking(it)?;
        if stage.is_none() && !is_writing(it)? {
            return invalid("this intent is not at a stage that records facts; call next_step");
        }
        let mut all = read(home, project, folder)?;
        let last = last_of(all.facts.iter().map(|f| &f.id));
        for (text, source) in clean {
            if all.facts.iter().any(|f| f.text == text && f.source == source) {
                continue;
            }
            added += 1;
            all.facts.push(Fact {
                id: format!("F{}", last + added),
                text,
                source,
                at: now(),
                via: by.via.clone(),
                stage: stage.filter(|s| *s == StageId::Spec),
            });
        }
        if added > 0 {
            write(home, project, folder, &all)?;
        }
        Ok(added > 0)
    })?;
    if added > 0 {
        log(home, project, by, "intent.facts", &r, None, Some(added.to_string()));
    }
    Ok(r.view)
}

/// Only with every question settled: answered, left out or not decided yet.
pub fn close_interview(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let r: Changed = change(home, project, name, by, |it, folder, _| {
        if asking(it)? != Some(StageId::Interview) {
            return invalid("this intent is not at the interview; call next_step");
        }
        let all = read(home, project, folder)?;
        let open: Vec<&str> = open_in(&all.rounds, StageId::Interview)
            .iter()
            .map(|q| q.id.as_str())
            .collect();
        if !open.is_empty() {
            return invalid(format!(
                "the interview cannot close with open questions ({}): the user answers each one, leaves it out or says it is not decided yet; call next_step",
                open.join(", ")
            ));
        }
        it.set(StageId::Interview, State::Done, now());
        Ok(true)
    })?;
    log(home, project, by, "intent.interviewed", &r, None, None);
    Ok(r.view)
}
