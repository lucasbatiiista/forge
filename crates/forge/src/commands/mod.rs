//! The commands written by hand: what is not one action of the engine. Each is a line of `OWN`, which also makes its help
//! and its completion. Everything else comes from the definitions (`generic.rs`).

mod completions;
pub mod generic;
pub mod machines;
mod mcp;
mod overview;
pub use machines::explained;
pub use overview::{is_warning, signal};
mod programs;
mod update;
mod version;

use std::pin::Pin;

use crate::{
    failure::{Fail, Result},
    lang::{t, tv},
    text::nearest,
};

type Run = fn(Vec<String>) -> Pin<Box<dyn Future<Output = Result<()>>>>;

pub struct Own {
    pub name: &'static str,
    /// As the help shows it.
    pub usage: &'static str,
    /// The key of its text.
    pub about: &'static str,
    /// Its flags, for the completion.
    pub flags: &'static [&'static str],
    run: Run,
}

macro_rules! own {
    ($name:literal, $usage:literal, $about:literal, $flags:expr, $run:path) => {
        Own {
            name: $name,
            usage: $usage,
            about: $about,
            flags: $flags,
            run: |args| Box::pin($run(args)),
        }
    };
}

pub const OWN: &[Own] = &[
    own!("overview", "forge overview", "own.overview", &["--json"], overview::run),
    own!("app", "forge app", "own.app", &[], programs::app),
    own!("setup", "forge setup", "own.setup", &[], programs::setup),
    own!(
        "continue",
        "forge continue <intent>",
        "own.continue",
        &["--project", "--agent"],
        programs::go_on
    ),
    own!(
        "machines",
        "forge machines",
        "own.machines",
        &[
            "list",
            "check",
            "add",
            "rename",
            "remove",
            "here",
            "--name",
            "--unchecked",
            "--via",
            "--json"
        ],
        machines::run
    ),
    own!(
        "mcp",
        "forge mcp",
        "own.mcp",
        &["install", "uninstall", "status", "--json"],
        mcp::run
    ),
    own!(
        "update",
        "forge update",
        "own.update",
        &["--check", "--json"],
        update::run
    ),
    own!(
        "completions",
        "forge completions",
        "own.completions",
        &["bash", "zsh", "fish", "powershell"],
        completions::run
    ),
    own!("version", "forge version", "own.version", &["--json"], version::run),
];

/// They take their arguments to another program, which also has its own help.
const PASSED_ON: [&str; 2] = ["setup", "continue"];

/// The command written by hand for these arguments. `update` is also an area of actions: `forge update status` is one.
pub fn own(args: &[String]) -> Option<&'static Own> {
    let name = args.first()?;
    let is_verb = args.get(1).is_some_and(|a| !a.starts_with('-'));
    OWN.iter()
        .find(|c| c.name == name)
        .filter(|c| !(c.name == "update" && is_verb))
}

impl Own {
    pub async fn go(&self, args: &[String]) -> Result<()> {
        let asks_help = args.iter().any(|a| a == "--help" || a == "-h");
        if asks_help && !PASSED_ON.contains(&self.name) {
            let flags = self.flags.join(" | ");
            let flags = if flags.is_empty() { flags } else { format!(" [{flags}]") };
            crate::out::line(&format!("{}{flags}\n\n{}", self.usage, t(self.about)));
            return Ok(());
        }
        (self.run)(args.to_vec()).await
    }
}

/// For a command that only knows some flags: which of them came.
fn flags(args: &[String], known: &[&str]) -> Result<Vec<bool>> {
    if let Some(other) = args.iter().find(|a| !known.contains(&a.as_str())) {
        let message = tv("err.unknown-flag", &[("flag", other)]);
        let near = nearest(other, known.iter().copied());
        return Err(Fail::usage(
            crate::input::with_near(message, near),
            Some(t("hint.help").into()),
        ));
    }
    Ok(known.iter().map(|k| args.iter().any(|a| a == k)).collect())
}
