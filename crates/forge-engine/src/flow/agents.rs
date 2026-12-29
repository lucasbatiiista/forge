//! Opening the user's agent on an intent. There is one path: a terminal runs only `forge-core continue <intent> --project p
//! --agent a`, which goes to the project's implementation folder and starts the agent with one message. The same command is
//! what the app shows to copy. Only an action of the user gets here.

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    intents::{find_intent, get_intent},
    live::{self, At, TERMINAL},
    terminal::end_terminal_of,
    turn::{NOT_FOR_AGENTS, mcp_server},
    types::*,
};
use crate::{
    config,
    error::*,
    ids,
    mcp::{self, AGENTS, Agent},
    places,
    projects::settings,
    prompts::{fill, piece, whole},
    re, sides,
    system::{self, Options, find_program, has_program},
    text::{quoted, trim},
};

// ---------- the agents ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentView {
    pub id: String,
    pub name: String,
    /// Whether it has Forge's server; none: its settings could not be read.
    pub registered: Option<bool>,
    /// It also runs inside Forge.
    pub inside: bool,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KnownAgent {
    pub installed: bool,
    #[serde(flatten)]
    pub agent: AgentView,
}
fn view(a: &Agent, installed: bool) -> AgentView {
    AgentView {
        id: a.id.into(),
        name: a.name.into(),
        registered: if installed { a.registered() } else { Some(false) },
        inside: a.inside,
    }
}

/// Every agent Forge can open, installed here or not: the app shows the missing ones too.
pub fn known_agents() -> Vec<KnownAgent> {
    let one = |a: &Agent| {
        let installed = a.is_here();
        let agent = view(a, installed);
        KnownAgent { installed, agent }
    };
    AGENTS.iter().map(one).collect()
}
/// The ones that can be opened here.
pub fn installed_agents() -> Vec<AgentView> {
    let here = AGENTS.iter().filter(|a| a.is_here());
    here.map(|a| view(a, true)).collect()
}

/// The last one opened on this project, while it is still installed.
pub fn last_agent(home: &Path, project: &str) -> Option<&'static str> {
    mcp::last_for(home, project).map(|a| a.id)
}
pub fn remember_agent(home: &Path, project: &str, agent: &str) -> Result<()> {
    let file = config::machine_file(home);
    let mut all = config::read(&file)["intents"]["agents"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    all.insert(project.into(), agent.into());
    let lines = all
        .iter()
        .filter_map(|(k, v)| Some(format!("{} = {}", quoted(k), quoted(v.as_str()?))));
    config::write_section(&file, "intents.agents", &lines.collect::<Vec<_>>().join("\n"))
}

/// The given one, else the last used, else the only one; with several and no history the user says which. Without Forge's
/// server the agent could only guess, and Forge never registers one by itself.
pub fn choose_agent(home: &Path, project: &str, wanted: &Value, needs_server: bool) -> Result<AgentView> {
    let here: Vec<&Agent> = AGENTS.iter().filter(|a| a.is_here()).collect();
    if here.is_empty() {
        return invalid(
            "no agent Forge can open is installed here (Claude Code, Codex, Gemini CLI, OpenCode, Antigravity)",
        );
    }
    let list = here.iter().map(|a| a.id).collect::<Vec<_>>().join(", ");
    let agent = if wanted.is_null() {
        let only = || here.first().copied().filter(|_| here.len() == 1);
        mcp::last_for(home, project).or_else(only)
    } else if is_given(wanted) {
        let Some(agent) = here.iter().find(|a| wanted == a.id) else {
            let said = said(Some(wanted));
            return invalid(format!("\"{said}\" is not an agent installed here ({list})"));
        };
        Some(*agent)
    } else {
        None
    };
    let Some(agent) = agent else {
        return invalid(format!("say which agent: {list}"));
    };
    let agent = view(agent, true);
    if needs_server && agent.registered == Some(false) {
        return invalid(format!(
            "{} does not have the forge MCP server; run `forge mcp install`",
            agent.name
        ));
    }
    Ok(agent)
}

pub fn openable(i: &IntentView) -> Result<()> {
    if let Some(why) = &i.invalid {
        return invalid(format!("{}: {why}", i.name));
    }
    if i.status == Status::Canceled {
        return invalid("this intent is canceled; reopen it first");
    }
    Ok(())
}

/// The project's implementation folder.
pub fn folder_of(home: &Path, project: &str) -> Result<PathBuf> {
    match settings::read(home, project)?.folder.filter(|f| f.exists) {
        Some(f) => Ok(settings::expand(&f.path)),
        None => invalid(
            "this project has no implementation folder on this machine, where the agent works; set it in the project's settings",
        ),
    }
}

/// The same for every agent. One line, no quotes: nothing in it depends on what a person typed.
pub fn message_for(i: &IntentView, server: &str) -> String {
    let of_project = match i.origin.issue() {
        Some(_) => piece("agents/start", "from-an-issue"),
        None => "",
    };
    fill(
        piece("agents/start", "message"),
        &[
            ("intent", &i.name),
            ("project", &i.project),
            ("server", &server),
            ("of_project", &of_project),
        ],
    )
}

// ---------- in the terminal it is in ----------

/// What `forge-core continue` runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentRun {
    pub cmd: Vec<String>,
    pub cwd: PathBuf,
    /// `registered` none: it may not find Forge's server.
    pub agent: AgentView,
}

/// Whose turn it is from now on, wherever its terminal is.
pub(super) fn take_over(at: &At, agent: &AgentView) -> Result<()> {
    remember_agent(&at.home, &at.project, &agent.id)?;
    let suffix = if agent.inside { TERMINAL } else { "" };
    live::keep_choice(at, &format!("{}{suffix}", agent.id))
}

/// Says what to run, and takes the intent over: it writes, so it is for the engine. Without the project, the only intent
/// of that name.
pub fn agent_run(home: &Path, project: Option<&str>, name: &str, wanted: &Value) -> Result<AgentRun> {
    let i = match project.filter(|p| !p.is_empty()) {
        Some(project) => get_intent(home, project, name)?,
        None => find_intent(home, name).and_then(|f| get_intent(home, &f.project, &f.name))?,
    };
    openable(&i)?;
    let cwd = folder_of(home, &i.project)?;
    let at = At::of(home, &i);
    let chosen = at.chosen().map(|c| Value::String(c.replacen(TERMINAL, "", 1)));
    let wanted = if wanted.is_null() {
        &chosen.unwrap_or_default()
    } else {
        wanted
    };
    let agent = choose_agent(home, &i.project, wanted, true)?;
    let program = mcp::find(&agent.id).and_then(|a| find_program(a.bin));
    let Some(program) = program else {
        return invalid(format!("{} is not installed on this machine", agent.name));
    };
    take_over(&at, &agent)?;
    let session = at.resumable(&agent.id);
    // where there are two Forges, the other has other data
    let server = mcp::find(&agent.id).and_then(Agent::server).unwrap_or(sides::MAIN);
    let mut message = message_for(&i, server);
    if session.is_some() {
        // a conversation of the app that goes on in a terminal was told of the app and of its server
        message = format!("{} {message}", fill(whole("agents/terminal"), &[("server", &server)]));
    }
    let mut cmd = vec![program.to_string_lossy().into_owned()];
    cmd.extend(arguments(&agent.id, message, session));
    Ok(AgentRun { cmd, cwd, agent })
}

/// How each program takes a first message, and a conversation to go on with.
fn arguments(agent: &str, message: String, session: Option<String>) -> Vec<String> {
    let before = |words: &[&str], session| {
        let mut all: Vec<String> = words.iter().map(ToString::to_string).collect();
        all.extend(session);
        all
    };
    let mut args = match (agent, session) {
        ("claude-code", Some(s)) => before(&["--resume"], Some(s)),
        ("codex", Some(s)) => before(&["resume"], Some(s)),
        ("antigravity", Some(s)) => [before(&["--conversation"], Some(s)), before(&["-i"], None)].concat(),
        ("antigravity" | "gemini", _) => before(&["-i"], None),
        ("opencode", _) => before(&["--prompt"], None),
        _ => Vec::new(),
    };
    args.push(message);
    args
}

impl AgentRun {
    /// Runs it in this terminal, which it takes: it answers with its exit code, and on Unix only when it could not start,
    /// since the agent takes the place of this program. Not for the engine, which has no terminal.
    pub fn here(&self) -> Result<i32> {
        let Some((program, args)) = self.cmd.split_first() else {
            return invalid("there is nothing to run");
        };
        if self.agent.registered.is_none() {
            eprintln!(
                "forge: could not read {}'s config; if it does not find the forge MCP server, run `forge mcp install`",
                self.agent.name
            );
        }
        // not `system::command`: in a group of its own it could not read this terminal
        let mut command = Command::new(program);
        command.args(args).current_dir(&self.cwd).env_remove(NOT_FOR_AGENTS);
        let failed =
            |e: std::io::Error| Error::new(Code::Unavailable, format!("{} did not start: {e}", self.agent.name));
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            Err(failed(command.exec()))
        }
        #[cfg(not(unix))]
        {
            // Ctrl+C belongs to the agent
            #[cfg(windows)]
            ignore_interrupts();
            Ok(command.status().map_err(failed)?.code().unwrap_or(1))
        }
    }
}
#[cfg(windows)]
fn ignore_interrupts() {
    unsafe extern "system" {
        fn SetConsoleCtrlHandler(handler: Option<unsafe extern "system" fn(u32) -> i32>, add: i32) -> i32;
    }
    unsafe extern "system" fn handled(event: u32) -> i32 {
        i32::from(event <= 1) // CTRL_C_EVENT and CTRL_BREAK_EVENT; the window closing ends both
    }
    // SAFETY: the handler touches nothing, and lives as long as the program
    unsafe { SetConsoleCtrlHandler(Some(handled), 1) };
}

// ---------- the command that opens it ----------

/// The system a terminal is opened on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum On {
    Windows,
    Mac,
    Linux,
}
pub fn on() -> On {
    if cfg!(windows) {
        On::Windows
    } else if cfg!(target_os = "macos") {
        On::Mac
    } else {
        On::Linux
    }
}

fn quote(s: &str) -> String {
    if re!(r"^[A-Za-z0-9_./:@=+-]+$").is_match(s) {
        s.into()
    } else {
        format!("'{}'", s.replace('\'', r"'\''"))
    }
}
fn cmd_quote(s: &str) -> String {
    if re!(r"^[A-Za-z0-9_./:@=+\\-]+$").is_match(s) {
        s.into()
    } else {
        format!("\"{s}\"")
    }
}
impl On {
    fn line(self, argv: &[String]) -> String {
        let quote = if self == Self::Windows { cmd_quote } else { quote };
        argv.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ")
    }
}

/// What a terminal runs, wherever it is: this engine by its whole path, since nothing else of Forge has to be installed.
pub fn continue_command(i: &IntentView, agent: &str) -> Vec<String> {
    let program = mcp_server().0.to_string_lossy().into_owned();
    let args = ["continue", &i.name, "--project", &i.project, "--agent", agent];
    let mut all = vec![program];
    all.extend(args.map(String::from));
    all
}

/// What says which home it is, when that is not the usual one.
type Vars = Vec<(&'static str, String)>;
fn vars() -> Vars {
    let set = |name: &str| system::var(name).filter(|v| !v.is_empty());
    let home = set("FORGE_HOME").map(|h| system::normal(Path::new(&h)).to_string_lossy().into_owned());
    let (file, live) = (set("FORGE_DATA_FILE"), set("FORGE_LIVE")); // from `forge-dev`
    let all = [("FORGE_HOME", home), ("FORGE_DATA_FILE", file), ("FORGE_LIVE", live)];
    all.into_iter().filter_map(|(k, v)| Some((k, v?))).collect()
}

/// For a person to paste.
pub fn copy_command(i: &IntentView, agent: &str, on: On) -> String {
    let line = on.line(&continue_command(i, agent));
    let set = vars().into_iter().map(|(k, v)| match on {
        On::Windows => format!("set \"{k}={v}\" && "),
        _ => format!("{k}={} ", quote(&v)),
    });
    set.collect::<String>() + &line
}

// ---------- the terminal ----------

/// A file with the command, in a private temporary folder it deletes when it starts. The terminal gets only its path, so
/// nothing has to survive the quoting of wt.exe, AppleScript or a desktop launcher. It carries the PATH of who asked: the
/// agents found here are found there too. The shell stays open afterwards, with any error on screen.
pub fn script_for(argv: &[String], cwd: &Path, dir: &Path, on: On) -> String {
    let (path, cwd) = (system::var("PATH").unwrap_or_default(), cwd.to_string_lossy());
    if on == On::Windows {
        let mut lines = vec!["@echo off".to_string(), format!("set \"PATH={path}\"")];
        lines.extend(vars().iter().map(|(k, v)| format!("set \"{k}={v}\"")));
        lines.extend([format!("cd /d \"{cwd}\""), on.line(argv), String::new()]);
        return lines.join("\r\n");
    }
    let mut lines = vec![
        "#!/bin/sh".to_string(),
        format!("rm -rf {}", quote(&dir.to_string_lossy())),
        format!("PATH={}; export PATH", quote(&path)),
    ];
    lines.extend(vars().iter().map(|(k, v)| format!("{k}={}; export {k}", quote(v))));
    lines.extend([
        format!("cd {} || exit 1", quote(&cwd)),
        on.line(argv),
        "exec \"${SHELL:-/bin/sh}\"\n".into(),
    ]);
    lines.join("\n")
}

/// The terminals tried on Linux, first found first.
const LINUX: [(&str, &[&str]); 11] = [
    ("x-terminal-emulator", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("kgx", &["--"]),
    ("konsole", &["-e"]),
    ("xfce4-terminal", &["-x"]),
    ("ghostty", &["-e"]),
    ("kitty", &[]),
    ("alacritty", &["-e"]),
    ("wezterm", &["start", "--"]),
    ("foot", &[]),
    ("xterm", &["-e"]),
];

/// A distribution of WSL, and the user in it.
pub struct Wsl {
    pub distro: String,
    pub user: String,
}

/// The command that opens this system's terminal on the script; none when there is no terminal.
pub fn terminal_command(script: &str, on: On, wsl: Option<&Wsl>, has: impl Fn(&str) -> bool) -> Option<Vec<String>> {
    let all = |parts: &[&[&str]]| Some(parts.concat().into_iter().map(String::from).collect());
    match on {
        On::Mac => return all(&[&["open", "-a", "Terminal", script]]),
        On::Windows if has("wt.exe") => return all(&[&["wt.exe", "new-tab", "cmd", "/k", script]]),
        On::Windows => return all(&[&["cmd", "/c", "start", "", "cmd", "/k", script]]),
        On::Linux => {}
    }
    if let Some(Wsl { distro, user }) = wsl.filter(|w| !w.distro.is_empty()) {
        let inside = ["wsl.exe", "-d", distro, "-u", user, "--exec", "/bin/sh", script];
        if has("wt.exe") {
            return all(&[&["wt.exe", "new-tab"], &inside]);
        }
        if has("cmd.exe") {
            return all(&[&["cmd.exe", "/c", "start"], &inside]);
        }
    }
    let (program, args) = LINUX.iter().find(|(program, _)| has(program))?;
    all(&[&[program], args, &["/bin/sh", script]])
}

/// A service started outside a terminal does not have the name of the distribution.
fn wsl() -> Wsl {
    let said = |program: &str, args: &[&str]| trim(&system::run(program, args, &Options::default()).out).to_string();
    let distro = system::var("WSL_DISTRO_NAME").filter(|d| !d.is_empty());
    let distro = distro.or_else(|| {
        let root = said("wslpath", &["-w", "/"]);
        Some(re!(r"^\\\\[^\\]+\\([^\\]+)").captures(&root)?[1].to_string())
    });
    Wsl {
        distro: distro.unwrap_or_default(),
        user: said("id", &["-un"]),
    }
}

/// `[launcher] command`: words separated by spaces, `{agent_argv}` standing for the whole command.
pub fn custom_command(template: &str, intent: &str, cwd: &str, argv: &[String]) -> Vec<String> {
    let word = |w: &str| {
        if w == "{agent_argv}" {
            return argv.to_vec();
        }
        let w = w.replace("{intent}", intent).replace("{cwd}", cwd);
        vec![w.replace("{agent_argv}", &On::Linux.line(argv))]
    };
    template.split_whitespace().flat_map(word).collect()
}

/// Starts it and waits a moment: a launcher that fails says so at once, one that works stays open or leaves well.
fn started(cmd: &[String], cwd: Option<&Path>) -> bool {
    let Some((program, args)) = cmd.split_first() else {
        return false;
    };
    let mut command = system::command(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    let Ok(mut child) = command.spawn() else { return false };
    let from = Instant::now();
    while from.elapsed() < Duration::from_millis(1500) {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => return false,
        }
    }
    system::spawn(move || child.wait()); // so that nothing of it stays behind
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Opened {
    /// False is not an error: the command is there to copy.
    pub opened: bool,
    pub command: String,
    pub agent: String,
}

/// A terminal about to open on an intent, which is already its own.
pub struct Opening {
    home: PathBuf,
    intent: IntentView,
    cwd: PathBuf,
    agent: String,
}
/// Checks that it can be opened, and takes the intent over. Two steps, since only this one writes and the other waits.
pub fn prepare_open(home: &Path, project: &str, name: &str, wanted: &Value) -> Result<Opening> {
    if places::is_away() {
        return invalid("its window would open on the screen of the other computer: open the agent here in Forge");
    }
    let intent = get_intent(home, project, name)?;
    openable(&intent)?;
    live::need_rest(home, &intent)?;
    let cwd = folder_of(home, project)?;
    let agent = choose_agent(home, project, wanted, true)?;
    // its own window takes the place of the one in the app
    end_terminal_of(home, project, &intent.name);
    take_over(&At::of(home, &intent), &agent)?;
    Ok(Opening {
        home: home.into(),
        intent,
        cwd,
        agent: agent.id,
    })
}
impl Opening {
    /// Opens the user's terminal. It can take a second or two.
    pub fn open(self) -> Result<Opened> {
        let argv = continue_command(&self.intent, &self.agent);
        let opened = custom(&self.home, &self.intent, &self.cwd, &argv) || window(&argv, &self.cwd)?;
        Ok(Opened {
            opened,
            command: copy_command(&self.intent, &self.agent, on()),
            agent: self.agent,
        })
    }
}
pub fn open_agent(home: &Path, project: &str, name: &str, wanted: &Value) -> Result<Opened> {
    prepare_open(home, project, name, wanted)?.open()
}
/// In the user's own launcher, when there is one.
fn custom(home: &Path, i: &IntentView, cwd: &Path, argv: &[String]) -> bool {
    let launcher = &config::read(&config::machine_file(home))["launcher"];
    let template = launcher["command"].as_str().unwrap_or_default();
    launcher["default"] == "custom" && {
        let command = custom_command(template, &i.id, &cwd.to_string_lossy(), argv);
        started(&command, Some(cwd))
    }
}
fn window(argv: &[String], cwd: &Path) -> Result<bool> {
    let on = on();
    let dir = std::env::temp_dir().join(format!("forge-open-{}", ids::stamp()));
    #[cfg_attr(windows, allow(unused_mut))]
    let mut private = fs::DirBuilder::new();
    let mut whole = fs::OpenOptions::new();
    whole.write(true).create_new(true);
    #[cfg(unix)]
    {
        std::os::unix::fs::DirBuilderExt::mode(&mut private, 0o700);
        std::os::unix::fs::OpenOptionsExt::mode(&mut whole, 0o700);
    }
    private.create(&dir)?;
    let script = dir.join(match on {
        On::Windows => "run.cmd",
        On::Mac => "run.command",
        On::Linux => "run.sh",
    });
    let text = script_for(argv, cwd, &dir, on);
    whole
        .open(&script)
        .and_then(|mut f| std::io::Write::write_all(&mut f, text.as_bytes()))?;
    let wsl = (on == On::Linux && places::is_wsl()).then(wsl);
    let command = terminal_command(&script.to_string_lossy(), on, wsl.as_ref(), has_program);
    // a program of Windows complains about a folder of WSL
    let neutral = Some(Path::new("/mnt/c")).filter(|p| wsl.is_some() && p.exists());
    let opened = command.is_some_and(|c| started(&c, neutral));
    if !opened {
        let _ = fs::remove_dir_all(&dir);
    }
    Ok(opened)
}
