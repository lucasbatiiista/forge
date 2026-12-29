//! Working on an intent, for an agent: what to do next, the review by another one, and the construction, which Forge runs
//! by itself.

use std::time::Duration;

use serde_json::{Map, Value, json};

use super::{
    super::{
        Context,
        flow::{self as act, CRITERIA, MODES},
        intents::{IN, INTENT, at, by, kind, the_intent},
        schema::{Field, Kind::*, may, need},
    },
    Does::*,
    Tool,
    intents::{review, shown},
    tool,
    views::put,
};
use crate::{
    error::{Result, invalid},
    flow::{build, next, review_run, types::BuildView, units},
};

/// Lines of the log at once.
const LOG_MAX: usize = 200;
/// Before an agent's program gives up on the call.
const REVIEW_WAIT: Duration = Duration::from_secs(45);

const BUILD: &[Field] = &[
    INTENT,
    IN,
    may(
        "action",
        Choice(&[
            "status", "log", "start", "approve", "changes", "evaluate", "merge", "mode", "stop",
        ]),
        "What to do",
    ),
    may("mode", Choice(MODES), "The construction mode"),
    may(
        "unit",
        Text,
        "The key of the work unit decided on; for log, only that one",
    ),
    may("head", Text, "The commits the user read or tried"),
    may("comment", Text, "What the user asks for, in their words"),
    may(
        "criteria",
        List(&Object(CRITERIA)),
        "For evaluate: every criterion, as the user said",
    ),
    may(
        "merge_mode",
        Choice(&["local", "mr"]),
        "For merge: how, in every repo; left out, the way Forge suggests",
    ),
    may(
        "push",
        Flag,
        "For a local merge: also push the main branch, when the user asks for it",
    ),
    may("after", Whole, "For log: the line to start after"),
];

fn status(c: &Context, project: &str, name: &str) -> Result<BuildView> {
    build::build_view(&c.home, project, name, None)
}

fn construction(c: &Context) -> Result<Value> {
    let (project, name) = at(c)?;
    let (home, project, name, by) = (&c.home, project.as_str(), name.as_str(), by(c));
    // only what was given: an empty field is not the same as none
    let some = |fields: &[(&str, &str)]| -> Value {
        let given = |(from, to): &(&str, &str)| Some(((*to).to_string(), c.input.get(*from)?.clone()));
        Value::Object(fields.iter().filter_map(given).collect())
    };
    match c.input["action"].as_str().unwrap_or("status") {
        "status" => {}
        "log" => {
            let unit = c.input["unit"].as_str();
            let after = c.input["after"].as_u64().and_then(|n| usize::try_from(n).ok());
            let mut events = units::flow_events(home, project, &the_intent(c)?.name, after.map_or(0, |n| n + 1), unit);
            let more = events.len() > LOG_MAX;
            events.truncate(LOG_MAX);
            return Ok(json!({ "events": events, "more": more }));
        }
        "start" => {
            let input = some(&[("mode", "mode"), ("comment", "text")]);
            build::start_build(home, project, name, &input, &by)?;
        }
        verdict @ ("approve" | "changes") => {
            let mut input = some(&[("unit", "unit"), ("head", "head"), ("comment", "comment")]);
            input["verdict"] = json!(if verdict == "approve" { "approved" } else { "changes" });
            build::decide_unit(home, project, name, &input, &by)?;
        }
        "evaluate" => {
            let input = some(&[("criteria", "criteria"), ("head", "head")]);
            build::evaluate_build(home, project, name, &input, &by)?;
        }
        "merge" => {
            let mut input = some(&[("push", "push")]);
            let mode = &c.input["merge_mode"];
            let every = |v: BuildView| v.repos.into_iter().map(|r| (r.name, mode.clone())).collect();
            input["modes"] = if mode.is_null() {
                json!({})
            } else {
                Value::Object(every(status(c, project, name)?))
            };
            build::merge_build(home, project, name, &input, &by)?;
        }
        "mode" => drop(build::set_build_mode(home, project, name, &c.input["mode"], &by)?),
        "stop" => drop(build::stop_build(home, project, name)?),
        _ => return invalid("unknown action"),
    }
    let view = status(c, project, name)?;
    let repos: Vec<Value> = view
        .repos
        .iter()
        .map(|r| {
            let mut one = json!({ "name": r.name, "path": r.path, "state": r.state });
            if let Some(host) = &r.host {
                one["host"] = json!(host);
            }
            one["confirmed"] = json!(r.confirmed);
            one
        })
        .collect();
    let mut out = shown(c, &the_intent(c)?)?;
    let mut all = json!(view);
    all["repos"] = json!(repos);
    out.insert("construction".into(), all);
    Ok(Value::Object(out))
}

pub(super) const TOOLS: &[Tool] = &[
    tool(
        "next_step",
        "Next step of an intent",
        "What to do now on an intent: the instructions for its current stage, what to read and what to deliver, or that it waits for the user, or that there is nothing to do. Call it first when asked to work on or continue an intent, and again after each delivery. It marks the stage as running. Follow its instructions; when action is ask_the_user or stop, do not go on by yourself.",
        Sets,
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            let step = next::next_step(&c.home, &project, &name, &by(c))?;
            let intent = shown(c, &step.intent)?;
            let mut out: Map<String, Value> = Map::new();
            put(&mut out, json!(step));
            out.insert("intent".into(), Value::Object(intent));
            Ok(Value::Object(out))
        },
    ),
    tool(
        "review_document",
        "Have another agent review a document",
        "Before the user reads the requirements or the Spec that waits for their approval, another agent (the one in Forge's settings, by default the same program in a conversation of its own) checks it against the project and the user's answers. Call it when next_step says so or the user asks; it spends the user's subscription. It takes a minute or two: while state is running, call it again with the same arguments to go on waiting. Then call next_step.",
        Write,
        &[
            INTENT,
            IN,
            need("document", Choice(&["requirements", "spec"]), "Which document"),
        ],
        |c| {
            let (project, name) = at(c)?;
            let found = review_run::review_some(&c.home, &project, &name, kind(c)?, &by(c).via, REVIEW_WAIT)?;
            Ok(review(Some(&found)))
        },
    )
    .long(),
    tool(
        "build_intent",
        "Follow and run the construction of an intent",
        "The construction of an approved work plan and its closing, which Forge runs by itself with agents of its own: never build, review or merge it yourself. action status (the default) says where each work unit and the closing stand, what stopped them and the commits they are at; log gives what happened, line by line (after: the last line you have). Only when the user asks for it in this conversation: start (or go on after a stop; comment: what they say to who builds), approve or changes (their decision on the unit that waits, naming the head they read; changes needs their comment), evaluate (they tried the whole: for each criterion, whether it is right, with their note when it is not, and the head from closing.head), merge (after that, into the main branch: merge_mode local, here, or mr, by a merge request; calling it again merges the open ones), mode (auto: each unit goes in by itself; review: each one waits for them) and stop. It answers at once and goes on by itself, also after this session; call it again to follow. The commands that check the work, a repo on GitHub or GitLab and files already in a folder are only confirmed by the user, in the Forge app or with forge construction start.",
        Write,
        BUILD,
        construction,
    )
    .long(),
    tool(
        "cancel_intent",
        "Cancel an intent",
        "Take an intent out of the active list, only when the user asked for it. It stays readable, its task is not changed, and reopen_intent brings it back to the same stage.",
        Write,
        &[INTENT, IN],
        |c| shown(c, &act::cancel(c)?).map(Value::Object),
    ),
];
