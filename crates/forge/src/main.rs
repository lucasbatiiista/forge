//! `forge`: Forge in the terminal. Its own screen, and every action of the engine as a command. The rules are all in the
//! engine; here is only how things are asked and shown.

mod catalogue;
mod commands;
mod engine;
mod failure;
mod help;
mod input;
mod lang;
mod out;
mod show;
mod text;
mod tui;

use std::{
    io::{self, IsTerminal},
    process::ExitCode,
};

use failure::{Fail, Result};
use forge_protocol::machines;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    lang::choose(lang::of_system());
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let as_json = args.iter().take_while(|a| *a != "--").any(|a| a == "--json");
    let done = match on_machine(&args) {
        Ok(rest) => run(rest).await,
        Err(fail) => Err(fail),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(fail) => {
            out::failed(&fail, as_json);
            ExitCode::from(fail.exit as u8)
        }
    }
}

/// `--machine <name>` comes before the command: what follows happens on that computer.
fn on_machine(args: &[String]) -> Result<&[String]> {
    let (name, rest) = match args {
        [flag, name, rest @ ..] if flag == "--machine" => (name.as_str(), rest),
        [first, rest @ ..] if first.starts_with("--machine=") => (&first["--machine=".len()..], rest),
        [flag] if flag == "--machine" => {
            return Err(Fail::usage(lang::tv("err.no-value", &[("name", &"machine")]), None));
        }
        _ => return Ok(args),
    };
    engine::use_machine(&machines::find(name)?);
    // what is about the programs of this computer, or opens a window on its screen
    let of_here = ["app", "setup", "mcp", "machines", "completions"];
    if let Some(command) = rest
        .first()
        .filter(|c| engine::is_away() && of_here.contains(&c.as_str()))
    {
        return Err(Fail::usage(lang::tv("err.of-here", &[("name", command)]), None));
    }
    Ok(rest)
}

async fn run(args: &[String]) -> Result<()> {
    match args.first().map(String::as_str) {
        None if io::stdin().is_terminal() && io::stdout().is_terminal() => tui::run().await,
        None => show_overview(args).await,
        Some("--json") => show_overview(args).await,
        Some("help") if args.len() > 1 => {
            // `forge help task create` is `forge task create --help`
            let mut asked = args[1..].to_vec();
            asked.truncate(2);
            asked.push("--help".into());
            one(&asked).await
        }
        Some("help" | "--help" | "-h") => {
            let all = match engine::connect().await {
                Ok(client) => engine::catalogue(&client).await.ok(),
                Err(_) => None,
            };
            out::line(&help::all(all.as_ref(), out::Look::of_output()));
            Ok(())
        }
        Some("--version" | "-v" | "-V") => {
            let mut asked = args.to_vec();
            asked[0] = "version".into();
            one(&asked).await
        }
        Some(flag) if flag.starts_with('-') => Err(Fail::usage(
            lang::tv("err.unknown-flag", &[("flag", &flag)]),
            Some(lang::t("hint.help").into()),
        )),
        Some(_) => one(args).await,
    }
}

async fn show_overview(args: &[String]) -> Result<()> {
    let asked = [&["overview".to_string()], args].concat();
    one(&asked).await
}

async fn one(args: &[String]) -> Result<()> {
    match commands::own(args) {
        Some(own) => own.go(&args[1..]).await,
        None => commands::generic::run(args).await,
    }
}
