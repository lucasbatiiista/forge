//! `forge-core setup`: what of Forge is on this machine, asked one by one. The install scripts, the Windows installer and
//! `forge setup` all come here. With a choice in the arguments nothing is asked, and what they leave out stays as it is.

mod texts;
mod texts_pt;

use std::{
    io::{self, BufRead, IsTerminal, Write},
    path::PathBuf,
};

use forge_engine::{
    error::Result,
    mcp::{self, Outcome},
    setup::{self, From, Part, Setup},
    sides,
};
use forge_protocol::{home, language};

use texts::{EN, Texts};

const USAGE: &str = "usage: forge-core setup [--yes] [--app|--no-app] [--terminal|--no-terminal]
         [--agents[=<id>,…]|--no-agents] [--from <folder with the programs>]
       forge-core setup --remove";

#[derive(Debug, Default, PartialEq)]
struct Asked {
    app: Option<bool>,
    terminal: Option<bool>,
    /// The agents to have it; the others lose it.
    agents: Option<Agents>,
    yes: bool,
    remove: bool,
    from: Option<PathBuf>,
}
#[derive(Debug, PartialEq)]
enum Agents {
    All,
    These(Vec<String>),
}

fn read(args: &[&str]) -> std::result::Result<Asked, String> {
    let mut asked = Asked::default();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match *arg {
            "--app" => asked.app = Some(true),
            "--no-app" => asked.app = Some(false),
            "--terminal" => asked.terminal = Some(true),
            "--no-terminal" => asked.terminal = Some(false),
            "--agents" => asked.agents = Some(Agents::All),
            "--no-agents" => asked.agents = Some(Agents::These(Vec::new())),
            "--yes" | "-y" => asked.yes = true,
            "--remove" => asked.remove = true,
            "--from" => asked.from = Some(args.next().ok_or(USAGE)?.into()),
            a => match a.strip_prefix("--agents=") {
                Some(ids) => {
                    asked.agents = Some(Agents::These(
                        ids.split(',').filter(|i| !i.is_empty()).map(Into::into).collect(),
                    ));
                }
                None => return Err(USAGE.into()),
            },
        }
    }
    Ok(asked)
}

fn fill(text: &str, values: &[(&str, &str)]) -> String {
    let one = |t: String, (k, v): &(&str, &str)| t.replace(&format!("{{{k}}}"), v);
    values.iter().fold(text.to_string(), one)
}

pub fn run(args: &[&str]) -> std::result::Result<(), String> {
    let asked = read(args)?;
    let said = language::of_system().to_lowercase();
    let t = if said.starts_with("pt") { &texts_pt::PT } else { &EN };
    if asked.remove {
        return remove(&asked, t).map_err(|e| e.message);
    }
    let now = setup::read();
    if !now.installed && asked.from.is_none() {
        return Err("this engine runs from source: --from says where the programs are".into());
    }
    let chosen = asked.app.is_some() || asked.terminal.is_some() || asked.agents.is_some();
    let choice = if chosen || asked.yes {
        given(asked, &now, !chosen)
    } else if io::stdin().is_terminal() {
        ask(asked, &now, t).map_err(|e| e.to_string())?
    } else {
        return Err(format!(
            "nobody to ask here: say --yes for everything, or what you want\n{USAGE}"
        ));
    };
    apply(&choice, &now, t).map_err(|e| e.message)
}

/// What will be here; none: as it is.
#[derive(Debug)]
struct Choice {
    app: Option<bool>,
    terminal: Option<bool>,
    agents: Option<Vec<String>>,
    from: Option<PathBuf>,
}

fn found(now: &Setup) -> impl Iterator<Item = &Outcome> {
    now.agents.iter().filter(|a| a.found)
}

fn given(asked: Asked, now: &Setup, everything: bool) -> Choice {
    let all = everything.then_some(true);
    let agents = match asked.agents.or(everything.then_some(Agents::All)) {
        Some(Agents::All) => Some(found(now).map(|a| a.agent.to_string()).collect()),
        Some(Agents::These(ids)) => Some(ids),
        None => None,
    };
    Choice {
        app: asked.app.or(all.filter(|_| !now.wsl)),
        terminal: asked.terminal.or(all),
        agents,
        from: asked.from,
    }
}

fn ask(asked: Asked, now: &Setup, t: &Texts) -> io::Result<Choice> {
    // the first time everything comes chosen; then, what is here
    let first = !setup::program(&now.folder, "forge-core").is_file() || !(now.app || now.terminal);
    let folder = now.folder.display().to_string();
    println!("{}\n", fill(t.title, &[("version", now.version), ("folder", &folder)]));
    if now.wsl {
        println!("  {}", t.wsl);
    }
    let app = Some(yes(t.app, now.app || first && !now.wsl, t)?);
    let terminal = Some(yes(t.terminal, first || now.terminal, t)?);
    let mut agents = Vec::new();
    if found(now).next().is_some() {
        println!("  {}", t.agents);
    }
    for a in found(now) {
        if yes(
            &fill(t.agent, &[("name", a.name)]),
            first || a.registered == Some(true),
            t,
        )? {
            agents.push(a.agent.to_string());
        }
    }
    println!();
    Ok(Choice {
        app,
        terminal,
        agents: Some(agents),
        from: asked.from,
    })
}

fn yes(question: &str, usual: bool, t: &Texts) -> io::Result<bool> {
    loop {
        print!("  {question} {} ", t.yes_no[usize::from(!usual)]);
        io::stdout().flush()?;
        let mut line = String::new();
        if io::stdin().lock().read_line(&mut line)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let line = line.trim().to_lowercase();
        match line.as_str() {
            "" => return Ok(usual),
            l if l.starts_with(t.answers[0]) || l.starts_with('y') => return Ok(true),
            l if l.starts_with(t.answers[1]) => return Ok(false),
            _ => {}
        }
    }
}

fn apply(choice: &Choice, now: &Setup, t: &Texts) -> Result<()> {
    let from = choice.from.as_deref().map_or(From::Release, From::Folder);
    let parts = [(Part::App, choice.app), (Part::Terminal, choice.terminal)];
    let want = |on| -> Vec<Part> { parts.iter().filter(|(_, c)| *c == Some(on)).map(|(p, _)| *p).collect() };
    println!("{}", t.getting);
    setup::put_engine(&from)?;
    setup::add(&want(true), &from)?;
    want(false).into_iter().try_for_each(setup::remove)?;
    let reached = setup::enter_path();
    setup::register();
    if let Some(ids) = &choice.agents {
        // the engine that stays, not the one that installs it
        let engine = setup::program(&now.folder, "forge-core");
        let others: Vec<String> = found(now)
            .map(|a| a.agent.to_string())
            .filter(|a| !ids.contains(a))
            .collect();
        for a in mcp::install_as(&engine, Some(ids))? {
            let text = match (a.found, a.ok) {
                (false, _) => t.missing,
                (_, true) => t.registered,
                _ => t.by_hand,
            };
            tell(&a, text);
        }
        for a in mcp::uninstall(Some(&others))? {
            tell(&a, if a.ok { t.unregistered } else { t.by_hand });
        }
    }
    if choice.agents.is_none() {
        let all = mcp::refresh(Some(&setup::program(&now.folder, "forge-core")), false)?;
        all.iter().filter(|a| !a.ok).for_each(|a| tell(a, t.by_hand));
    }
    sides::tell_other();
    let after = setup::read();
    if after.agents.iter().any(|a| a.servers.len() > 1) {
        println!("\n{}", t.two);
    }
    println!("\n{}", fill(t.done, &[("version", after.version)]));
    if after.app {
        println!("{}", t.open_app);
    }
    if after.terminal {
        println!("{}", t.open_terminal);
        if !reached {
            println!("{}", fill(t.path, &[("folder", &after.folder.display().to_string())]));
        }
    }
    if !after.app && !after.terminal && !after.agents.iter().any(|a| a.registered == Some(true)) {
        println!("{}", t.alone);
    }
    let command = if after.terminal {
        "forge".into()
    } else {
        setup::program(&after.folder, "forge-core").display().to_string()
    };
    println!("{}", fill(t.change, &[("command", &command)]));
    Ok(())
}

fn tell(a: &Outcome, text: &str) {
    let why = a.message.as_deref().unwrap_or("not installed");
    let manual = a.manual.as_deref().unwrap_or("-");
    println!(
        "  {}",
        fill(text, &[("name", a.name), ("why", why), ("manual", manual)])
    );
}

fn remove(_: &Asked, t: &Texts) -> Result<()> {
    for a in setup::remove_all()? {
        if a.found {
            tell(&a, if a.ok { t.unregistered } else { t.by_hand });
        }
    }
    println!("{}", t.removed);
    if let Ok(home) = home::home() {
        println!("{}", fill(t.kept, &[("home", &home.display().to_string())]));
    }
    Ok(())
}
