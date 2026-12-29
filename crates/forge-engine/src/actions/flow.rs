//! Who works on an intent: the conversation with an agent inside the app, its own terminal, the review by another one, the
//! construction and the closing. The agents are the engine's: they go on when whoever started them leaves.

use std::{sync::mpsc, time::Duration};

use serde_json::{Value, json};

use super::{
    Action, Context,
    intents::{DOCUMENT, IN, INTENT, REPOS_ASKED, at, by, kind, the_intent},
    schema::{Field, Kind::*, may, need},
    writing,
};
use crate::{
    error::Result,
    flow::{
        agents, build, delete, intents, live, next,
        plan::read_repos,
        terminal,
        types::{IntentView, TerminalEvent},
        units,
    },
    projects::files,
};

const AGENT: Field = need(
    "agent",
    Text,
    "Which agent, by its id: claude-code, codex, antigravity…",
);
const TERMINAL: Field = need("terminal", Text, "The terminal's own id, from terminal.open");
pub(super) const MODES: &[&str] = &["auto", "review"];
pub(super) const CRITERIA: &[Field] = &[
    need("id", Text, "C1, C2…"),
    need("ok", Flag, "It is right"),
    may("note", Text, "What is wrong, in the user's words"),
];

const TALKS: &str = "it is the user's conversation with an agent inside Forge; another agent does not take part in it";
const IN_A_TERMINAL: &str = "the user is in a terminal already: forge continue opens the agent there";
const NEVER_A_SHELL: &str = "it is the terminal of the agent the user opened in the app; no agent types in it";
const SHOWS: &str = "forge, the terminal's own screen, shows it as it happens; a command answers once";

/// Runs what the user did, then lets the agent inside the app go on by itself. What an agent records for them is part of
/// its own work, which it goes on with.
pub(super) fn and_go_on(c: &Context, act: fn(&Context) -> Result<IntentView>) -> Result<Value> {
    if c.agent.is_some() {
        return act(c).map(|i| json!(i));
    }
    let (project, name) = at(c)?;
    live::and_go_on(&c.home, &project, &name, || act(c)).map(|i| json!(i))
}

/// Also stops who was working on it.
pub(super) fn cancel(c: &Context) -> Result<IntentView> {
    let (project, name) = at(c)?;
    let i = intents::cancel_intent(&c.home, &project, &name, &by(c))?;
    live::stop_live(&c.home, &i.project, &i.name)?;
    build::stop_build(&c.home, &i.project, &i.name)?;
    terminal::end_terminal_of(&c.home, &i.project, &i.name);
    Ok(i)
}

/// What comes from another thread, told until nobody wants to know. `tell` says whether there is more.
fn relay<T>(c: &Context, from: &mpsc::Receiver<T>, mut tell: impl FnMut(T) -> bool) {
    while !c.link.is_canceled() {
        match from.recv_timeout(Duration::from_millis(250)) {
            Ok(x) => {
                if !tell(x) {
                    return;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
}

fn watch_conversation(c: &Context) -> Result<Value> {
    let (project, name) = at(c)?;
    let (to, from) = mpsc::channel();
    let _watching = live::watch(&c.home, &project, &name, move |e| drop(to.send(e)))?;
    relay(c, &from, |e| {
        c.link.event(json!(e));
        true
    });
    Ok(Value::Null)
}

fn watch_terminal(c: &Context) -> Result<Value> {
    let (to, from) = mpsc::channel();
    let _watching = terminal::watch(&c.home, &c.input["terminal"], move |e| drop(to.send(e)))?;
    relay(c, &from, |e| {
        match e {
            TerminalEvent::All { data, first } => {
                c.link
                    .event(json!({ "type": "all", "first": first, "size": data.len() }));
                if !data.is_empty() {
                    c.link.bytes(data);
                }
            }
            TerminalEvent::Data { data } => c.link.bytes(data),
            TerminalEvent::End { code, stopped } => {
                c.link.event(json!({ "type": "end", "code": code, "stopped": stopped }));
                return false;
            }
            TerminalEvent::Taken => {
                c.link.event(json!({ "type": "taken" }));
                return false;
            }
        }
        true
    });
    Ok(Value::Null)
}

/// How the construction would be with these repos; nothing is made.
fn look(c: &Context) -> Result<Value> {
    let i = the_intent(c)?;
    let given = build::chosen(&c.home, &i, read_repos(&c.input["repos"], &by(c))?)?;
    Ok(json!(build::build_view(&c.home, &i.project, &i.name, Some(&given))?))
}

pub const ACTIONS: &[Action] = &[
    Action::write(
        "intent.next",
        "The next step",
        "What to do now on an intent: the instructions of its stage, what to read and what to deliver. It marks the stage as running",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(next::next_step(&c.home, &project, &name, &by(c))?))
        },
    )
    .gives("NextStep")
    .no_app("the app starts the agent, which asks for it")
    .by_tool("next_step"),
    Action::write(
        "intent.cancel",
        "Cancel an intent",
        "Out of the active list, and who was working on it stops; it stays readable and can be reopened",
        &[INTENT, IN],
        |c| cancel(c).map(|i| json!(i)),
    )
    .gives("IntentView")
    .by_tool("cancel_intent"),
    Action::delete(
        "intent.delete",
        "Delete an intent",
        "Only a canceled or a done one, with the canceled ones that came from it. It goes to the trash, and restore_intent brings it back. Only when the user asked for it",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            let gone = delete::delete_intent(&c.home, &project, &name)?;
            for r in &gone.refs {
                build::close_build(&c.home, &project, r)?;
            }
            Ok(json!(gone))
        },
    )
    .gives("{ trash: string; refs: string[] }")
    .tool("delete_intent"),
    Action::work(
        "intent.open",
        "Open the agent in a window",
        "A terminal of the system with the agent on the intent; the answer has the command, for when it does not open",
        &[INTENT, IN, AGENT],
        |c| {
            let (project, name) = at(c)?;
            let opening = {
                let _turn = writing();
                agents::prepare_open(&c.home, &project, &name, &c.input["agent"])?
            };
            Ok(json!(opening.open()?)) // the window takes a moment, and nobody waits for it
        },
    )
    .gives("Opened")
    .no_tool("opening a window is the user's act")
    .no_command(IN_A_TERMINAL),
    Action::write(
        "intent.run",
        "Run the agent in a terminal",
        "What to run to have the agent on the intent in the terminal one is in, which it takes over",
        &[
            INTENT,
            IN,
            Field {
                required: false,
                ..AGENT
            },
        ],
        |c| {
            let project = c.input["project"].as_str();
            let (home, intent) = (&c.home, c.text("intent"));
            Ok(json!(agents::agent_run(home, project, intent, &c.input["agent"])?))
        },
    )
    .gives("null")
    .no_app("the app has the agent in its page, or opens it with intent.open")
    .no_tool("the terminal belongs to the user, who opens the agent in it")
    .by_command("continue"),
    Action::read(
        "agent.choices",
        "Agents to work with",
        "Those Forge knows, whether each is installed and has Forge's tools, and the last one used in the project",
        &[super::intents::OWN],
        |c| {
            let last = agents::last_agent(&c.home, c.project());
            Ok(json!({ "agents": agents::known_agents(), "last": last }))
        },
    )
    .gives("AgentChoices")
    .no_tool("the user chooses who works with them; list_agents says which are installed"),
    // ---------- the conversation inside the app ----------
    Action::read(
        "conversation.get",
        "The conversation's state",
        "Who works on the intent inside Forge, and what it is doing",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(live::live_view(&c.home, &project, &name)?))
        },
    )
    .gives("LiveView")
    .no_tool(TALKS),
    Action::work(
        "conversation.watch",
        "Follow the conversation",
        "Everything said so far, then each change",
        &[INTENT, IN],
        watch_conversation,
    )
    .gives("null")
    .no_tool(TALKS)
    .no_command(SHOWS),
    Action::write(
        "conversation.write",
        "Start the agent, or write to it",
        "It starts, goes on, or gets the message when its step ends",
        &[
            INTENT,
            IN,
            Field {
                required: false,
                ..AGENT
            },
            may("message", Text, "What the user says to it"),
            may("force", Flag, "Even with a terminal already on the intent"),
        ],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(live::start_live(&c.home, &project, &name, &c.input)?))
        },
    )
    .gives("LiveView")
    .no_tool(TALKS),
    Action::work(
        "conversation.stop",
        "Stop the agent",
        "It ends what it is doing and stops; what was recorded stays",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(live::stop_live(&c.home, &project, &name)?))
        },
    )
    .gives("LiveView")
    .no_tool(TALKS),
    Action::write(
        "conversation.choose",
        "Change the agent",
        "The next one goes on from what is recorded, and gets this conversation",
        &[INTENT, IN, AGENT],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(live::choose_for(&c.home, &project, &name, &c.input["agent"])?))
        },
    )
    .gives("LiveView")
    .no_tool(TALKS),
    Action::write(
        "review.run",
        "Have another agent review",
        "Another agent reads the document that waits for the user, against the project and their answers",
        &[INTENT, IN, DOCUMENT],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(live::start_review(&c.home, &project, &name, &json!(kind(c)?))?))
        },
    )
    .gives("LiveView")
    .by_tool("review_document"),
    // ---------- its own terminal, inside the app ----------
    Action::write(
        "terminal.open",
        "Open the agent's terminal",
        "The agent's own program on the intent, inside the app; or the one already open",
        &[INTENT, IN, AGENT, may("cols", Whole, ""), may("rows", Whole, "")],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!({ "id": terminal::start_terminal(&c.home, &project, &name, &c.input)? }))
        },
    )
    .gives("{ id: string }")
    .no_tool(NEVER_A_SHELL)
    .no_command(IN_A_TERMINAL),
    Action::work(
        "terminal.watch",
        "Follow the terminal",
        "What it wrote so far, then each piece, as bytes",
        &[TERMINAL],
        watch_terminal,
    )
    .gives("null")
    .no_tool(NEVER_A_SHELL)
    .no_command(IN_A_TERMINAL),
    Action::work(
        "terminal.type",
        "Type in the terminal",
        "What the user typed",
        &[TERMINAL, need("data", Text, "")],
        |c| terminal::write(&c.home, &c.input["terminal"], &c.input["data"]).map(|()| Value::Null),
    )
    .gives("null")
    .no_tool(NEVER_A_SHELL)
    .no_command(IN_A_TERMINAL),
    Action::work(
        "terminal.size",
        "Size the terminal",
        "How many columns and rows it shows",
        &[TERMINAL, need("cols", Whole, ""), need("rows", Whole, "")],
        |c| terminal::resize(&c.home, &c.input["terminal"], &c.input["cols"], &c.input["rows"]).map(|_| Value::Null),
    )
    .gives("null")
    .no_tool(NEVER_A_SHELL)
    .no_command(IN_A_TERMINAL),
    Action::work(
        "terminal.stop",
        "End the terminal",
        "The agent in it ends too",
        &[TERMINAL],
        |c| terminal::stop(&c.home, &c.input["terminal"]).map(|()| Value::Null),
    )
    .gives("null")
    .no_tool(NEVER_A_SHELL)
    .no_command(IN_A_TERMINAL),
    // ---------- the construction and the closing ----------
    Action::work(
        "construction.get",
        "The construction",
        "Where each work unit and the closing stand, who is at work and what stopped them",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::build_view(&c.home, &project, &name, None)?))
        },
    )
    .gives("BuildView")
    .by_tool("build_intent"),
    Action::work(
        "construction.look",
        "Try other repos",
        "How the construction would be with these repos to create; nothing is made",
        &[INTENT, IN, REPOS_ASKED],
        look,
    )
    .gives("BuildView")
    .no_tool("where a repo goes is the user's choice, never an agent's"),
    Action::work(
        "construction.start",
        "Start the construction",
        "Or go on after a stop. It answers at once, and Forge goes on by itself",
        &[
            INTENT,
            IN,
            may("mode", Choice(MODES), "auto: each unit goes in by itself; review: each one waits for the user"),
            may("commands", Any, "What prepares and checks the work, { prepare, test, checks }: of the only repo, or of each by its name"),
            may("text", Text, "What the user says to who builds"),
            REPOS_ASKED,
            may("files", Flag, "The user saw what goes in the first commit of a folder that has files"),
            may("accept", Flag, "The closing goes on with what was found"),
        ],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::start_build(&c.home, &project, &name, &c.input, &by(c))?.intent))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.decide",
        "Decide on a work unit",
        "The change that was read goes in, or back to who builds with what to change",
        &[
            INTENT,
            IN,
            need("unit", Text, "The key of the work unit"),
            may("verdict", Choice(&["approved", "changes"]), "approved is the default"),
            may("head", Text, "The commits that were read: refused when they are others by now").or_null(),
            may("comment", Text, "For changes: what to change"),
        ],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::decide_unit(&c.home, &project, &name, &c.input, &by(c))?.intent))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.evaluate",
        "Say how the whole is",
        "The user tried it, criterion by criterion; what is wrong is corrected",
        &[
            INTENT,
            IN,
            need("criteria", List(&Object(CRITERIA)), "Every criterion"),
            may("head", Text, "The commits that were tried").or_null(),
        ],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::evaluate_build(&c.home, &project, &name, &c.input, &by(c))?.intent))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.merge",
        "Merge into the main branch",
        "Each repo here or by a merge request; doing it again merges the open ones",
        &[
            INTENT,
            IN,
            may("modes", Any, "By repo: local or mr; left out, the way Forge suggests"),
            may("push", Flag, "After a merge here, also push the main branch"),
            may("confirm", Any, "What the user confirmed to go on"),
        ],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::merge_build(&c.home, &project, &name, &c.input, &by(c))?))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.refresh",
        "Look at the merge requests again",
        "Whether someone merged them there",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::refresh_build(&c.home, &project, &name, &by(c))?))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.mode",
        "Change how it goes on",
        "auto: each unit goes in by itself; review: each one waits for the user",
        &[INTENT, IN, need("mode", Choice(MODES), "")],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::set_build_mode(&c.home, &project, &name, &c.input["mode"], &by(c))?))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.stop",
        "Stop the construction",
        "What was done stays, and it goes on from there",
        &[INTENT, IN],
        |c| {
            let (project, name) = at(c)?;
            Ok(json!(build::stop_build(&c.home, &project, &name)?))
        },
    )
    .gives("IntentView")
    .by_tool("build_intent"),
    Action::work(
        "construction.diff",
        "What was built",
        "The change of a work unit, or of everything so far",
        &[INTENT, IN, may("unit", Text, "The key of a work unit")],
        |c| {
            let (project, name) = at(c)?;
            let unit = c.input["unit"].as_str().filter(|u| !u.is_empty());
            Ok(json!(build::build_diff(&c.home, &project, &name, unit)?))
        },
    )
    .gives("{ head: string; text: string; cut: boolean }")
    .no_tool("the change is in the branch build_intent names, and the agent reads it with git"),
    Action::read(
        "construction.log",
        "What happened",
        "The log of the construction, line by line",
        &[
            INTENT,
            IN,
            may("after", Whole, "From this line on"),
            may("unit", Text, "Only of one work unit"),
        ],
        |c| {
            let i = the_intent(c)?;
            let unit = c.input["unit"].as_str().filter(|u| !u.is_empty());
            let after = c.input["after"].as_u64().map_or(0, |n| usize::try_from(n).unwrap_or(0));
            Ok(json!(units::flow_events(&c.home, &i.project, &i.name, after, unit)))
        },
    )
    .gives("FlowEvent[]")
    .by_tool("build_intent"),
    Action::read(
        "construction.record",
        "The log as a file",
        "Everything that happened, to keep or to study",
        &[INTENT, IN],
        |c| {
            let i = the_intent(c)?;
            let all = json!(units::flow_events(&c.home, &i.project, &i.name, 0, None));
            let text = format!("{all:#}\n").into_bytes();
            c.link.event(json!(files::Served {
                status: 200,
                headers: vec![("Content-Type", "application/json".into())],
                from: 0,
                size: text.len() as u64,
            }));
            c.link.bytes(text);
            Ok(Value::Null)
        },
    )
    .gives("Served")
    .no_tool("build_intent gives the log"),
];
