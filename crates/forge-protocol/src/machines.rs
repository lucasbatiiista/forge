//! The computers whose Forge can be used from this one, and which system "this computer" is: on Windows, Forge may work
//! inside WSL while the app stays on Windows. The list is of this computer, beside the file that says where the data is:
//! it does not sync, it stays when the data goes, and it can be read when no engine answers. So its actions run in the
//! entry, never in an engine (`act`). Nothing secret is in it: ssh does the login.

use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs, io,
    path::PathBuf,
    process::Stdio,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::timeout;

use crate::{
    VERSION,
    client::{Client, Cwd, Engine, failure},
    home,
    program::{Program, command},
    wire::Failure,
};

/// The id of the computer the user is at.
pub const HERE: &str = "here";
const AT_UNIX: &str = ".local/bin/forge-core";
/// Without a variable: the shell there may be cmd or PowerShell, and ssh starts in the user's folder.
const AT_WINDOWS: &str = r"AppData\Local\Programs\Forge\forge-core.exe";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum System {
    #[default]
    Unix,
    Windows,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub id: String,
    pub name: String,
    /// How ssh reaches it: a Host of its config, `user@host` or `user@host:port`.
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub system: System,
    /// Another program in place of ssh, which ends in the `forge-core` of the other side.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub via: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct List {
    /// Windows only: the distro of WSL where Forge works on this computer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wsl: Option<String>,
    /// Whether the user already said which system it is.
    pub chosen: bool,
    pub machines: Vec<Machine>,
}

/// `FORGE_MACHINES_FILE` names another, for tests. A build made for development has its own.
pub fn file() -> PathBuf {
    env::var_os("FORGE_MACHINES_FILE")
        .filter(|f| !f.is_empty())
        .map_or_else(
            || {
                let name = if home::is_development() {
                    "machines-dev.json"
                } else {
                    "machines.json"
                };
                home::settings().join(name)
            },
            PathBuf::from,
        )
}

fn wrong(e: impl std::fmt::Display) -> Failure {
    failure("settings", format!("{}: {e}", file().display()))
}
fn invalid<T>(why: impl Into<String>) -> Result<T, Failure> {
    Err(failure("invalid", why))
}

pub fn read() -> Result<List, Failure> {
    match fs::read_to_string(file()) {
        Ok(text) => serde_json::from_str(&text).map_err(wrong),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(List::default()),
        Err(e) => Err(wrong(e)),
    }
}

/// One change at a time, whole or not at all: the app and a terminal may do it together.
fn change<T>(make: impl FnOnce(&mut List) -> Result<T, Failure>) -> Result<T, Failure> {
    let file = file();
    fs::create_dir_all(file.parent().unwrap_or(&file)).map_err(wrong)?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(file.with_extension("lock"))
        .map_err(wrong)?;
    lock.lock().map_err(wrong)?;
    let mut list = read()?;
    let done = make(&mut list)?;
    let part = file.with_extension("part");
    let text = serde_json::to_string_pretty(&list).map_err(wrong)? + "\n";
    fs::write(&part, text).map_err(wrong)?;
    fs::rename(part, &file).map_err(wrong)?;
    Ok(done)
}

// ---------- how each one is reached ----------

/// Where the engine is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    Home(PathBuf),
    Far(Program),
}

impl Route {
    pub fn is_far(&self) -> bool {
        matches!(self, Self::Far(_))
    }
    /// `env`: this entry's, for an engine of this system. The other side has its own, and what is in this one, keys
    /// included, is not for it.
    pub async fn connect(
        &self,
        entry: &str,
        env: impl FnOnce() -> BTreeMap<String, String>,
    ) -> Result<Client, Failure> {
        match self {
            Self::Home(home) => Client::connect_with(home, entry, env()).await,
            Self::Far(program) => program.connect(entry, BTreeMap::new()).await,
        }
    }
}

fn relay() -> Vec<String> {
    as_here(["relay".into(), "--afar".into()])
}

/// A development build says that it is one, or the Forge there would open the real data.
fn as_here(args: impl IntoIterator<Item = String>) -> Vec<String> {
    let dev = home::is_development().then(|| "--dev".to_string());
    args.into_iter().chain(dev).collect()
}

/// The distro this computer's Forge works in. A home given by the environment is of this system.
pub fn wsl() -> Result<Option<String>, Failure> {
    if !cfg!(windows) || env::var_os("FORGE_HOME").is_some_and(|h| !h.is_empty()) {
        return Ok(None);
    }
    Ok(read()?.wsl)
}

/// A program of the distro, started in the user's folder there. `FORGE_WSL_CORE` names another one: `forge-dev` has the
/// window use the engine being edited.
pub fn in_distro(distro: &str, args: &[String]) -> Vec<String> {
    let mut line = run_in(distro, &[&program_named("FORGE_WSL_CORE", AT_UNIX)]);
    line.extend_from_slice(args);
    line
}
/// What says whether the distro has it, by its exit code: 0 or 1. Another code is WSL's own failure.
pub fn ask_for_core(distro: &str) -> Vec<String> {
    run_in(distro, &["test", "-e", &program_named("FORGE_WSL_CORE", AT_UNIX)])
}
fn run_in(distro: &str, command: &[&str]) -> Vec<String> {
    let program = program_named("FORGE_WSL", "wsl.exe");
    let start = [program.as_str(), "-d", distro, "--cd", "~", "-e"];
    start.iter().chain(command).map(ToString::to_string).collect()
}

fn to_distro(distro: &str) -> Program {
    Program {
        command: in_distro(distro, &relay()),
        afar: true,
        cwd: Cwd::Wsl(distro.into()),
        away: false, // the same screen
        hold: in_distro(distro, &as_here(["hold".into()])),
    }
}

/// One side of this computer, whatever it is set to: the server of an agent stays on the side it was registered for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Side {
    /// Windows, or the only system there is.
    Own,
    /// A distro, from Windows.
    Distro(String),
}
impl Side {
    /// `windows`, `wsl` or `wsl:<distro>`.
    pub fn read(text: &str) -> Result<Self, Failure> {
        let distro = text.strip_prefix("wsl").map(|d| d.trim_start_matches(':'));
        match (text, distro) {
            ("windows", _) if cfg!(windows) => Ok(Self::Own),
            (_, Some(_)) if !cfg!(windows) => Ok(Self::Own), // it is inside it
            (_, Some(d)) if !d.is_empty() => Ok(Self::Distro(d.into())),
            _ => invalid(format!("\"{text}\" is not a side of this computer")),
        }
    }
    pub fn route(&self) -> Result<Route, Failure> {
        match self {
            Self::Own => home::home().map(Route::Home).map_err(|why| failure("home", why)),
            Self::Distro(d) => Ok(Route::Far(to_distro(d))),
        }
    }
    pub fn distro(&self) -> Option<&str> {
        match self {
            Self::Own => None,
            Self::Distro(d) => Some(d),
        }
    }
}

/// The engine of this computer, for every entry.
pub fn usual() -> Result<Route, Failure> {
    match wsl()? {
        Some(distro) => Ok(Route::Far(to_distro(&distro))),
        None => home::home().map(Route::Home).map_err(|why| failure("home", why)),
    }
}

pub fn route(id: &str) -> Result<Route, Failure> {
    if id == HERE {
        return usual();
    }
    let list = read()?;
    let Some(m) = list.machines.iter().find(|m| m.id == id) else {
        return Err(failure("not-found", "this computer is no longer in the list"));
    };
    Ok(Route::Far(Program {
        command: m.command(&relay())?,
        afar: true,
        cwd: Cwd::None,
        away: true,
        hold: Vec::new(),
    }))
}

/// The id of the one with this name, or id, ignoring case.
pub fn find(name: &str) -> Result<String, Failure> {
    let same = |s: &str| s.to_lowercase() == name.trim().to_lowercase();
    if same(HERE) {
        return Ok(HERE.into());
    }
    let list = read()?;
    if let Some(m) = list.machines.iter().find(|m| same(&m.id) || same(&m.name)) {
        return Ok(m.id.clone());
    }
    let known: Vec<&str> = [HERE]
        .into_iter()
        .chain(list.machines.iter().map(|m| m.name.as_str()))
        .collect();
    Err(failure(
        "not-found",
        format!("no computer \"{name}\"; known: {}", known.join(", ")),
    ))
}

impl Machine {
    fn command(&self, args: &[String]) -> Result<Vec<String>, Failure> {
        if !self.via.is_empty() {
            return Ok(self.via.iter().chain(args).cloned().collect());
        }
        let line = match self.system {
            System::Unix => format!("exec ~/{AT_UNIX} {}", args.join(" ")),
            System::Windows => format!("{AT_WINDOWS} {}", args.join(" ")),
        };
        ssh(&self.target, &line)
    }
}

/// What every connection of Forge asks of ssh. It never asks the user anything, opens no other way in or out, and notices
/// a connection that was lost.
const OPTIONS: [&str; 9] = [
    "BatchMode=yes",
    "ConnectTimeout=10",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=3",
    "ClearAllForwardings=yes",
    "ForwardAgent=no",
    "ForwardX11=no",
    "ControlMaster=no",
    "RemoteCommand=none",
];

/// The variable names another one: a second ssh, or what a test puts in its place.
fn program_named(variable: &str, usual: &str) -> String {
    let given = env::var(variable).ok().filter(|s| !s.is_empty());
    given.unwrap_or_else(|| usual.into())
}

fn ssh(target: &str, line: &str) -> Result<Vec<String>, Failure> {
    let (host, port) = address(target)?;
    let mut all = vec![program_named("FORGE_SSH", "ssh"), "-T".into()];
    for o in OPTIONS {
        all.extend(["-o".into(), o.into()]);
    }
    if let Some(port) = port {
        all.extend(["-p".into(), port.to_string()]);
    }
    all.extend(["--".into(), host, line.into()]);
    Ok(all)
}

/// `user@host:port` in parts. Checked each time and not only when it is added: the file can be edited, and ssh would
/// take a name that begins with a dash as an option.
pub fn address(target: &str) -> Result<(String, Option<u16>), Failure> {
    let target = target.trim();
    let target = target.strip_prefix("ssh://").unwrap_or(target).trim_end_matches('/');
    let (user, host) = target.rsplit_once('@').map_or((None, target), |(u, h)| (Some(u), h));
    let (host, port) = match host.strip_prefix('[').and_then(|h| h.split_once(']')) {
        Some((six, rest)) => (six, rest.strip_prefix(':')),
        // more than one colon and no brackets: an address of IPv6, without a port
        None if host.matches(':').count() == 1 => {
            let (h, p) = host.split_once(':').unwrap_or((host, ""));
            (h, Some(p))
        }
        None => (host, None),
    };
    let fine = |s: &str, more: &str| {
        !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || more.contains(c))
    };
    let port = match port {
        None => None,
        Some(p) => match p.parse::<u16>() {
            Ok(p) if p > 0 => Some(p),
            _ => return invalid(format!("\"{p}\" is not a port")),
        },
    };
    if !fine(host, "._-:%") || !user.is_none_or(|u| fine(u, "._-\\+")) {
        return invalid("it is written as user@computer, user@computer:port, or a Host of ~/.ssh/config");
    }
    Ok((user.map_or_else(|| host.into(), |u| format!("{u}@{host}")), port))
}

/// For the user to run once, when it needs a password, a code, or to trust the computer.
pub fn login_command(target: &str) -> Result<Vec<String>, Failure> {
    let (host, port) = address(target)?;
    let mut all = vec!["ssh".to_string()];
    if let Some(p) = port {
        all.extend(["-p".into(), p.to_string()]);
    }
    all.push(host);
    Ok(all)
}

// ---------- what an entry asks ----------

/// What lists the distros, one by line.
pub fn ask_distros() -> [String; 3] {
    [program_named("FORGE_WSL", "wsl.exe"), "-l".into(), "-q".into()]
}
pub fn distros_in(said: &str) -> Vec<String> {
    // it is UTF-16 unless told otherwise, and what is not looks the same once the zeros are gone
    said.replace('\0', "")
        .lines()
        .map(|l| l.trim().trim_start_matches('\u{feff}').to_string())
        .filter(|l| !l.is_empty() && !l.starts_with("docker-desktop"))
        .collect()
}

/// The distros of WSL on this Windows, without those of a program (Docker's).
pub async fn distros() -> Vec<String> {
    if !cfg!(windows) {
        return Vec::new();
    }
    let Ok(mut ask) = command(&ask_distros()) else {
        return Vec::new();
    };
    ask.stdin(Stdio::null()).stderr(Stdio::null());
    let Ok(Ok(said)) = timeout(Duration::from_secs(10), ask.output()).await else {
        return Vec::new();
    };
    if !said.status.success() {
        return Vec::new();
    }
    let wide: Vec<u16> = said
        .stdout
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    distros_in(&String::from_utf16_lossy(&wide))
}

/// Whether Forge already has data on this side: then nothing is asked at the start.
fn has_data() -> bool {
    home::chosen().is_ok_and(|h| h.join("local").is_dir() || h.join("config.toml").is_file())
}

/// Nothing says yet where Forge works on this computer, and nothing would be hidden by asking.
pub fn is_first_time() -> Result<bool, Failure> {
    Ok(cfg!(windows) && env::var_os("FORGE_HOME").is_none() && !read()?.chosen && !has_data())
}

async fn listed() -> Result<Value, Failure> {
    let list = read()?;
    let distros = distros().await;
    Ok(json!({
        "here": {
            "name": gethostname::gethostname().to_string_lossy(),
            "system": env::consts::OS,
            "wsl": wsl()?,
            "distros": distros,
            "chosen": list.chosen || has_data(),
        },
        "machines": list.machines.iter().map(told).collect::<Vec<_>>(),
    }))
}

fn told(m: &Machine) -> Value {
    let login = login_command(&m.target).map(|c| c.join(" ")).ok();
    json!({
        "id": m.id, "name": m.name, "target": if m.via.is_empty() { m.target.clone() } else { m.via.join(" ") },
        "system": m.system, "login": login.filter(|_| m.via.is_empty()),
    })
}

/// Which system it is: Windows does not know `uname`, except through a shell that says so.
async fn system_of(target: &str) -> Result<System, Failure> {
    let line = ssh(target, "uname -s")?;
    let mut ask = command(&line)?;
    ask.stdin(Stdio::null());
    let said = timeout(Duration::from_secs(30), ask.output())
        .await
        .map_err(|_| failure("unreachable", "it did not answer in time"))?
        .map_err(|e| failure("not-started", format!("{}: {e}", line[0])))?;
    if said.status.code() == Some(255) || said.status.code().is_none() {
        let text = String::from_utf8_lossy(&said.stderr);
        return Err(
            crate::program::why(Some(255), &text).unwrap_or_else(|| failure("unreachable", "it did not answer"))
        );
    }
    let name = String::from_utf8_lossy(&said.stdout).to_lowercase();
    Ok(if ["linux", "darwin", "bsd"].iter().any(|n| name.contains(n)) {
        System::Unix
    } else {
        System::Windows
    })
}

/// An engine of this version answers there.
async fn reached(route: &Route) -> Result<Engine, Failure> {
    let client = route.connect("machines", || env::vars().collect()).await?;
    let engine = client.engine.as_ref().clone();
    match other_version(&engine) {
        Some(why) => Err(why),
        None => Ok(engine),
    }
}
/// The app's screens and an engine of another version do not understand each other.
pub fn other_version(engine: &Engine) -> Option<Failure> {
    (engine.version != VERSION).then(|| {
        failure(
            "other-version",
            format!(
                "Forge is {} there and {VERSION} here: they have to be the same",
                engine.version
            ),
        )
    })
}

/// A name nobody has yet, from what was typed.
fn id_for(name: &str, taken: &BTreeSet<String>) -> String {
    let mut id = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_alphanumeric() {
            id.push(c);
        } else if !id.ends_with('-') && !id.is_empty() {
            id.push('-');
        }
    }
    let base = id.trim_end_matches('-');
    let base = if base.is_empty() { "computer" } else { base }.to_string();
    let free = |i: &String| i != HERE && !taken.contains(i);
    let mut tries = std::iter::once(base.clone()).chain((2..).map(|n| format!("{base}-{n}")));
    tries.find(free).unwrap_or(base)
}

fn good_name(given: &str, list: &List, but: Option<&str>) -> Result<String, Failure> {
    let name = given.trim();
    if name.is_empty() || name.chars().count() > 40 {
        return invalid("a name has 1 to 40 characters");
    }
    let taken = name.to_lowercase() == HERE
        || list
            .machines
            .iter()
            .any(|m| Some(m.id.as_str()) != but && m.name.to_lowercase() == name.to_lowercase());
    if taken {
        return invalid(format!("there is already a computer called \"{name}\""));
    }
    Ok(name.into())
}

fn text<'a>(input: &'a Value, name: &str) -> &'a str {
    input[name].as_str().map(str::trim).unwrap_or_default()
}

/// Every action of the area `machines`, for every entry. `machine`: an id or a name.
pub async fn act(action: &str, input: &Value) -> Result<Value, Failure> {
    match action {
        "machines.list" => listed().await,
        "machines.check" => {
            let route = route(&find(text(input, "machine"))?)?;
            let e = reached(&route).await?;
            Ok(json!({ "version": e.version, "home": e.home }))
        }
        "machines.add" => add(input).await,
        "machines.rename" => {
            let id = find(text(input, "machine"))?;
            change(|list| {
                let name = good_name(text(input, "name"), list, Some(&id))?;
                match list.machines.iter_mut().find(|m| m.id == id) {
                    Some(m) => {
                        m.name = name;
                        Ok(told(m))
                    }
                    None => invalid("the name of this computer is in its own settings"),
                }
            })
        }
        "machines.remove" => {
            let id = find(text(input, "machine"))?;
            change(|list| match list.machines.iter().position(|m| m.id == id) {
                Some(at) => Ok(told(&list.machines.remove(at))),
                None => invalid("this computer cannot be removed"),
            })
        }
        "machines.here" => use_here(input).await,
        _ => Err(failure("not-found", format!("no action \"{action}\""))),
    }
}

async fn add(input: &Value) -> Result<Value, Failure> {
    let via: Vec<String> = input["via"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();
    let target = text(input, "target");
    let (host, _) = if via.is_empty() {
        address(target)?
    } else {
        (via[0].clone(), None)
    };
    let given = text(input, "name");
    let name = if given.is_empty() {
        host.rsplit('@').next().unwrap_or(&host).to_string()
    } else {
        given.to_string()
    };
    let list = read()?;
    good_name(&name, &list, None)?; // said before the wait for the connection
    let system = if via.is_empty() {
        system_of(target).await?
    } else {
        System::Unix
    };
    let mut new = Machine {
        id: String::new(),
        name,
        target: if via.is_empty() { target.into() } else { String::new() },
        system,
        via,
    };
    // one that answers without Forge is kept only if the user wants: they may install it afterwards
    if input["unchecked"] != true {
        reached(&Route::Far(Program {
            command: new.command(&relay())?,
            afar: true,
            cwd: Cwd::None,
            away: true,
            hold: Vec::new(),
        }))
        .await?;
    }
    change(|list| {
        new.name = good_name(&new.name, list, None)?;
        new.id = id_for(&new.name, &list.machines.iter().map(|m| m.id.clone()).collect());
        list.machines.push(new.clone());
        Ok(told(&new))
    })
}

/// Windows itself (`wsl` null), or one of its distros. The data of each side is its own: nothing moves.
async fn use_here(input: &Value) -> Result<Value, Failure> {
    if !cfg!(windows) {
        return invalid("only a computer with Windows has WSL to choose");
    }
    let wanted = Some(text(input, "wsl")).filter(|d| !d.is_empty()).map(String::from);
    if let Some(distro) = &wanted {
        if !distros().await.contains(distro) {
            return Err(failure("no-distro", format!("WSL has no distro called \"{distro}\"")));
        }
        reached(&Route::Far(to_distro(distro))).await?;
    }
    change(|list| {
        list.wsl.clone_from(&wanted);
        list.chosen = true;
        Ok(())
    })?;
    if let Some(distro) = &wanted {
        complete_agents(distro);
    }
    listed().await
}

/// The agents of both sides that have Forge get the server of the other, when it came after they were set up. On its own:
/// the switch does not wait for it, and each engine leaves alone the agents that have both or none.
fn complete_agents(distro: &str) {
    let words = ["mcp", "refresh", "--missing"].map(String::from);
    let here = [
        &[crate::client::engine_program().to_string_lossy().into_owned()],
        &words[..],
    ]
    .concat();
    let there = in_distro(distro, &[&words[..], &["--afar".into()]].concat());
    for line in [here, there] {
        if let Ok(mut c) = command(&line) {
            c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            let _ = c.kill_on_drop(false).spawn();
        }
    }
}

/// `--afar`: neither ssh nor `wsl.exe` gives a program what the user's shell sets there, the PATH of the agents included.
fn from_afar(args: &[String]) -> Vec<String> {
    as_here(args.iter().cloned().chain(["--afar".into()]))
}

/// `continue` and other programs that take the terminal: inside WSL when Forge works there, in the same folder.
pub fn taken_to_wsl(args: &[String]) -> Result<Option<Vec<String>>, Failure> {
    let Some(distro) = wsl()? else { return Ok(None) };
    let cwd = env::current_dir().ok();
    let cwd = cwd.and_then(|c| crate::client::in_wsl(&c.to_string_lossy(), &distro));
    // said to the program and not to `wsl.exe`, which starts in the user's folder, where the program is
    let folder = cwd.into_iter().flat_map(|c| ["--cwd".into(), c]);
    let args: Vec<String> = from_afar(args).into_iter().chain(folder).collect();
    Ok(Some(in_distro(&distro, &args)))
}

/// The same on another computer, with this terminal: only ssh has one to give.
pub fn taken(id: &str, args: &[String]) -> Result<Vec<String>, Failure> {
    let list = read()?;
    let Some(m) = list.machines.iter().find(|m| m.id == id && m.via.is_empty()) else {
        return invalid("a terminal is only given through ssh");
    };
    let args: Vec<String> = from_afar(args).iter().map(|a| quoted(a, m.system)).collect();
    let line = match m.system {
        System::Unix => format!("exec ~/{AT_UNIX} {}", args.join(" ")),
        System::Windows => format!("{AT_WINDOWS} {}", args.join(" ")),
    };
    let mut command = login_command(&m.target)?;
    command[0] = program_named("FORGE_SSH", "ssh");
    let host = command.pop().unwrap_or_default();
    command.extend(["-t", "-o", "RemoteCommand=none", "--"].map(String::from));
    command.extend([host, line]);
    Ok(command)
}

/// One word for the shell of the other side.
fn quoted(s: &str, system: System) -> String {
    let plain = |c: char| c.is_alphanumeric() || "-_./:@+,=".contains(c);
    if !s.is_empty() && s.chars().all(plain) {
        return s.into();
    }
    match system {
        System::Unix => format!("'{}'", s.replace('\'', "'\\''")),
        // neither of its shells has a way that both understand for the ones left out
        System::Windows => format!("\"{}\"", s.replace(['"', '%', '$', '`', '\n'], "")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_only_an_address() {
        let of = |t: &str| address(t).ok();
        assert_eq!(of("box"), Some(("box".into(), None)));
        assert_eq!(of("ana@10.0.0.7:2222"), Some(("ana@10.0.0.7".into(), Some(2222))));
        assert_eq!(of("ssh://ana@box/"), Some(("ana@box".into(), None)));
        assert_eq!(of("ana@[fe80::1]:22"), Some(("ana@fe80::1".into(), Some(22))));
        assert_eq!(of(r"CORP\ana@box"), Some((r"CORP\ana@box".into(), None)));
        for bad in [
            "",
            "-oProxyCommand=x",
            "a b",
            "ana@-x",
            "-l@box",
            "box;ls",
            "$(x)",
            "box:0",
            "box:abc",
            "`x`",
        ] {
            assert_eq!(of(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_command_is_for_the_system_that_is_there() {
        let m = |system| Machine {
            id: "box".into(),
            name: "Box".into(),
            target: "ana@box:2222".into(),
            system,
            via: Vec::new(),
        };
        let args = ["relay".to_string(), "--afar".into()];
        let line = m(System::Unix).command(&args).unwrap();
        assert_eq!(
            line[line.len() - 3..],
            ["--", "ana@box", "exec ~/.local/bin/forge-core relay --afar"]
        );
        assert!(line.windows(2).any(|w| w == ["-p", "2222"]) && line.contains(&"BatchMode=yes".into()));
        let line = m(System::Windows).command(&args).unwrap();
        assert_eq!(
            line.last().map(String::as_str),
            Some(r"AppData\Local\Programs\Forge\forge-core.exe relay --afar")
        );
    }

    #[test]
    fn an_id_is_new_and_readable() {
        let taken = BTreeSet::from(["studio".to_string()]);
        assert_eq!(id_for("Máquina da Sala", &taken), "máquina-da-sala");
        assert_eq!(id_for("Studio", &taken), "studio-2");
        assert_eq!(id_for("here", &taken), "here-2");
        assert_eq!(id_for("!!", &taken), "computer");
    }
}
