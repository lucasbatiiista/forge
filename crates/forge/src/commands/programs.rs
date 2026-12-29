//! The other programs of Forge, opened from this one.

use std::{
    env,
    io::{self, IsTerminal},
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};

use forge_protocol::{client::engine_program, machines};

use crate::{
    engine,
    failure::{Fail, Result},
    lang::{t, tv},
    out,
};

/// `forge-core`'s part, with this terminal: its output is the answer, and nothing of `forge` goes with it.
pub async fn passed_on(name: &str, args: Vec<String>) -> Result<()> {
    let program = engine_program();
    let mut command = Command::new(&program);
    command.arg(name).args(args);
    let failed = |e: std::io::Error| {
        Fail::environment("not-started", format!("{}: {e}", program.display())).hint(t("hint.no-engine"))
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(failed(command.exec())) // it takes the place of this program
    }
    #[cfg(not(unix))]
    {
        let status = command.status().map_err(failed)?;
        std::process::exit(status.code().unwrap_or(1));
    }
}

pub async fn setup(args: Vec<String>) -> Result<()> {
    passed_on("setup", args).await
}

/// `forge continue`: the agent takes this terminal.
pub async fn go_on(args: Vec<String>) -> Result<()> {
    if !engine::is_away() {
        return passed_on("continue", args).await;
    }
    let line = [vec!["continue".to_string()], args].concat();
    let command = machines::taken(&engine::machine(), &line).map_err(Fail::from)?;
    let done = Command::new(&command[0]).args(&command[1..]).status();
    let done = done.map_err(|e| Fail::environment("not-started", format!("{}: {e}", command[0])))?;
    std::process::exit(done.code().unwrap_or(1));
}

fn has_question() -> bool {
    io::stdin().is_terminal() && io::stderr().is_terminal()
}

/// Asked in the terminal; Enter is yes.
fn agrees(question: &str) -> bool {
    eprint!("{question} {} ", t("ask.yes-no"));
    let mut said = String::new();
    if !io::stdin().read_line(&mut said).is_ok_and(|n| n > 0) {
        return false;
    }
    let said = said.trim().to_lowercase();
    said.is_empty() || ["y", "yes", "s", "sim"].contains(&said.as_str())
}

/// The window, installed now if the user wants it.
fn get_window() -> Result<PathBuf> {
    let missing = || Fail::environment("not-installed", t("app.missing")).hint(t("app.setup"));
    if !has_question() || !agrees(&format!("{} {}", t("app.missing"), t("app.ask"))) {
        return Err(missing());
    }
    let program = engine_program();
    let done = Command::new(&program).args(["setup", "--app"]).status();
    let done = done.map_err(|e| {
        Fail::environment("not-started", format!("{}: {e}", program.display())).hint(t("hint.no-engine"))
    })?;
    if !done.success() {
        // it said why
        std::process::exit(done.code().unwrap_or(1));
    }
    window().ok_or_else(missing)
}

/// The window's program: `FORGE_APP`, or the one beside this.
fn window() -> Option<PathBuf> {
    if let Some(p) = env::var_os("FORGE_APP").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(p)).filter(|p| p.exists());
    }
    let here = env::current_exe().and_then(|p| p.canonicalize()).ok()?;
    let mut places = vec![here.with_file_name(format!("forge-app{}", env::consts::EXE_SUFFIX))];
    if cfg!(target_os = "macos") {
        let bundle = here.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"));
        places.extend(bundle.map(PathBuf::from));
        places.push(here.with_file_name("Forge.app"));
        places.push("/Applications/Forge.app".into());
        places.extend(env::home_dir().map(|h| h.join("Applications/Forge.app")));
    }
    places.into_iter().find(|p| p.exists())
}

pub async fn app(args: Vec<String>) -> Result<()> {
    super::flags(&args, &[])?;
    let program = window().map_or_else(get_window, Ok)?;
    let mut command = if program.extension().is_some_and(|e| e == "app") {
        let mut open = Command::new("open");
        open.arg("-a").arg(&program);
        open
    } else {
        Command::new(&program)
    };
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setsid is safe to call between fork and exec
        unsafe {
            command.pre_exec(|| {
                libc::setsid(); // it stays when this terminal closes
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED: u32 = 0x0000_0008;
        const NEW_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED | NEW_GROUP);
    }
    let why = |e: std::io::Error| Fail::environment("not-started", format!("{}: {e}", program.display()));
    let mut child = command.spawn().map_err(why)?;
    // one that cannot open (no screen, a library that is missing) ends at once
    for _ in 0..10 {
        if let Some(status) = child.try_wait().map_err(why)? {
            if status.success() {
                break;
            }
            let message = tv("app.failed", &[("program", &program.display()), ("status", &status)]);
            return Err(Fail::environment("not-started", message));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    out::line(t("app.opened"));
    Ok(())
}
