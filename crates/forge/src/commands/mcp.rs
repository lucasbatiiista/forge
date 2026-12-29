//! `forge mcp`: the agents that have Forge. With one of the words below it changes or shows them; without any, it is the
//! server itself, which an agent starts.

use serde_json::{Value, json};

use super::programs::passed_on;
use crate::{
    engine,
    failure::{Exit, Fail, Result},
    lang::{t, tv},
    out::{self, Look},
    text::{clean, pad, width},
};

pub async fn run(args: Vec<String>) -> Result<()> {
    let action = match args.first().map(String::as_str) {
        Some("install") => "agent.register",
        Some("uninstall") => "agent.unregister",
        Some("status") => "agent.list",
        Some(word) if !word.starts_with('-') => {
            let message = tv("err.no-command", &[("name", &format!("forge mcp {word}"))]);
            return Err(Fail::usage(
                message,
                Some("forge mcp install | uninstall | status".into()),
            ));
        }
        _ => return passed_on("mcp", args).await,
    };
    let (flags, ids): (Vec<String>, Vec<String>) = args[1..].iter().cloned().partition(|a| a.starts_with('-'));
    let as_json = super::flags(&flags, &["--json"])?[0];
    let only_some = !ids.is_empty();
    let input = if only_some && action != "agent.list" {
        json!({ "agents": ids })
    } else {
        json!({})
    };
    let client = engine::connect().await?;
    let mut answer = client.call(action, input).await?;
    if only_some && let Some(all) = answer.as_array_mut() {
        all.retain(|a| ids.iter().any(|id| a["agent"] == **id));
    }
    let agents = answer.as_array().map(Vec::as_slice).unwrap_or_default();
    // one that is not here has nothing to change: that is no failure
    let failed = agents.iter().any(|a| a["found"] == true && a["ok"] == false);
    if as_json {
        out::line(&out::envelope(&answer));
    } else {
        out::line(&render(agents, Look::of_output()));
    }
    if failed && !as_json {
        let fail = Fail::environment("agents", t("mcp.failed"));
        return Err(Fail {
            exit: Exit::Refused,
            ..fail
        });
    }
    Ok(())
}

fn render(agents: &[Value], look: Look) -> String {
    let text = |a: &Value, key: &str| clean(a[key].as_str().unwrap_or_default());
    let size = agents.iter().map(|a| width(&text(a, "name"))).max().unwrap_or(0);
    let mut out = Vec::new();
    for a in agents {
        let state = match (&a["found"], &a["registered"]) {
            (Value::Bool(false), _) => look.dim(t("mcp.not-found")),
            (_, Value::Bool(true)) => {
                let all = a["servers"].as_array().map(Vec::as_slice).unwrap_or_default();
                let names: Vec<String> = all.iter().filter_map(Value::as_str).map(clean).collect();
                match names.len() {
                    0 | 1 => t("mcp.on").into(),
                    _ => format!("{} ({})", t("mcp.on"), names.join(", ")),
                }
            }
            (_, Value::Bool(false)) => t("mcp.off").into(),
            _ => t("mcp.unknown").into(),
        };
        out.push(format!("{}  {state}", pad(&text(a, "name"), size)));
        for key in ["message", "manual"] {
            let said = text(a, key);
            out.extend(said.lines().map(|l| format!("{}  {l}", " ".repeat(size))));
        }
    }
    if out.is_empty() {
        t("empty").into()
    } else {
        out.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_agent_says_how_it_stands() {
        let agents = json!([
            { "agent": "claude", "name": "Claude Code", "found": true, "registered": true, "servers": ["forge", "forge-wsl"], "ok": true },
            { "agent": "codex", "name": "Codex", "found": true, "registered": null, "ok": false, "message": "it did not answer", "manual": "codex mcp add forge" },
            { "agent": "agy", "name": "Agy", "found": false, "registered": false, "ok": true },
        ]);
        let text = render(
            agents.as_array().unwrap(),
            Look {
                color: false,
                width: None,
            },
        );
        let want = "Claude Code  has Forge (forge, forge-wsl)\nCodex        not known\n             it did not answer\n             codex mcp add forge\nAgy          not on this machine";
        assert_eq!(text, want);
    }
}
