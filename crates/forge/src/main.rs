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

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    lang::choose(lang::of_system());
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let as_json = args.iter().take_while(|a| *a != "--").any(|a| a == "--json");
    match run(&args).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(fail) => {
            out::failed(&fail, as_json);
            ExitCode::from(fail.exit as u8)
        }
    }
}

async fn run(args: &[String]) -> Result<()> {
    match args.first().map(String::as_str) {
        None if io::stdin().is_terminal() && io::stdout().is_terminal() => {
            engine::home()?;
            tui::run().await
        }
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
