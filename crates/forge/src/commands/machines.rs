//! `forge machines`: the user's computers. It needs no engine: the list is of this computer, and it has to be there when
//! the other side does not answer.

use std::{
    io::{self, IsTerminal},
    process::Command,
};

use forge_protocol::machines::{self, HERE};
use serde_json::{Value, json};

use crate::{
    failure::{Fail, Result},
    lang::{t, tv},
    out::{self, Look},
    text::{clean, pad, width},
};

const HOW: &str = "forge machines [check <name> | add <user@computer> [--name <name>] | rename <name> <new> | remove <name> | here <distro>|windows]";

fn wrong(message: String) -> Fail {
    Fail::usage(message, Some(HOW.into()))
}

pub async fn run(args: Vec<String>) -> Result<()> {
    // after `--via`, everything is the other program
    let at = args.iter().position(|a| a == "--via").unwrap_or(args.len());
    let via = args.get(at + 1..).unwrap_or_default();
    let (mut words, mut name, mut as_json, mut unchecked) = (Vec::new(), None, false, false);
    let mut rest = args[..at].iter();
    while let Some(a) = rest.next() {
        match a.as_str() {
            "--json" => as_json = true,
            "--unchecked" => unchecked = true,
            "--name" => {
                let given = rest
                    .next()
                    .ok_or_else(|| wrong(tv("err.no-value", &[("name", &"name")])))?;
                name = Some(given.as_str());
            }
            flag if flag.starts_with('-') => return Err(wrong(tv("err.unknown-flag", &[("flag", &flag)]))),
            word => words.push(word),
        }
    }
    let (action, input) = match words[..] {
        [] | ["list"] => ("machines.list", json!({})),
        ["check", machine] => ("machines.check", json!({ "machine": machine })),
        ["add"] if !via.is_empty() => (
            "machines.add",
            json!({ "target": "", "name": name, "unchecked": unchecked, "via": via }),
        ),
        ["add", target] => (
            "machines.add",
            json!({ "target": target, "name": name, "unchecked": unchecked }),
        ),
        ["rename", machine, new] => ("machines.rename", json!({ "machine": machine, "name": new })),
        ["remove", machine] => ("machines.remove", json!({ "machine": machine })),
        ["here", system] => {
            let wsl = Some(system).filter(|s| !s.eq_ignore_ascii_case("windows"));
            ("machines.here", json!({ "wsl": wsl }))
        }
        _ => {
            return Err(wrong(tv(
                "err.no-command",
                &[("name", &format!("forge machines {}", words.join(" ")))],
            )));
        }
    };
    let mut done = machines::act(action, &input).await;
    if let (Err(e), ["add", target]) = (&done, &words[..])
        && ["host-key", "needs-login"].contains(&e.code.as_str())
        && enter_once(target)
    {
        done = machines::act(action, &input).await;
    }
    let answer = done.map_err(explained)?;
    if as_json {
        out::line(&out::envelope(&answer));
        return Ok(());
    }
    let said = |k: &str| clean(answer[k].as_str().unwrap_or_default());
    out::line(&match action {
        "machines.check" => tv(
            "machines.answers",
            &[("version", &said("version")), ("home", &said("home"))],
        ),
        "machines.add" => tv("machines.added", &[("name", &said("name"))]),
        "machines.rename" => tv("toast.renamed", &[("name", &said("name"))]),
        "machines.remove" => tv("machines.removed", &[("name", &said("name"))]),
        _ => render(&answer, Look::of_output()),
    });
    Ok(())
}

/// ssh asks what only a person answers: whether the computer is the right one, a password.
fn enter_once(target: &str) -> bool {
    if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
        return false;
    }
    let Ok(line) = machines::login_command(target) else {
        return false;
    };
    out::aside(t("machines.entering"));
    // the word is understood by every shell
    let done = Command::new(&line[0]).args(&line[1..]).arg("exit").status();
    done.is_ok_and(|s| s.success())
}

/// What to do about one that cannot be used.
pub fn explained(e: impl Into<Fail>) -> Fail {
    let fail = e.into();
    let hint = match fail.code.as_str() {
        "host-key" => "machines.why.host-key",
        "host-changed" => "machines.why.host-changed",
        "needs-login" => "machines.why.needs-login",
        "unreachable" => "machines.why.unreachable",
        "not-installed" => "machines.why.not-installed",
        "other-version" => "machines.why.other-version",
        _ => return fail,
    };
    fail.hint(t(hint))
}

fn render(all: &Value, look: Look) -> String {
    let here = &all["here"];
    let mut rows = vec![(HERE.to_string(), format!("{}, {}", name_here(here), t("machines.this")))];
    for m in all["machines"].as_array().into_iter().flatten() {
        let text = |k: &str| clean(m[k].as_str().unwrap_or_default());
        rows.push((text("name"), text("target")));
    }
    let size = rows.iter().map(|(n, _)| width(n)).max().unwrap_or(0);
    let mut out: Vec<String> = rows
        .iter()
        .map(|(name, what)| format!("{}  {}", pad(name, size), look.dim(what)))
        .collect();
    if rows.len() == 1 {
        out.extend([String::new(), look.dim(t("machines.none"))]);
    }
    out.join("\n")
}

/// This computer and the system its Forge works in: "PC (Windows)", "PC (Ubuntu)".
pub fn name_here(here: &Value) -> String {
    let text = |k: &str| clean(here[k].as_str().unwrap_or_default());
    let distro = text("wsl");
    let system = match (distro.as_str(), text("system").as_str()) {
        ("", "windows") => "Windows".into(),
        ("", "macos") => "macOS".into(),
        ("", _) => "Linux".into(),
        // without its version
        (d, _) => match d.rsplit_once('-') {
            Some((name, v)) if v.chars().all(|c| c.is_ascii_digit() || c == '.') => name.to_string(),
            _ => d.to_string(),
        },
    };
    format!("{} ({system})", text("name"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_says_where_this_computer_works() {
        let look = Look {
            color: false,
            width: None,
        };
        let all = json!({
            "here": { "name": "PC", "system": "windows", "wsl": "Ubuntu-24.04", "distros": ["Ubuntu-24.04"], "chosen": true },
            "machines": [{ "id": "studio", "name": "Studio", "target": "ana@studio" }],
        });
        assert_eq!(
            render(&all, look),
            "here    PC (Ubuntu), this computer\nStudio  ana@studio"
        );
    }
}
