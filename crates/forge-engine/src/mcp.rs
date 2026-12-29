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

use crate::{config, disk, error::*, flow::turn, re, system};

pub const SERVER: &str = "forge";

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
fn has(v: &Value, path: &[&str]) -> bool {
    path.iter().try_fold(v, |v, k| v.get(k)).is_some()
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

    /// Whether it has Forge's server; none when its settings cannot be read.
    pub fn registered(&self) -> Option<bool> {
        let servers = |file: PathBuf| Some(has(&json_at(&file)?, &["mcpServers", SERVER]));
        match self.id {
            "claude-code" => servers(user_dir().join(".claude.json")),
            "codex" => {
                let text = disk::text(&dir_of("CODEX_HOME", ".codex").join("config.toml"));
                Some(re!(r#"(?m)^\[mcp_servers\.(forge|"forge")\]"#).is_match(&text))
            }
            "gemini" => servers(user_dir().join(".gemini").join("settings.json")),
            "opencode" => {
                let v = json_at(&opencode_file())?;
                Some(has(&v, &["mcp", "servers", SERVER]) || has(&v, &["mcp", SERVER]))
            }
            _ => servers(user_dir().join(".gemini").join("config").join("mcp_config.json")),
        }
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
            args.push(SERVER.into());
            args.extend(env);
        } else {
            args.extend(env);
            args.push(SERVER.into());
        }
        if self.id != "gemini" {
            args.push("--".into());
        }
        args.extend(server.command.iter().cloned());
        args
    }

    fn remove(&self) -> std::result::Result<(), String> {
        if self.id == "opencode" {
            return remove_from_opencode(); // its program has no command for it
        }
        let scope: &[&str] = if matches!(self.id, "claude-code" | "gemini") {
            &["-s", "user"]
        } else {
            &[]
        };
        let mut args = vec!["mcp", "remove"];
        args.extend(scope);
        args.push(SERVER);
        run(self.bin, &args)
    }
}

fn remove_from_opencode() -> std::result::Result<(), String> {
    let file = opencode_file();
    let mut v = json_at(&file).ok_or_else(|| format!("could not read {}", file.display()))?;
    if let Some(mcp) = v.get_mut("mcp").and_then(Value::as_object_mut) {
        mcp.shift_remove(SERVER);
        if let Some(servers) = mcp.get_mut("servers").and_then(Value::as_object_mut) {
            servers.shift_remove(SERVER);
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

struct Server {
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

/// Registers this Forge, in place of an older registration (another path, another home).
pub fn install(only: Option<&[String]>) -> Result<Vec<Outcome>> {
    register(server(None), only)
}
/// With another engine than this one.
pub fn install_as(engine: &Path, only: Option<&[String]>) -> Result<Vec<Outcome>> {
    register(server(Some(engine)), only)
}
fn register(server: Server, only: Option<&[String]>) -> Result<Vec<Outcome>> {
    let one = |a: &'static Agent| {
        let before = Outcome::of(a);
        if !before.found {
            return before;
        }
        if before.registered == Some(true) {
            let _ = a.remove();
        }
        let args = a.add_args(&server);
        let done = run(a.bin, &args.iter().map(String::as_str).collect::<Vec<_>>());
        let now = Outcome::of(a);
        match done {
            Ok(()) if now.registered != Some(false) => now,
            done => {
                let env = if server.env.is_empty() {
                    String::new()
                } else {
                    format!(" with the environment {}", server.env.join(" "))
                };
                let manual = format!(
                    "add a stdio MCP server named \"{SERVER}\" to {} that runs: {}{env}",
                    a.program_name,
                    server.command.join(" ")
                );
                Outcome {
                    manual: Some(manual),
                    ..now.failed(done.err().unwrap_or_default(), "registration failed")
                }
            }
        }
    };
    Ok(chosen(only)?.into_iter().map(one).collect())
}

pub fn uninstall(only: Option<&[String]>) -> Result<Vec<Outcome>> {
    let one = |a: &'static Agent| {
        let before = Outcome::of(a);
        if !before.found || before.registered != Some(true) {
            return before;
        }
        let done = a.remove();
        let now = Outcome::of(a);
        match done {
            Ok(()) if now.registered == Some(false) => now,
            done => now.failed(done.err().unwrap_or_default(), "removal failed"),
        }
    };
    Ok(chosen(only)?.into_iter().map(one).collect())
}

/// The agent last opened on a project, while it is still installed.
pub fn last_for(home: &Path, project: &str) -> Option<&'static Agent> {
    let machine = config::read(&config::machine_file(home));
    find(machine["intents"]["agents"][project].as_str()?).filter(|a| a.is_here())
}
