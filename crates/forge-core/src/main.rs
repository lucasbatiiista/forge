//! `forge-core`: the engine as a program. `serve` runs in the background, one per home; whichever entry needs it first
//! starts it, and it leaves when nobody uses it and nothing runs. `mcp` is an entry: the one of the agents.

mod go_on;
mod mcp;
mod relay;
mod serve;
mod setup;

use std::{path::PathBuf, process::ExitCode};

use forge_protocol::{client, home};

/// An entry that was open since before the data was moved may still ask for the old folder: an engine there would begin
/// an empty Forge.
fn is_left_behind(folder: &std::path::Path) -> Result<(), String> {
    let own = std::env::var_os("FORGE_HOME").is_some_and(|h| !h.is_empty());
    let now = home::chosen()?;
    if own || home::same(&now, folder) || !home::same(&home::default_home(), folder) {
        return Ok(());
    }
    Err(format!("the data was moved to {}: open this again", now.display()))
}

/// Ends the engine of the home, unless it is working: who changes the programs asks this.
fn leave() -> Result<(), String> {
    let home = home::home()?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    match runtime.block_on(client::leave(&home)) {
        true => Ok(()),
        false => Err("it is in the middle of something: try again when that ends".into()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut args: Vec<&str> = args.iter().map(String::as_str).collect();
    // a development build of another system says it: here it opens the data of Forge Dev too
    if let Some(at) = args.iter().position(|a| *a == "--dev") {
        args.remove(at);
        if let Err(why) = home::use_development() {
            eprintln!("forge-core: {why}");
            return ExitCode::FAILURE;
        }
    }
    let done = match args[..] {
        ["serve", "--home", folder] => {
            let folder = PathBuf::from(folder);
            home::check(&folder)
                .and_then(|()| is_left_behind(&folder))
                .and_then(|()| serve::run(folder))
        }
        #[cfg(windows)]
        ["serve", "--home", folder, "--log"] => {
            let folder = PathBuf::from(folder);
            home::check(&folder)
                .and_then(|()| is_left_behind(&folder))
                .and_then(|()| forge_protocol::place::log_here(&folder).map_err(|e| e.to_string()))
                .and_then(|()| serve::run(folder))
        }
        ["relay", ref rest @ ..] => relay::run(rest),
        ["hold"] => relay::hold(),
        ["leave"] => leave(),
        ["update"] => forge_engine::update::apply(|v| println!("{v}"))
            .map(drop)
            .map_err(|e| e.message),
        ["setup", ref rest @ ..] => setup::run(rest),
        ["continue", ref rest @ ..] => go_on::run(rest),
        ["mcp", ref rest @ ..] => mcp::run(rest),
        ["--version" | "-v"] => {
            println!("{}", forge_protocol::VERSION);
            Ok(())
        }
        _ => Err("the engine of Forge: it starts by itself with the app, the forge command or an agent".into()),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("forge-core: {why}");
            ExitCode::FAILURE
        }
    }
}
