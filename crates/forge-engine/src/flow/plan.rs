//! The work plan: the agent proposes the work units of an approved Spec, the user adjusts the list and approves it, or asks
//! for changes. It lives in `intent.yaml` and names the version of the Spec it was made from.

use std::path::Path;

use serde_json::Value;

use super::{
    intents::{Docs, REASON_MAX, TITLE_MAX, change, latest_of, log, signed, stage_of},
    plan_list::{check_plan, check_repos, folder_of, is_place, placed},
    prd::{criteria_from, event_of, verdict_in},
    types::*,
};
use crate::{
    error::*,
    projects::settings,
    text::{len, trim},
};

const UNITS_MAX: usize = 40;
const REPOS_MAX: usize = 10;
const DESCRIPTION_MAX: usize = 4_000;

pub(super) const BAD_KEY: &str = "the key has lowercase letters, numbers and hyphens, like \"sign-in\"";

/// The shape of the list. `draft`: the user's own copy, sent with a request for changes, can be half written.
fn read_units(v: &Value, draft: bool) -> Result<Vec<PlanUnit>> {
    let Some(all) = v.as_array().filter(|a| (1..=UNITS_MAX).contains(&a.len())) else {
        return invalid(format!("a work plan has from 1 to {UNITS_MAX} work units"));
    };
    all.iter().zip(1..).map(|(x, n)| read_unit(x, n, draft)).collect()
}
fn read_unit(x: &Value, n: usize, draft: bool) -> Result<PlanUnit> {
    let at = format!("work unit {n}");
    if !x.is_object() {
        return invalid(format!("{at} is not an object"));
    }
    let Some(key) = x["key"].as_str().filter(|k| is_unit_key(k)) else {
        return invalid(format!("{at}: {BAD_KEY}"));
    };
    let list = |name: &str| {
        let mut out: Vec<String> = Vec::new();
        let all = match &x[name] {
            Value::Null => &[],
            Value::Array(a) if a.iter().all(Value::is_string) => a.as_slice(),
            _ => return invalid(format!("{at}: {name} is a list of texts")),
        };
        for text in all.iter().filter_map(Value::as_str).map(trim) {
            if !out.iter().any(|o| o == text) {
                out.push(text.into());
            }
        }
        Ok(out)
    };
    let description = trim(x["description"].as_str().unwrap_or_default());
    if description.is_empty() && !draft {
        return invalid(format!(
            "{at}: say what can be demonstrated when it is done (description)"
        ));
    }
    if len(description) > DESCRIPTION_MAX {
        return invalid(format!(
            "{at}: the description takes up to {DESCRIPTION_MAX} characters"
        ));
    }
    let untitled = match &x["title"] {
        Value::Null => true,
        t => trim(&said(Some(t))).is_empty(),
    };
    Ok(PlanUnit {
        key: key.into(),
        title: if draft && untitled {
            String::new()
        } else {
            one_line(&x["title"], &format!("{at}: the title"), TITLE_MAX)?
        },
        description: description.into(),
        criteria: list("criteria")?.iter().map(|c| c.to_uppercase()).collect(),
        repos: list("repos")?,
        depends_on: list("depends_on")?,
    })
}

/// The repos to create. What is published under the user's name is only theirs to ask for: never an agent's.
pub fn read_repos(v: &Value, by: &Actor) -> Result<Vec<PlanRepo>> {
    let Some(all) = v.as_array().filter(|a| a.len() <= REPOS_MAX) else {
        return invalid(format!("the repos to create are a list of up to {REPOS_MAX}"));
    };
    let one = |(x, n): (&Value, usize)| {
        if !x.is_object() {
            return invalid(format!("repo {n} is not an object"));
        }
        let name = one_line(&x["name"], &format!("repo {n}: the name"), 60)?;
        let folder = match x.get("folder") {
            None => name.as_str(),
            Some(v) => match v.as_str().filter(|f| len(f) <= 200) {
                Some("") => &name,
                Some(f) => f,
                None => return invalid(format!("repo {n}: the folder is a path")),
            },
        };
        let folder = folder_of(folder, None).unwrap_or_else(|| trim(folder).into());
        let host = match &x["host"] {
            Value::Null => None,
            v if *v == "" => None,
            v => Some(pick(v, "the host")?),
        };
        if host.is_some() && by.is_agent() {
            return invalid(
                "only the user can ask for a repo on GitHub or GitLab, on the page of the intent or in a terminal; leave host out",
            );
        }
        Ok(PlanRepo { name, folder, host })
    };
    all.iter().zip(1..).map(one).collect()
}

/// Where the user put a repo, here and on a host, stays when an agent sends the list again. Out of the project's folder, an
/// agent puts none.
fn as_the_user_said(mut repos: Vec<PlanRepo>, before: &[PlanRepo], by: &Actor) -> Result<Vec<PlanRepo>> {
    if !by.is_agent() {
        return Ok(repos);
    }
    for r in &mut repos {
        let had = before.iter().find(|x| x.name == r.name);
        if let Some(had) = had {
            if is_place(&had.folder) {
                r.folder.clone_from(&had.folder);
            }
            r.host = had.host.or(r.host);
        }
        if is_place(&r.folder) && had.is_none_or(|h| h.folder != r.folder) {
            return invalid(format!(
                "the folder of \"{}\" is a path inside the project's folder; only the user can choose another place, on the page of the intent or in a terminal",
                r.name
            ));
        }
    }
    Ok(repos)
}

fn names_in(home: &Path, project: &str) -> Result<Vec<String>> {
    let repos = settings::read(home, project)?.repos;
    Ok(repos.into_iter().map(|r| r.name).collect())
}

/// What is wrong with the plan, all at once.
fn need(known: &[String], criteria: &[Criterion], units: &[PlanUnit], repos: &[PlanRepo]) -> Result<()> {
    let names: Vec<String> = known.iter().chain(repos.iter().map(|r| &r.name)).cloned().collect();
    let mut problems = check_repos(repos, known, units);
    problems.append(&mut check_plan(units, criteria, &names));
    let how_many = match problems.len() {
        0 => return Ok(()),
        1 => "a problem".into(),
        n => format!("{n} problems"),
    };
    invalid(format!("the work plan has {how_many}:\n- {}", problems.join("\n- ")))
}

fn need_texts(docs: &Docs) -> Result<()> {
    if docs.unreadable(StageId::Plan).is_some() {
        return not_found(
            "the texts this plan is made from are not on this machine; call next_step to see where they are",
        );
    }
    Ok(())
}
fn stale<T>(message: String) -> Result<T> {
    Err(Error::new(Code::Stale, message))
}

/// A new plan, whole: `units`, `repos`, `spec`, `base`, `note`. It names the version of the Spec it was made from, and the
/// version of the plan it replaces.
pub fn propose_plan(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let given = read_units(&input["units"], false)?;
    let asked = match &input["repos"] {
        Value::Null => Vec::new(),
        v => read_repos(v, by)?,
    };
    let note = match &input["note"] {
        Value::Null => None,
        v => Some(one_line(v, "the note", REASON_MAX)?),
    };
    let r = change(home, project, name, by, |it, folder, docs| {
        it.need_active()?;
        let now = stage_of(it);
        let good = match now.id {
            StageId::Construction | StageId::Closing => now.state != State::Done && it.is_done(StageId::Plan),
            StageId::Plan => matches!(now.state, State::Running | State::Changes | State::Waiting),
            _ => false,
        };
        if !good {
            return invalid("this intent is not at its work plan; call next_step");
        }
        need_texts(docs)?;
        let spec = latest_of(it, DocKind::Spec, docs);
        if !is_number(&input["spec"], spec) {
            return stale(format!(
                "the approved Spec is at version {spec}; say which version this plan was made from (spec), after reading it"
            ));
        }
        let latest = it.plan.as_ref().map_or(0, |p| p.version);
        if !is_number(&input["base"], latest) {
            return stale(format!(
                "the work plan is at version {latest}; read it again (base is {latest})"
            ));
        }
        // one that another intent created meanwhile is the project's by now
        let known = names_in(home, project)?;
        let mut new = asked;
        new.retain(|r| !known.contains(&r.name));
        let before = it.plan.as_ref().map_or(&[][..], |p| &p.repos);
        let (repos, units) = placed(project, &known, as_the_user_said(new, before, by)?, given);
        let criteria = criteria_from(home, project, folder, it, docs)?;
        need(&known, &criteria, &units, &repos)?;
        let stamp = Stamp::now(home, by);
        it.wait(StageId::Plan, WaitingFor::Plan, &stamp.at);
        it.plan = Some(Plan {
            version: latest + 1,
            spec,
            units,
            repos,
            note,
            stamp,
        });
        Ok(true)
    })?;
    let version = r.view.plan.as_ref().map(|p| p.version.to_string());
    log(home, project, by, "intent.submitted", &r, Some("plan"), version);
    Ok(r.view)
}

/// The user approves the list they see, or says what to change: `verdict`, `version`, `comment`, `units`, `repos`. What they
/// changed in it comes along and is a version of theirs, so the agent starts from it.
pub fn decide_plan(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let (verdict, comment) = verdict_in(input, "the work plan")?;
    let approves = verdict == Verdict::Approved;
    let given = match &input["units"] {
        Value::Null => None,
        v => Some(read_units(v, !approves)?),
    };
    let asked = match &input["repos"] {
        Value::Null => None,
        v => Some(read_repos(v, by)?),
    };
    let r = change(home, project, name, by, |it, folder, docs| {
        it.need_active()?;
        let done = it.is_done(StageId::Plan);
        let waits = it.waits_for(StageId::Plan) == Some(WaitingFor::Plan) || (done && !approves);
        let Some(plan) = it.plan.clone().filter(|_| waits) else {
            return invalid(if done {
                "the work plan is already approved"
            } else {
                "there is no work plan waiting for a decision"
            });
        };
        if it.is_done(StageId::Closing) {
            return invalid("this intent is done; what is new is another intent");
        }
        if !is_number(&input["version"], plan.version) {
            return stale(format!(
                "the work plan is at version {}; look at it again",
                plan.version
            ));
        }
        let known = names_in(home, project)?;
        let mut new = asked.unwrap_or_else(|| plan.repos.clone());
        new.retain(|r| !known.contains(&r.name));
        let new = as_the_user_said(new, &plan.repos, by)?;
        let (repos, units) = placed(project, &known, new, given.unwrap_or_else(|| plan.units.clone()));
        if approves {
            need_texts(docs)?;
            let criteria = criteria_from(home, project, folder, it, docs)?;
            need(&known, &criteria, &units, &repos)?;
        }
        let by = signed(home, by);
        let own = if units == plan.units && repos == plan.repos {
            plan
        } else {
            Plan {
                version: plan.version + 1,
                spec: plan.spec,
                units,
                repos,
                note: None,
                stamp: by.stamp.clone(),
            }
        };
        let decision = it.decide(&by, What::Plan, verdict.clone());
        decision.version = Some(own.version);
        decision.comment = comment;
        it.plan = Some(own);
        let at = &by.stamp.at;
        it.set(StageId::Plan, if approves { State::Done } else { State::Changes }, at);
        // what stopped it was in the plan it had
        for id in [StageId::Construction, StageId::Closing] {
            if it.stages.contains_key(&id) {
                it.set(id, State::Pending, at);
            }
        }
        if let Some(c) = &mut it.construction {
            c.fixes.clear();
            c.repos = None;
        }
        Ok(true)
    })?;
    let version = r.view.plan.as_ref().map(|p| p.version.to_string());
    log(home, project, by, event_of(&verdict), &r, Some("plan"), version);
    Ok(r.view)
}
