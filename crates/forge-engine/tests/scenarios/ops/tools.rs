use std::path::Path;

use forge_engine::{
    actions::{self, Context, Link, tools},
    error::Result,
    maker, system,
};
use serde_json::Value;

/// `tool`: one of the agents' tools, by its name; `tool.schema`: what the agent reads of it; `action`: any action.
pub fn run(home: &Path, op: &str, a: &Value) -> Option<Result<Value>> {
    let name = a[0].as_str().unwrap_or_default();
    let call = |id: String| {
        let context = Context {
            home: home.into(),
            input: a[1].clone(),
            cwd: None,
            env: system::env(),
            agent: maker::agent_now(),
            entry: String::new(),
            link: Link::none(),
        };
        actions::call(&id, context)
    };
    match op {
        "tool" => Some(call(format!("tool:{name}"))),
        "action" => Some(call(name.into())),
        "tool.schema" => Some(Ok(tools::every()
            .into_iter()
            .find(|t| t["name"] == name)
            .unwrap_or_default())),
        _ => None,
    }
}
