//! Which computer the rest of a conversation is about. `forge-core mcp` keeps the choice and answers it by itself.

use super::{Does::Sets, Tool, tool};
use crate::{
    actions::schema::{Kind::Text, need},
    error::invalid,
};

pub static TOOLS: &[Tool] = &[tool(
    "use_machine",
    "Use the Forge of another computer",
    "From here on, in this conversation only, every Forge tool works on the Forge of that computer: its projects, tasks and notes, and its paths. Only when the user asks for it; \"here\" comes back to this one. The folders and files it names are of that computer, where your own tools do not reach.",
    Sets,
    &[need("machine", Text, "Its name from list_machines, or \"here\"")],
    |_| invalid("the computer is chosen in the conversation"),
)];
