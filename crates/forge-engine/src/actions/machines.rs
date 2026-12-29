//! The computers whose Forge can be used from this one. They are defined here as every action, so the three entries have
//! them, but each entry runs them itself (`forge_protocol::machines`): the list is of the computer the user is at, and it
//! has to be there when no engine answers. An engine refuses them.

use super::{
    Action, Context,
    schema::{
        Field,
        Kind::{Flag, List, Text},
        may, need,
    },
};
use crate::error::{Result, invalid};

const MACHINE: Field = need(
    "machine",
    Text,
    "Its name or its id; \"here\" is the computer the user is at",
);
const CHOSEN_BY_THE_USER: &str =
    "which computers Forge may reach is for the user to choose, in the app or with `forge machines`";

fn elsewhere(_: &Context) -> Result<serde_json::Value> {
    invalid("the list of computers is of the one the user is at: this is asked there")
}

pub static ACTIONS: &[Action] = &[
    Action::work(
        "machines.list",
        "The computers of the user",
        "This computer, and the others whose Forge can be used from it",
        &[],
        elsewhere,
    )
    .gives("Machines")
    .tool("list_machines")
    .by_command("forge machines"),
    Action::work(
        "machines.check",
        "Whether the Forge of a computer answers",
        "Connect to the Forge of one of the user's computers; it answers its version, or why it cannot be used",
        &[MACHINE],
        elsewhere,
    )
    .gives("{ version: string; home: string }")
    .tool("check_machine")
    .by_command("forge machines check"),
    Action::work(
        "machines.add",
        "Add a computer",
        "Use the Forge of another computer from this one, over ssh. It has to have Forge, and ssh has to enter with a key",
        &[
            need("target", Text, "How ssh reaches it: user@computer, user@computer:port, or a Host of ~/.ssh/config"),
            may("name", Text, "What to call it here; left out, the computer's address"),
            may("unchecked", Flag, "Keep it even when its Forge does not answer yet"),
            may("via", List(&Text), "Another program in place of ssh, with its arguments, ending in the forge-core of the other side"),
        ],
        elsewhere,
    )
    .gives("RemoteMachine")
    .no_tool(CHOSEN_BY_THE_USER)
    .by_command("forge machines add"),
    Action::work(
        "machines.rename",
        "Change what a computer is called",
        "Only here: nothing changes on that computer",
        &[MACHINE, need("name", Text, "Up to 40 characters")],
        elsewhere,
    )
    .gives("RemoteMachine")
    .no_tool(CHOSEN_BY_THE_USER)
    .by_command("forge machines rename"),
    Action::work(
        "machines.remove",
        "Take a computer out of the list",
        "Its Forge and its data stay there, and what is running goes on",
        &[MACHINE],
        elsewhere,
    )
    .gives("RemoteMachine")
    .no_tool(CHOSEN_BY_THE_USER)
    .by_command("forge machines remove"),
    Action::work(
        "machines.here",
        "Choose Windows or WSL",
        "Where Forge works on this computer with Windows: in Windows itself, or inside a distro of WSL. Each has data of its own, and nothing moves from one to the other",
        &[may("wsl", Text, "The distro's name; left out, Windows")],
        elsewhere,
    )
    .gives("Machines")
    .no_tool(CHOSEN_BY_THE_USER)
    .by_command("forge machines here"),
];
