//! What answers when Forge needs an AI, the summaries it writes, and the programs of this machine it can use.

use serde_json::{Value, json};

use super::{
    Action, Context,
    schema::{Field, Kind::*, may, need},
};
use crate::{
    error::Result,
    llm::{agent, api},
    mcp,
    projects::{summary, summary_run},
    system, tools,
};

const PROVIDERS: Field = need(
    "provider",
    Choice(&[
        "agent",
        "local",
        "openai",
        "anthropic",
        "gemini",
        "openrouter",
        "custom",
    ]),
    "What answers",
);
const ADDRESS: Field = may("baseUrl", Text, "The server's address; left out, the provider's own");
const KEY_ENV: Field = may("keyEnv", Text, "The environment variable that has the key");
/// Never kept in a file nor answered.
const KEY: Field = may(
    "apiKey",
    Text,
    "The key, for the system's keychain. In a terminal give it as -, to be read from the input",
);
const LANG: Field = may(
    "lang",
    Choice(&["en", "pt"]),
    "Language of the text; English if left out",
);
const PROJECT: Field = need("project", Scope, "Project id or name");

fn lang(c: &Context) -> &str {
    Some(c.text("lang")).filter(|l| !l.is_empty()).unwrap_or("en")
}
fn save(c: &Context) -> Result<Option<api::LlmConfig>> {
    let config = api::write(&c.home, &c.input, &agent::usable())?;
    summary_run::forget_failures(&c.home);
    Ok(config)
}
fn only(c: &Context) -> Option<Vec<String>> {
    let ids = c.input["agents"].as_array()?;
    Some(ids.iter().filter_map(Value::as_str).map(Into::into).collect())
}

pub const ACTIONS: &[Action] = &[
    Action::work(
        "model.get",
        "The AI model",
        "What Forge asks on this machine when it needs an AI, where its key is (never the key), and what can be chosen",
        &[],
        |c| {
            let config = api::read(&c.home);
            Ok(json!({
                "config": config,
                "key": api::key_source(config.as_ref()),
                "keychain": api::keychain_available(),
                "providers": api::providers(),
                "agents": agent::answering(),
            }))
        },
    )
    .gives("AiModel")
    .by_tool("get_ai_model"),
    Action::write(
        "model.save",
        "Choose the AI model",
        "The user's own agent, with their subscription, or a model by API or on this machine. With an empty address, none",
        &[
            PROVIDERS,
            may("agent", Text, "With provider \"agent\": its id"),
            ADDRESS,
            may("model", Text, "The model's name, when it is not an agent"),
            KEY_ENV,
            KEY,
            may("clearKey", Flag, "Take the key out of the keychain"),
        ],
        |c| {
            let config = save(c)?;
            Ok(json!({ "config": config, "key": api::key_source(config.as_ref()) }))
        },
    )
    .gives("ChosenModel")
    .by_tool("set_ai_model"),
    Action::work(
        "model.list",
        "The models of a server",
        "What a provider or a local server offers",
        &[PROVIDERS, ADDRESS, KEY_ENV, KEY],
        |c| {
            let to = api::connection(&c.input, api::read(&c.home).as_ref())?;
            Ok(json!({ "models": api::list_models(&to, api::LIST_TIMEOUT)? }))
        },
    )
    .gives("{ models: string[] }")
    .no_tool("it takes the user's key; the name of a model is given to set_ai_model"),
    Action::work(
        "model.detect",
        "Find local models",
        "The servers of models running on this machine",
        &[],
        |_| Ok(json!({ "servers": api::detect_local(&api::KNOWN_LOCAL) })),
    )
    .gives("{ servers: { name: string; baseUrl: string; models: string[] }[] }")
    .tool("find_local_models"),
    Action::work(
        "summary.write",
        "Write a project's summary",
        "The chosen AI writes it now, from the project's data: up to a few minutes",
        &[PROJECT, LANG],
        |c| Ok(json!(summary_run::write(&c.home, c.project(), lang(c))?)),
    )
    .gives("Written")
    .by_tool("refresh_project_summary"),
    Action::work(
        "summary.refresh",
        "Write a summary past its validity",
        "Starts only when it is due, and does not wait; how it stands",
        &[PROJECT, LANG],
        |c| Ok(json!(summary_run::refresh(&c.home, c.project(), lang(c))?)),
    )
    .gives("SummaryState")
    .no_tool("it is for whoever looks at a project's page; an agent asks for it with refresh_project_summary")
    .no_command("it is for whoever looks at a project's page; the terminal has summary write"),
    Action::work(
        "program.list",
        "The programs Forge can use",
        "Git, the agents, and the GitHub and GitLab programs: which are here, and where to read how to install the others",
        &[may("again", Flag, "Look for what was installed after Forge started")],
        |c| {
            if c.flag("again") {
                system::look_again();
            }
            Ok(json!(tools::read()))
        },
    )
    .gives("Program[]")
    .by_tool("list_tools_installed"),
    Action::work(
        "agent.list",
        "The agents and Forge",
        "Which agents are on this machine and which have Forge's tools",
        &[],
        |_| Ok(json!(mcp::status())),
    )
    .gives("Registration[]")
    .tool("list_agents"),
    Action::work(
        "agent.register",
        "Give Forge to the agents",
        "Register Forge's tools in the agents of this machine, in place of an older registration",
        &[may("agents", List(&Text), "Their ids; left out, all of them")],
        |c| Ok(json!(mcp::install(only(c).as_deref())?)),
    )
    .gives("Registration[]")
    .no_tool("the user chooses which agents reach Forge, in the app or the terminal"),
    Action::work(
        "agent.unregister",
        "Take Forge out of the agents",
        "Remove Forge's tools from the agents of this machine",
        &[may("agents", List(&Text), "Their ids; left out, all of them")],
        |c| Ok(json!(mcp::uninstall(only(c).as_deref())?)),
    )
    .gives("Registration[]")
    .no_tool("the user chooses which agents reach Forge, in the app or the terminal"),
];

// ---------- the agents' own ----------

pub(super) fn model_of(c: &Context) -> Result<Value> {
    Ok(json!({ "model": api::read(&c.home), "agents": agent::answering() }))
}
pub(super) fn set_model(c: &Context) -> Result<Value> {
    Ok(json!({ "model": save(c)? }))
}
pub(super) fn programs(_: &Context) -> Result<Value> {
    Ok(json!({ "tools": tools::read() }))
}

/// What the agent that writes a summary reads: `{ project, input }`.
pub(super) const SUMMARY_INPUT: &[Field] = &[PROJECT, may("input", Any, "")];
pub(super) fn summary_read(c: &Context, tool: &str) -> Result<Value> {
    let text = summary::read(&c.home, c.project(), tool, &c.input["input"])?;
    Ok(json!(api::cut_result(text)))
}
