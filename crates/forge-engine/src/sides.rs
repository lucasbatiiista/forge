//! A computer with Windows can have two Forges: the one of Windows and the one of WSL, each with its own data. An agent of
//! either side gets both, by names that mean the same everywhere: `forge` is Windows' and `forge-wsl` is WSL's. Each server
//! stays on its side, whatever "This computer" is set to. With only one Forge there is only `forge`.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use forge_protocol::machines;

use crate::{places, system, update};

/// The one there always is: Windows' where there are two.
pub const MAIN: &str = "forge";
pub const WSL: &str = "forge-wsl";
/// What `forge-core mcp side` answers. An engine from before does not know it, nor `--on`.
pub const KNOWS: &str = "forge-core has sides";

/// The Forge of the other side of this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Other {
    /// The whole command of its server, from this side.
    Here(Vec<String>),
    /// There is none.
    None,
    /// It did not answer, or it is older than this: what is registered of it stays.
    Unsure,
}

fn text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}
fn ask(command: &[String], seconds: u64) -> system::Ran {
    let args: Vec<&str> = command[1..].iter().map(String::as_str).collect();
    let options = system::Options {
        env: &[("WSL_UTF8", Some("1"))],
        timeout: Some(Duration::from_secs(seconds)),
        ..Default::default()
    };
    system::run(&command[0], &args, &options)
}
fn given(name: &str) -> Option<String> {
    system::var(name).filter(|v| !v.is_empty())
}

/// Whether this Forge is one that can have another beside it. One with data of its own, as when it is developed, stays
/// alone: it must not put the user's data in the hands of who tries it. `FORGE_OTHER_CORE` names the other, for tests.
pub fn may_have_two() -> bool {
    given("FORGE_OTHER_CORE").is_some()
        || update::is_installed()
            && ["FORGE_HOME", "FORGE_DATA_FILE", "FORGE_LIVE"]
                .iter()
                .all(|v| given(v).is_none())
            && (cfg!(windows) || places::is_wsl())
}

/// Windows' engine, from inside WSL. Its programs answer only where Windows' are in the PATH.
fn of_windows() -> Result<PathBuf, Other> {
    if let Some(p) = given("FORGE_OTHER_CORE") {
        return Ok(p.into());
    }
    let said = ask(&["cmd.exe", "/d", "/c", "echo %LOCALAPPDATA%"].map(String::from), 15);
    let folder = said.out.trim();
    if !said.ok || folder.is_empty() || folder.contains('%') {
        return Err(Other::Unsure);
    }
    let file = format!(r"{folder}\Programs\Forge\forge-core.exe");
    let there = ask(&["wslpath".into(), "-u".into(), file], 15);
    let path = PathBuf::from(there.out.trim());
    match there.ok && !path.as_os_str().is_empty() {
        false => Err(Other::Unsure),
        true if path.is_file() => Ok(path),
        true => Err(Other::None),
    }
}

/// The distro with a Forge, from Windows: the chosen one first.
fn of_wsl() -> Result<String, Other> {
    let chosen = machines::read().ok().and_then(|l| l.wsl);
    let listed = ask(&machines::ask_distros(), 15);
    if !listed.ok {
        // only a Windows without the program surely has no WSL
        let missing = listed.code.is_none() && !listed.timed_out;
        return Err(if missing { Other::None } else { Other::Unsure });
    }
    let mut all = machines::distros_in(&listed.out);
    all.sort_by_key(|d| Some(d) != chosen.as_ref());
    let mut otherwise = Other::None;
    for distro in all {
        let said = ask(&machines::in_distro(&distro, &["mcp".into(), "side".into()]), 30);
        if said.ok && said.out.contains(KNOWS) {
            return Ok(distro);
        }
        let there = ask(&machines::ask_for_core(&distro), 30);
        if there.code != Some(1) || !there.why.is_empty() {
            otherwise = Other::Unsure; // an older one, or a distro that did not answer
        }
    }
    Err(otherwise)
}

/// The other Forge of this computer, and what its server is started with.
pub fn other(own: &Path) -> Other {
    if !may_have_two() {
        return Other::None;
    }
    if cfg!(windows) {
        return match of_wsl() {
            Ok(distro) => Other::Here(vec![text(own), "mcp".into(), "--on".into(), format!("wsl:{distro}")]),
            Err(why) => why,
        };
    }
    match of_windows() {
        Ok(program) => {
            let said = ask(&[text(&program), "mcp".into(), "side".into()], 30);
            if said.ok && said.out.contains(KNOWS) {
                Other::Here(vec![text(&program), "mcp".into(), "--on".into(), "windows".into()])
            } else {
                Other::Unsure
            }
        }
        Err(why) => why,
    }
}

/// The name of this side's server where there are two.
pub const fn own_name() -> &'static str {
    if cfg!(windows) { MAIN } else { WSL }
}
pub const fn other_name() -> &'static str {
    if cfg!(windows) { WSL } else { MAIN }
}

/// The agents of the other side learn that this one came, or left. What fails there is not this side's failure: its own
/// setup does the same.
pub fn tell_other() {
    if !may_have_two() {
        return;
    }
    let refresh = ["mcp", "refresh"].map(String::from);
    let command = if cfg!(windows) {
        let Ok(distro) = of_wsl() else { return };
        // the agents are in the PATH of the user's shell there
        machines::in_distro(&distro, &[&refresh[..], &["--afar".into()]].concat())
    } else {
        let Ok(program) = of_windows() else { return };
        [&[text(&program)], &refresh[..]].concat()
    };
    ask(&command, 120);
}
