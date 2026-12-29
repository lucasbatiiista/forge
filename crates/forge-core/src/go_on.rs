//! `forge-core continue <intent>`: the agent on an intent, in this terminal. The engine says what to run and keeps that the
//! intent is with it; this program only gives it the terminal, which the engine does not have.

use forge_engine::flow::agents::AgentRun;
use forge_protocol::{client::Client, home, keeper::shell_environment, machines};
use serde_json::{Value, json};

const USAGE: &str = "usage: forge continue <intent> [--project <p>] [--agent <a>]
The agent opens in the project's folder; without --agent, the one of the intent, or the last used in the project.";

/// What the user's shell sets here, for a program started from the other side: the PATH of the agents, first of all.
pub fn take_shell_environment() -> Result<(), String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    for (name, value) in runtime.block_on(shell_environment()).unwrap_or_default() {
        // SAFETY: this program has one thread
        unsafe { std::env::set_var(name, value) };
    }
    Ok(())
}

pub fn run(args: &[&str]) -> Result<(), String> {
    // Forge is in WSL, with the agent and the project's folder: all of this happens there
    let line: Vec<String> = ["continue"].iter().chain(args).map(|a| (*a).to_string()).collect();
    if let Some(command) = machines::taken_to_wsl(&line).map_err(|e| e.message)? {
        let status = std::process::Command::new(&command[0]).args(&command[1..]).status();
        std::process::exit(status.map_err(|e| e.to_string())?.code().unwrap_or(1));
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let mut input = json!({});
    let mut args = args.iter();
    while let Some(&arg) = args.next() {
        let name = match arg {
            "--help" | "-h" => {
                println!("{USAGE}");
                return Ok(());
            }
            "--afar" => {
                take_shell_environment()?;
                continue;
            }
            "--cwd" => {
                std::env::set_current_dir(args.next().ok_or(USAGE)?).map_err(|e| e.to_string())?;
                continue;
            }
            "--project" | "--agent" => &arg[2..],
            a if a.starts_with('-') || !input["intent"].is_null() => return Err(USAGE.into()),
            a => {
                input["intent"] = json!(a);
                continue;
            }
        };
        input[name] = json!(args.next().ok_or(USAGE)?);
    }
    if input["intent"].is_null() {
        return Err(USAGE.into());
    }
    let home = home::home()?;
    let said: Value = runtime.block_on(async {
        let engine = Client::connect(&home, "terminal").await.map_err(|e| e.message)?;
        engine.call("intent.run", input).await.map_err(|e| e.message)
    })?;
    drop(runtime);
    let run: AgentRun = serde_json::from_value(said).map_err(|e| e.to_string())?;
    std::process::exit(run.here().map_err(|e| e.message)?)
}
