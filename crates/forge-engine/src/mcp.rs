//! The agents Forge knows, and its MCP server registered in them. Each agent's own program writes its settings, for the
//! user, with this engine's whole path (an agent started from the desktop may not find it by name) and `FORGE_HOME` when
//! it is set. One that fails gets the step to do by hand; the others are still registered.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;

use crate::{
    config, disk,
    error::*,
    flow::turn,
    sides::{self, Other},
    system,
};

/// The names Forge registers itself by.
const NAMES: [&str; 2] = [sides::MAIN, sides::WSL];

pub struct Agent {
    pub id: &'static str,
    pub name: &'static str,
    /// As its server is registered: the name of the program that has the settings.
    pub program_name: &'static str,
    pub bin: &'static str,
    /// It also runs inside Forge, without its own terminal.
    pub inside: bool,
}
const fn agent(id: &'static str, name: &'static str, program_name: &'static str, bin: &'static str) -> Agent {
    Agent {
        id,
        name,
        program_name,
        bin,
        inside: true,
    }
}
pub const AGENTS: [Agent; 5] = [
    agent("claude-code", "Claude Code", "Claude Code", "claude"),
    agent("codex", "Codex", "Codex", "codex"),
    Agent {
        inside: false,
        ..agent("gemini", "Gemini", "Gemini CLI", "gemini")
    },
    Agent {
        inside: false,
        ..agent("opencode", "OpenCode", "OpenCode", "opencode")
    },
    agent("antigravity", "Antigravity", "Antigravity CLI", "agy"),
];

pub fn find(id: &str) -> Option<&'static Agent> {
    AGENTS.iter().find(|a| a.id == id)
}

/// The settings of an agent; none when they cannot be read (with comments, or broken): they are left alone.
fn json_at(file: &Path) -> Option<Value> {
    if !file.exists() {
        return Some(Value::Object(serde_json::Map::new()));
    }
    serde_json::from_str(&fs::read_to_string(file).ok()?).ok()
}
fn user_dir() -> PathBuf {
    crate::projects::settings::user_dir()
}
fn dir_of(variable: &str, otherwise: &str) -> PathBuf {
    let own = system::var(variable).filter(|d| !d.is_empty());
    own.map_or_else(|| user_dir().join(otherwise), PathBuf::from)
}
fn opencode_file() -> PathBuf {
    let dir = dir_of("XDG_CONFIG_HOME", ".config").join("opencode");
    let known = ["opencode.json", "opencode.jsonc", "config.json"].map(|f| dir.join(f));
    known
        .iter()
        .find(|f| f.exists())
        .cloned()
        .unwrap_or_else(|| dir.join("opencode.json"))
}

impl Agent {
    pub fn is_here(&self) -> bool {
        system::has_program(self.bin)
    }

    /// What its settings say of a server, as written; the outer none when they cannot be read.
    fn entry(&self, name: &str) -> Option<Option<String>> {
        let json = |file: PathBuf, paths: &[&[&str]]| {
            let v = json_at(&file)?;
            let at = |path: &&[&str]| path.iter().chain([&name]).try_fold(&v, |v, k| v.get(k));
            Some(paths.iter().find_map(at).map(Value::to_string))
        };
        let servers = |file| json(file, &[&["mcpServers"]]);
        match self.id {
            "claude-code" => servers(user_dir().join(".claude.json")),
            "codex" => {
                let text = disk::text(&dir_of("CODEX_HOME", ".codex").join("config.toml"));
                let heads = [format!("[mcp_servers.{name}]"), format!("[mcp_servers.\"{name}\"]")];
                let mut lines = text.lines().skip_while(|l| !heads.iter().any(|h| l.trim() == h));
                let head = lines.next();
                let rest = lines.take_while(|l| !l.trim_start().starts_with('['));
                Some(head.map(|_| rest.collect::<Vec<_>>().join("\n")))
            }
            "gemini" => servers(user_dir().join(".gemini").join("settings.json")),
            "opencode" => json(opencode_file(), &[&["mcp", "servers"], &["mcp"]]),
            _ => servers(user_dir().join(".gemini").join("config").join("mcp_config.json")),
        }
    }

    /// The ones of Forge it has; none when its settings cannot be read.
    fn servers(&self) -> Option<Vec<&'static str>> {
        let mut has = Vec::new();
        for name in NAMES {
            if self.entry(name)?.is_some() {
                has.push(name);
            }
        }
        Some(has)
    }
    /// The one of this side: an agent that Forge opens is told to use it, and the other has other data.
    pub fn server(&self) -> Option<&'static str> {
        let own = self.entry(sides::own_name()).flatten().map(|_| sides::own_name());
        own.or_else(|| {
            let main = self.entry(sides::MAIN).flatten()?;
            // inside WSL a program of Windows is the other side's
            (cfg!(windows) || !main.contains("forge-core.exe")).then_some(sides::MAIN)
        })
    }
    /// Whether it reaches the Forge of this side; none when its settings cannot be read.
    pub fn registered(&self) -> Option<bool> {
        self.servers().map(|_| self.server().is_some())
    }

    fn add_args(&self, server: &Server) -> Vec<String> {
        let (scope, flag, name_first): (&[&str], _, _) = match self.id {
            "claude-code" => (&["-s", "user"], "-e", true),
            "codex" => (&[], "--env", true),
            "gemini" => (&["-s", "user"], "-e", false),
            "opencode" => (&["--global"], "--env", false),
            _ => (&[], "--env", false),
        };
        let mut args: Vec<String> = ["mcp", "add"].iter().chain(scope).map(|s| s.to_string()).collect();
        let env = server.env.iter().flat_map(|e| [flag.to_string(), e.clone()]);
        if name_first {
            args.push(server.name.into());
            args.extend(env);
        } else {
            args.extend(env);
            args.push(server.name.into());
        }
        if self.id != "gemini" {
            args.push("--".into());
        }
        args.extend(server.command.iter().cloned());
        args
    }

    fn remove(&self, name: &str) -> std::result::Result<(), String> {
        if self.id == "opencode" {
            return remove_from_opencode(name); // its program has no command for it
        }
        let scope: &[&str] = if matches!(self.id, "claude-code" | "gemini") {
            &["-s", "user"]
        } else {
            &[]
        };
        let mut args = vec!["mcp", "remove"];
        args.extend(scope);
        args.push(name);
        run(self.bin, &args)
    }
}

fn remove_from_opencode(name: &str) -> std::result::Result<(), String> {
    let file = opencode_file();
    let mut v = json_at(&file).ok_or_else(|| format!("could not read {}", file.display()))?;
    if let Some(mcp) = v.get_mut("mcp").and_then(Value::as_object_mut) {
        mcp.shift_remove(name);
        if let Some(servers) = mcp.get_mut("servers").and_then(Value::as_object_mut) {
            servers.shift_remove(name);
        }
    }
    let text = serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?;
    fs::write(&file, format!("{text}\n")).map_err(|e| e.to_string())
}

/// What it said first is why it failed.
fn run(bin: &str, args: &[&str]) -> std::result::Result<(), String> {
    let options = system::Options {
        timeout: Some(Duration::from_secs(60)),
        ..Default::default()
    };
    let ran = system::run(bin, args, &options);
    if ran.ok {
        return Ok(());
    }
    let said = format!("{}\n{}", ran.out, ran.why);
    let line = said.lines().map(str::trim).find(|l| !l.is_empty());
    Err(line.unwrap_or_default().into())
}

#[derive(Debug, Clone)]
struct Server {
    name: &'static str,
    command: Vec<String>,
    /// `NAME=value`.
    env: Vec<String>,
}
fn server(engine: Option<&Path>) -> Server {
    let (own, args) = turn::mcp_server();
    let program = engine.map_or(own, Path::to_path_buf);
    let mut command = vec![program.to_string_lossy().into_owned()];
    command.extend(args);
    let set = |name: &str| system::var(name).filter(|h| !h.is_empty());
    let home = set("FORGE_HOME").and_then(|h| std::path::absolute(h).ok());
    let home = home.map(|h| format!("FORGE_HOME={}", h.display()));
    let file = set("FORGE_DATA_FILE").map(|v| format!("FORGE_DATA_FILE={v}")); // from `forge-dev`
    let live = set("FORGE_LIVE").map(|v| format!("FORGE_LIVE={v}")); // from `forge-dev --live`
    Server {
        name: sides::MAIN,
        command,
        env: home.into_iter().chain(file).chain(live).collect(),
    }
}

/// How it went with one agent.
#[derive(Debug, Clone, Serialize)]
pub struct Outcome {
    pub agent: &'static str,
    pub name: &'static str,
    pub found: bool,
    pub registered: Option<bool>,
    /// The names of its servers of Forge: two on a computer with Forge in Windows and in WSL.
    pub servers: Vec<&'static str>,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// What to do by hand.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual: Option<String>,
}
impl Outcome {
    fn of(a: &Agent) -> Self {
        let found = a.is_here();
        Self {
            agent: a.id,
            name: a.program_name,
            found,
            registered: if found { a.registered() } else { Some(false) },
            servers: a.servers().filter(|_| found).unwrap_or_default(),
            ok: true,
            message: None,
            manual: None,
        }
    }
    fn failed(self, message: String, otherwise: &str) -> Self {
        let message = if message.is_empty() { otherwise.into() } else { message };
        Self {
            ok: false,
            message: Some(message),
            ..self
        }
    }
}

pub fn status() -> Vec<Outcome> {
    AGENTS.iter().map(Outcome::of).collect()
}

/// The ones asked for, by id; an id Forge does not know is refused before anything is changed.
fn chosen(only: Option<&[String]>) -> Result<Vec<&'static Agent>> {
    let Some(only) = only else {
        return Ok(AGENTS.iter().collect());
    };
    let one = |id: &String| {
        let known = || AGENTS.iter().map(|a| a.id).collect::<Vec<_>>().join(", ");
        find(id).map_or_else(|| invalid(format!("no agent \"{id}\"; known: {}", known())), Ok)
    };
    only.iter().map(one).collect()
}

/// Registers this Forge, in place of an older registration (another path, another home), and the one of the other side.
pub fn install(only: Option<&[String]>) -> Result<Vec<Outcome>> {
    register(&server(None), &chosen(only)?)
}
/// With another engine than this one.
pub fn install_as(engine: &Path, only: Option<&[String]>) -> Result<Vec<Outcome>> {
    register(&server(Some(engine)), &chosen(only)?)
}
/// Only in the agents that have Forge: a second one came to this computer, or left it. `missing`: only those without one
/// of the two, and only to give it to them.
pub fn refresh(engine: Option<&Path>, missing: bool) -> Result<Vec<Outcome>> {
    if !sides::may_have_two() {
        return Ok(Vec::new());
    }
    let have = |a: &&'static Agent| {
        let servers = a.servers().unwrap_or_default().len();
        a.is_here() && servers > 0 && !(missing && servers == 2)
    };
    let have: Vec<_> = AGENTS.iter().filter(have).collect();
    if have.is_empty() {
        return Ok(Vec::new());
    }
    let own = server(engine);
    if missing && !matches!(sides::other(Path::new(&own.command[0])), Other::Here(_)) {
        return Ok(Vec::new());
    }
    register(&own, &have)
}

/// What an agent should have: this Forge, and the other when there is one. None: nothing to change.
fn wanted(a: &Agent, own: &Server, other: &Other) -> Option<Vec<Server>> {
    let has = a.servers().unwrap_or_default();
    match other {
        Other::Here(command) => {
            let mut mine = own.clone();
            mine.name = sides::own_name();
            mine.command
                .extend(["--on", if cfg!(windows) { "windows" } else { "wsl" }].map(String::from));
            let theirs = Server {
                name: sides::other_name(),
                command: command.clone(),
                env: Vec::new(),
            };
            let mut both = vec![mine, theirs];
            both.sort_by_key(|s| s.name);
            Some(both)
        }
        Other::Unsure if has.len() == 2 => None,
        // the user's own registration of the other side is not touched by a Forge that is alone, as when it is developed
        Other::None | Other::Unsure => {
            let name = a.server().unwrap_or(if has.contains(&sides::MAIN) {
                sides::WSL
            } else {
                sides::MAIN
            });
            Some(vec![Server { name, ..own.clone() }])
        }
    }
}

fn register(own: &Server, agents: &[&'static Agent]) -> Result<Vec<Outcome>> {
    let other = sides::other(Path::new(&own.command[0]));
    // the other side is known to be gone: its name is not left behind
    let gone = other == Other::None && own.env.is_empty() && crate::update::is_installed();
    let one = |a: &&'static Agent| {
        let before = Outcome::of(a);
        if !before.found {
            return before;
        }
        let wanted = if gone {
            Some(vec![own.clone()])
        } else {
            wanted(a, own, &other)
        };
        let Some(wanted) = wanted else { return before };
        for name in &before.servers {
            if gone || wanted.iter().any(|s| s.name == *name) {
                let _ = a.remove(name);
            }
        }
        let mut failed = None;
        for server in &wanted {
            let args = a.add_args(server);
            let done = run(a.bin, &args.iter().map(String::as_str).collect::<Vec<_>>());
            let is_there = a.entry(server.name).is_none_or(|e| e.is_some());
            if done.is_err() || !is_there {
                failed.get_or_insert((done.err().unwrap_or_default(), server));
            }
        }
        let now = Outcome::of(a);
        let Some((why, server)) = failed else { return now };
        let env = if server.env.is_empty() {
            String::new()
        } else {
            format!(" with the environment {}", server.env.join(" "))
        };
        let manual = format!(
            "add a stdio MCP server named \"{}\" to {} that runs: {}{env}",
            server.name,
            a.program_name,
            server.command.join(" ")
        );
        Outcome {
            manual: Some(manual),
            ..now.failed(why, "registration failed")
        }
    };
    Ok(agents.iter().map(one).collect())
}

pub fn uninstall(only: Option<&[String]>) -> Result<Vec<Outcome>> {
    let one = |a: &'static Agent| {
        let before = Outcome::of(a);
        if !before.found || before.servers.is_empty() {
            return before;
        }
        let done: Vec<_> = before.servers.iter().map(|name| a.remove(name)).collect();
        let now = Outcome::of(a);
        if now.servers.is_empty() && now.registered == Some(false) {
            return now;
        }
        let why = done.into_iter().find_map(std::result::Result::err);
        now.failed(why.unwrap_or_default(), "removal failed")
    };
    Ok(chosen(only)?.into_iter().map(one).collect())
}

/// The agent last opened on a project, while it is still installed.
pub fn last_for(home: &Path, project: &str) -> Option<&'static Agent> {
    let machine = config::read(&config::machine_file(home));
    find(machine["intents"]["agents"][project].as_str()?).filter(|a| a.is_here())
}
