//! Large ideas: the agent proposes a list of deliveries, the user adjusts and confirms it, and each becomes an intent. The
//! original stays as their parent. Also the relations between intents, and the door of every decision of the user.

use std::path::Path;

use serde_json::Value;

use super::{
    graph::{creation_order, cycle_in},
    intents::{
        REASON_MAX, TITLE_MAX, change, children_of, decide, dependencies, from_triage, get_intent, log, need_folder,
        parent_of, signed, write_intent, write_new,
    },
    plan::{BAD_KEY, decide_plan},
    prd::decide_doc,
    rounds::{choose_level, to_interview},
    types::*,
};
use crate::{
    error::*,
    text::{len, trim},
};

const ITEMS_MAX: usize = 20;
const TEXT_MAX: usize = 4_000;

fn long_text(v: &Value, what: &str) -> Result<String> {
    match v.as_str() {
        Some(s) if trim(s).is_empty() => invalid(format!("{what} is required")),
        Some(s) if len(s) > TEXT_MAX => invalid(format!("{what} takes up to {TEXT_MAX} characters")),
        Some(s) => Ok(trim(s).into()),
        None => invalid(format!("{what} is required")),
    }
}

fn read_item(x: &Value, n: usize) -> Result<SplitItem> {
    let at = |what: &str| format!("delivery {n}: {what}");
    if !x.is_object() {
        return invalid(format!("delivery {n} is not an object"));
    }
    let Some(key) = x["key"].as_str().filter(|k| is_unit_key(k)) else {
        return invalid(at(BAD_KEY));
    };
    let mut depends_on: Vec<String> = Vec::new();
    match &x["depends_on"] {
        Value::Null => {}
        Value::Array(a) if a.iter().all(Value::is_string) => {
            for d in a.iter().filter_map(Value::as_str) {
                if !depends_on.iter().any(|x| x == d) {
                    depends_on.push(d.into());
                }
            }
        }
        _ => return invalid(at("depends_on is a list of keys")),
    }
    Ok(SplitItem {
        key: key.into(),
        title: one_line(&x["title"], &at("the title"), TITLE_MAX)?,
        description: long_text(&x["description"], &at("the description"))?,
        profile: pick(&x["profile"], &at("the profile"))?,
        work: pick(&x["type"], &at("the type"))?,
        reason: one_line(&x["reason"], &at("the reason"), REASON_MAX)?,
        depends_on,
        created: None,
        made_by: None,
    })
}
fn read_items(v: &Value, least: usize) -> Result<Vec<SplitItem>> {
    let Some(all) = v.as_array().filter(|a| (least..=ITEMS_MAX).contains(&a.len())) else {
        return invalid(format!("a split has from {least} to {ITEMS_MAX} deliveries"));
    };
    let items = all
        .iter()
        .zip(1..)
        .map(|(x, n)| read_item(x, n))
        .collect::<Result<Vec<_>>>()?;
    let is_there = |key: &String| items.iter().any(|x| x.key == *key);
    if (1..items.len()).any(|n| items[..n].iter().any(|x| x.key == items[n].key)) {
        return invalid("two deliveries have the same key");
    }
    for x in &items {
        if let Some(d) = x.depends_on.iter().find(|d| !is_there(d)) {
            return invalid(format!("\"{}\" depends on \"{d}\", which is not in the list", x.key));
        }
    }
    if let Some(cycle) = cycle_in(&items) {
        return invalid(format!("the dependencies go around in a circle: {}", cycle.join(" → ")));
    }
    Ok(items)
}

fn need_split(it: &IntentFile) -> Result<()> {
    it.need_active()?;
    match it.state(StageId::Split) {
        None => invalid("the user has not chosen to split this intent; that is decided in the triage"),
        Some(State::Done) => invalid("this intent is already split; create_intent with parent adds another"),
        _ if it.split.as_ref().is_some_and(|s| s.confirmed.is_some()) => {
            invalid("the list is confirmed; confirm it again to finish creating")
        }
        _ => Ok(()),
    }
}

/// `overview`, `items`: a new proposal replaces the one still open, with the next version.
pub fn propose_split(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let overview = long_text(&input["overview"], "the overview")?;
    let items = read_items(&input["items"], 2)?;
    let count = items.len().to_string();
    let r = change(home, project, name, by, |it, _, _| {
        need_split(it)?;
        if it.waits_for(StageId::Split) == Some(WaitingFor::Answers) {
            return invalid("there are questions waiting for the user; call next_step");
        }
        let stamp = Stamp::now(home, by);
        it.wait(StageId::Split, WaitingFor::Split, &stamp.at);
        it.split = Some(Split {
            version: it.split.as_ref().map_or(0, |s| s.version) + 1,
            overview,
            items,
            stamp,
            confirmed: None,
        });
        Ok(true)
    })?;
    log(home, project, by, "intent.split_proposed", &r, None, Some(count));
    Ok(r.view)
}

/// Every decision of the user goes through here; `what` says on what, and the rest is of each.
pub fn decide_on(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    match input["what"].as_str() {
        Some("triage") => {
            let was_short = get_intent(home, project, name)?.is_short();
            let now = decide(home, project, name, input, by)?;
            if was_short && !now.is_short() {
                to_interview(home, project, name, by)
            } else {
                Ok(now)
            }
        }
        Some("prd") => decide_doc(home, project, name, DocKind::Prd, input, by),
        Some("spec") => decide_doc(home, project, name, DocKind::Spec, input, by),
        Some("level") => choose_level(home, project, name, &input["level"], by),
        Some("plan") => decide_plan(home, project, name, input, by),
        Some("split") => match &input["verdict"] {
            Value::Null => confirm_split(home, project, name, input, by),
            v if *v == "approved" => confirm_split(home, project, name, input, by),
            v if *v == "one" => keep_as_one(home, project, name, by),
            _ => invalid("the verdict on the split is one of: approved, one"),
        },
        _ => invalid("what is one of: triage, split, prd, level, spec, plan"),
    }
}

/// Creates the children. The list comes whole, with the version it was made from: what the user saw, never "whatever is
/// proposed now". Cut in the middle, confirming again goes on with the confirmed list and creates only what is missing.
fn confirm_split(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    need_folder(home, project)?;
    let mut n = 0;
    let r = change(home, project, name, by, |it, folder, _| {
        it.need_active()?;
        if it.is_done(StageId::Split) {
            return invalid("this intent is already split");
        }
        let waits = it.waits_for(StageId::Split) == Some(WaitingFor::Split);
        let Some(mut split) = it.split.clone().filter(|_| waits) else {
            return invalid("there is no proposed list to confirm");
        };
        if split.confirmed.is_none() {
            if !is_number(&input["version"], split.version) {
                return Err(Error::new(
                    Code::Stale,
                    format!("the list changed: it is at version {}; look at it again", split.version),
                ));
            }
            let mut items = read_items(&input["items"], 1)?;
            let by_agent = Some(&split.stamp.via).filter(|via| is_agent(via));
            for x in &mut items {
                let proposed = split.items.iter().any(|p| p.key == x.key);
                x.made_by = by_agent.filter(|_| proposed).cloned();
            }
            split.items = items;
            split.confirmed = Some(now());
            it.split = Some(split.clone());
            write_intent(home, project, folder, it)?;
        }
        let made = children_of(home, project, folder)?;
        for key in creation_order(&split.items) {
            let Some(at) = split.items.iter().position(|x| x.key == key) else {
                continue;
            };
            let has = split.items[at].created.as_ref();
            if !has.is_some_and(|c| made.iter().any(|m| m.name == *c)) {
                let there = made.iter().rfind(|m| m.key.as_ref() == Some(&key));
                let child = match there {
                    Some(m) => m.name.clone(),
                    None => write_new(home, project, child_of(folder, &split, at, signed(home, by)), by, None)?,
                };
                split.items[at].created = Some(child);
            }
            it.split = Some(split.clone());
            write_intent(home, project, folder, it)?;
            n += 1;
        }
        let by = signed(home, by);
        it.set(StageId::Split, State::Done, &by.stamp.at);
        it.decide(&by, What::Split, Verdict::Approved).version = Some(split.version);
        Ok(true)
    })?;
    log(home, project, by, "intent.split", &r, None, Some(n.to_string()));
    Ok(r.view)
}

/// Pre-triaged: the triage is pending with its suggestion already there, and nothing starts by itself. `at`: of the item.
fn child_of(parent: &str, split: &Split, at: usize, created: Signed) -> IntentFile {
    let x = split.items[at].clone();
    let name = |key: &String| split.items.iter().find(|i| i.key == *key)?.created.clone();
    IntentFile {
        origin: Origin::Idea { text: x.description },
        parent: Some(parent.into()),
        order: Some(at as i64 + 1),
        depends_on: x.depends_on.iter().filter_map(name).collect(),
        stages: from_triage(StageRecord::new(State::Pending, &created.stamp.at)),
        proposal: Some(Proposal {
            profile: x.profile,
            work: x.work,
            title: x.title.clone(),
            reason: x.reason,
            large: None,
            stamp: split.stamp.clone(),
        }),
        title: x.title,
        key: Some(x.key),
        last: created.stamp.clone(),
        created,
        made_by: x.made_by,
        ..IntentFile::default()
    }
}

/// Back to one intent, while nothing was created: the triage waits again with its suggestion.
fn keep_as_one(home: &Path, project: &str, name: &str, by: &Actor) -> Result<IntentView> {
    let r = change(home, project, name, by, |it, _, _| {
        need_split(it)?;
        let by = signed(home, by);
        let at = &by.stamp.at;
        it.stages = from_triage(if it.proposal.is_some() {
            StageRecord::waiting(WaitingFor::Profile, at)
        } else {
            StageRecord::new(State::Pending, at)
        });
        it.split = None;
        it.decide(&by, What::Split, Verdict::One);
        Ok(true)
    })?;
    log(home, project, by, "intent.kept_one", &r, None, None);
    Ok(r.view)
}

/// What the intent depends on (`depends_on`), its place among the others (`order`), its `parent`, and going on without
/// waiting (`release`).
pub fn set_relations(home: &Path, project: &str, name: &str, input: &Value, by: &Actor) -> Result<IntentView> {
    let order = match input.get("order") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => match whole(v).filter(|n| *n > 0) {
            None => return invalid("the order is a whole number from 1"),
            n => Some(n),
        },
    };
    let release = match input.get("release") {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => return invalid("release is true or false"),
    };
    if ["depends_on", "order", "parent", "release"]
        .iter()
        .all(|k| input.get(k).is_none())
    {
        return invalid("say what to change: depends_on, order, parent or release");
    }
    let (mut related, mut released) = (false, false);
    let r = change(home, project, name, by, |it, folder, _| {
        it.need_active()?;
        if let Some(parent) = input.get("parent") {
            let parent = match parent {
                Value::Null => None,
                v => Some(parent_of(home, project, v.as_str().unwrap_or_default())?),
            };
            if parent.is_some() && it.stages.contains_key(&StageId::Split) {
                return invalid("a split intent cannot go under another: there is only one level");
            }
            if parent != it.parent {
                it.parent = parent;
                it.key = None;
                related = true;
            }
        }
        // a new parent can close a circle too
        if input.get("depends_on").is_some() || !input["parent"].is_null() {
            let refs = match &input["depends_on"] {
                Value::Null => serde_json::json!(it.depends_on),
                refs => refs.clone(),
            };
            let next = dependencies(home, project, Some(folder), &refs, it.parent.as_deref())?;
            if next != it.depends_on {
                related = true;
                if next.iter().any(|d| !it.depends_on.contains(d)) {
                    // released for the ones it had
                    it.released = None;
                }
                it.depends_on = next;
            }
        }
        if let Some(order) = order.filter(|o| *o != it.order) {
            it.order = order;
            related = true;
        }
        if let Some(release) = release.filter(|r| *r != it.released.is_some()) {
            it.released = release.then(|| signed(home, by));
            released = true;
        }
        Ok(related || released)
    })?;
    if related {
        let ids: Vec<&str> = r.view.depends_on.iter().map(|d| d.id.as_str()).collect();
        let to = Some(ids.join(", ")).filter(|t| !t.is_empty());
        log(home, project, by, "intent.related", &r, None, to);
    }
    if released {
        let kind = if release == Some(true) {
            "intent.released"
        } else {
            "intent.held"
        };
        log(home, project, by, kind, &r, None, None);
    }
    Ok(r.view)
}
