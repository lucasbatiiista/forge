//! What an agent can call. Most tools come straight from an action; the ones here are written for a conversation: they
//! answer several questions at once, take a status or a project by its name, and see every area, never only the one the
//! app shows. Each says which actions it does.

mod code;
mod flow;
mod intents;
mod machines;
mod projects;
pub(super) mod views;

use serde_json::{Value, json};

use super::{
    Action, Context, Effect, Reach, Run, all as actions, in_turn,
    schema::{self, Field, named},
};
use crate::{
    error::{Result, invalid, not_found},
    projects::summary,
};

/// What a tool does to the user's data, for the program that asks them before.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Does {
    Read,
    /// Reads something outside this machine.
    Asks,
    Write,
    /// Calling it twice is the same as once.
    Sets,
    /// Creates, and reads something outside this machine.
    Starts,
    /// Replaces something whole, or takes it away.
    Replaces,
}

pub(super) struct Tool {
    name: &'static str,
    title: &'static str,
    about: &'static str,
    input: &'static [Field],
    does: Does,
    effect: Effect,
    run: Run,
    /// Goes beyond this machine.
    outside: bool,
}

const fn tool(
    name: &'static str,
    title: &'static str,
    about: &'static str,
    does: Does,
    input: &'static [Field],
    run: Run,
) -> Tool {
    let effect = match does {
        Does::Read => Effect::Read,
        Does::Asks | Does::Starts => Effect::Work,
        Does::Write | Does::Sets | Does::Replaces => Effect::Write,
    };
    Tool {
        name,
        title,
        about,
        input,
        does,
        effect,
        run,
        outside: matches!(does, Does::Asks | Does::Starts),
    }
}

impl Tool {
    /// Takes long, so it waits for its turn only around each change it makes.
    const fn long(mut self) -> Self {
        self.effect = Effect::Work;
        self
    }
    const fn outside(mut self) -> Self {
        self.outside = true;
        self.effect = Effect::Work;
        self
    }
}

fn written() -> impl Iterator<Item = &'static Tool> {
    projects::TOOLS
        .iter()
        .chain(intents::TOOLS)
        .chain(flow::TOOLS)
        .chain(machines::TOOLS)
}

/// The actions an agent calls as they are.
fn made() -> impl Iterator<Item = (&'static str, &'static Action)> {
    actions().filter_map(|a| match a.tool {
        Reach::As(name) => Some((name, a)),
        _ => None,
    })
}

fn shown(name: &str, title: &str, about: &str, input: &[Field], does: Does, outside: bool) -> Value {
    let read = matches!(does, Does::Read | Does::Asks);
    json!({
        "name": name,
        "title": title,
        "description": about,
        "inputSchema": schema::object(input),
        "annotations": {
            "readOnlyHint": read,
            "destructiveHint": does == Does::Replaces,
            "idempotentHint": matches!(does, Does::Read | Does::Asks | Does::Sets | Does::Replaces),
            "openWorldHint": outside,
        },
    })
}

/// Every tool, as the protocol of the agents lists it.
pub fn list() -> Vec<Value> {
    let made = made().map(|(name, a)| {
        let does = match a.effect {
            Effect::Read => Does::Read,
            Effect::Delete => Does::Replaces,
            Effect::Work if a.id == "data.clear" => Does::Replaces,
            Effect::Write | Effect::Work => Does::Write,
        };
        shown(name, a.title, a.about, a.input, does, a.id.starts_with("sync."))
    });
    written()
        .map(|t| shown(t.name, t.title, t.about, t.input, t.does, t.outside))
        .chain(made)
        .collect()
}

/// With those only the conversations inside the app have.
pub fn every() -> Vec<Value> {
    let own = code::TOOLS
        .iter()
        .map(|t| shown(t.name, t.title, t.about, t.input, t.does, t.outside));
    list().into_iter().chain(own).collect()
}

/// What the agent that writes a project's summary reads.
pub fn for_summary() -> Vec<Value> {
    let one = |(name, about, input): (&str, &str, Value)| {
        json!({
            "name": name,
            "title": name.replace('_', " "),
            "description": about,
            "inputSchema": input,
            "annotations": {
                "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false
            },
        })
    };
    summary::definitions().into_iter().map(one).collect()
}

pub fn call(name: &str, mut context: Context) -> Result<Value> {
    let (effect, input, run) = match (
        written().chain(code::TOOLS).find(|t| t.name == name),
        made().find(|(n, _)| *n == name),
    ) {
        (Some(t), _) => (t.effect, t.input, t.run),
        (None, Some((_, a))) => (a.effect, a.input, a.run),
        _ => return not_found(format!("unknown tool: {name}")),
    };
    context.input = named(input, &context.input);
    // left out in silence, what it says would be lost
    if let Some((field, there)) = schema::unknown(input, &context.input) {
        let there = if there.is_empty() {
            "none".into()
        } else {
            there.join(", ")
        };
        return invalid(format!("{name} has no field \"{field}\"; it takes: {there}"));
    }
    in_turn(effect, false, context, input, run)
}

/// The names of all of them, for the test of what each entry reaches.
pub fn names() -> Vec<&'static str> {
    written().map(|t| t.name).chain(made().map(|(name, _)| name)).collect()
}
