//! One JSON answer from whatever the user chose in the settings: an API, a local server or their own agent. What Forge asks
//! an AI goes through here, so that a new use works with every choice.

use std::path::Path;

use super::{
    agent::{self, Server},
    api::{self, Answered, LlmConfig, MAX_CALLS, TIMEOUT, Tool, parse_object},
};
use crate::{error::Result, mcp};

pub fn model_name(config: &LlmConfig) -> String {
    match config {
        LlmConfig::Agent(id) => mcp::find(id).map_or(id.as_str(), |a| a.name).into(),
        LlmConfig::Api(c) => c.model.clone(),
    }
}

/// `server`: the arguments of `forge-core mcp` that offer the same tools to an agent.
pub fn json(
    home: &Path,
    config: &LlmConfig,
    system: &str,
    user: &str,
    tools: &[Tool],
    server: &[&str],
) -> Result<Answered> {
    match config {
        LlmConfig::Api(c) => api::ask(
            c,
            &api::Ask {
                system,
                user,
                tools,
                max_calls: MAX_CALLS,
                timeout: TIMEOUT,
            },
        ),
        LlmConfig::Agent(id) => {
            let server = Server {
                args: server.iter().map(|s| s.to_string()).collect(),
                tools: tools.iter().map(|t| t.name.into()).collect(),
            };
            let ask = agent::Ask {
                system,
                user,
                server,
                timeout: TIMEOUT,
            };
            let answered = agent::answer(home, id, ask, None)?;
            Ok(Answered {
                out: parse_object(&answered.text)?,
                used: answered.used,
            })
        }
    }
}
