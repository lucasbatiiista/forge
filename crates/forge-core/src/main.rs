//! `forge-core`: the engine as a program. `serve` runs in the background, one per home; whichever entry needs it first
//! starts it, and it leaves when nobody uses it and nothing runs. `mcp` is an entry: the one of the agents.

mod go_on;
mod mcp;
mod relay;
mod serve;
mod setup;

use std::{path::PathBuf, process::ExitCode};

use forge_protocol::{client, home};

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
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let done = match args[..] {
        ["serve", "--home", folder] => {
            let folder = PathBuf::from(folder);
            home::check(&folder).and_then(|()| serve::run(folder))
        }
        #[cfg(windows)]
        ["serve", "--home", folder, "--log"] => {
            let folder = PathBuf::from(folder);
            home::check(&folder)
                .and_then(|()| forge_protocol::place::log_here(&folder).map_err(|e| e.to_string()))
                .and_then(|()| serve::run(folder))
        }
        ["relay"] => relay::run(),
        ["leave"] => leave(),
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
