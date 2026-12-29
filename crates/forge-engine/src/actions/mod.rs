//! Every action of Forge, defined once: the app, the terminal and the agents only reach the engine through this list, so
//! none of them can do what another cannot. An action says how each entry reaches it; the ones an entry does not have say
//! why, and a test refuses one that says nothing.

mod ai;
mod areas;
mod files;
mod flow;
mod home;
mod intents;
mod machines;
mod notes;
mod preferences;
mod projects;
pub mod schema;
mod tasks;
pub mod tools;
mod upkeep;

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
};

use serde_json::{Value, json};

use self::schema::{Field, Kind};
use crate::{
    data,
    error::{Result, invalid, not_found},
    maker,
    projects::{areas as area, project},
    system,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    Read,
    Write,
    /// Takes something away; it goes to the trash, and another action brings it back.
    Delete,
    /// Takes long (an agent, the network, a conversation): it waits for its turn only around each change it makes.
    Work,
}

/// Whose turn it is on the home's files. Entries call at the same time, and a change reads before it writes: two tasks
/// with the same title, created together, must not end up in one file.
static TURN: RwLock<()> = RwLock::new(());

pub fn reading() -> RwLockReadGuard<'static, ()> {
    TURN.read().unwrap_or_else(PoisonError::into_inner)
}
pub fn writing() -> RwLockWriteGuard<'static, ()> {
    TURN.write().unwrap_or_else(PoisonError::into_inner)
}

/// How an entry reaches an action.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// Made from the definition, with this name; for the terminal, the action's id.
    As(&'static str),
    /// One written for that entry does it too: its name.
    By(&'static str),
    /// It does not have it: why.
    Not(&'static str),
    Unsaid,
}

type Run = fn(&Context) -> Result<Value>;

pub struct Action {
    /// `task.create`: in the terminal, `forge task create`.
    pub id: &'static str,
    pub title: &'static str,
    /// For who chooses it from a list: what it does, and when it is the wrong one.
    pub about: &'static str,
    pub effect: Effect,
    pub input: &'static [Field],
    /// The app's name for what it answers.
    pub gives: &'static str,
    pub app: Reach,
    pub tool: Reach,
    pub command: Reach,
    run: Run,
}

macro_rules! effects {
    ($($name:ident $effect:ident),*) => { $(
        const fn $name(id: &'static str, title: &'static str, about: &'static str, input: &'static [Field], run: Run) -> Self {
            Self {
                id, title, about, input, run,
                effect: Effect::$effect,
                gives: "unknown",
                app: Reach::As(id),
                tool: Reach::Unsaid,
                command: Reach::As(id),
            }
        }
    )* };
}

impl Action {
    effects!(read Read, write Write, delete Delete, work Work);

    const fn gives(mut self, ts: &'static str) -> Self {
        self.gives = ts;
        self
    }
    const fn tool(mut self, name: &'static str) -> Self {
        self.tool = Reach::As(name);
        self
    }
    const fn by_tool(mut self, name: &'static str) -> Self {
        self.tool = Reach::By(name);
        self
    }
    const fn no_tool(mut self, why: &'static str) -> Self {
        self.tool = Reach::Not(why);
        self
    }
    const fn no_app(mut self, why: &'static str) -> Self {
        self.app = Reach::Not(why);
        self
    }
    const fn by_command(mut self, name: &'static str) -> Self {
        self.command = Reach::By(name);
        self
    }
    const fn no_command(mut self, why: &'static str) -> Self {
        self.command = Reach::Not(why);
        self
    }
}

/// Runs in its turn, as whoever asked and with their environment.
fn in_turn(effect: Effect, watches: bool, mut context: Context, input: &'static [Field], run: Run) -> Result<Value> {
    let (env, agent) = (context.env.clone(), context.agent.clone());
    let _call = (effect != Effect::Read && !watches).then(|| data::Call::begin(&context.home));
    system::with_env(env, || {
        maker::as_agent(agent.as_deref(), || {
            let _turns = match effect {
                Effect::Read => (Some(reading()), None),
                Effect::Write | Effect::Delete => (None, Some(writing())),
                Effect::Work => (None, None),
            };
            data::can_act(&context.home, effect == Effect::Read)?; // after its turn came
            prepare(&mut context, input)?;
            run(&context)
        })
    })
}

/// What it needs is there, and a project is an id from here on.
fn prepare(c: &mut Context, input: &[Field]) -> Result<()> {
    if !c.input.is_object() {
        c.input = json!({});
    }
    for f in input {
        let v = &c.input[f.name];
        if f.required && (v.is_null() && !f.nullable || c.input.get(f.name).is_none()) {
            return invalid(format!("{} is required", schema::cased(f.name, '_')));
        }
        if matches!(f.kind, Kind::Scope) && c.input.get(f.name).is_some() {
            let id = scope_of(&c.home, v)?;
            c.input[f.name] = json!(id);
        }
    }
    Ok(())
}

/// A project's id, its name (ignoring case), or one of the scopes without a project.
fn scope_of(home: &Path, given: &Value) -> Result<String> {
    let Some(r) = given.as_str().map(str::trim).filter(|r| !r.is_empty()) else {
        return invalid("project is required");
    };
    if area::is_loose(r) {
        let loose = area::loose_ids(home);
        if loose.iter().any(|l| l == r) {
            return Ok(r.into());
        }
        return not_found(format!("no loose scope \"{r}\"; known: {}", loose.join(", ")));
    }
    if project::existing(home, r).is_ok() {
        return Ok(r.into());
    }
    let all = project::list(home)?;
    let mut named = all
        .iter()
        .filter(|p| p.pulse.name.as_deref().unwrap_or_default().to_lowercase() == r.to_lowercase());
    match (named.next(), named.next()) {
        (Some(p), None) => Ok(p.id.clone()),
        _ => {
            let known: Vec<&str> = all.iter().map(|p| p.id.as_str()).collect();
            not_found(format!("no project \"{r}\"; known: {}", known.join(", ")))
        }
    }
}

/// Says whether two builds have the same actions, whatever their version: the app's screens are made for one catalogue.
pub fn fingerprint() -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64; // FNV-1a: the same in every system
    for a in all() {
        let line = format!("{}|{}|{}\n", a.id, schema::typescript(a.input), a.gives);
        for b in line.bytes() {
            hash = (hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("{hash:016x}")
}

/// Every action as the terminal needs it: `forge` keeps no list of its own. `command` is null when it has its own way to
/// do it (`by`) or none (`not`). `file` is one whose answer is a file.
fn commands() -> Value {
    // what is said to an agent names the tools; here they are commands
    let mut tools: BTreeMap<&str, String> = BTreeMap::new();
    for a in all() {
        if let (Reach::As(tool) | Reach::By(tool), Reach::As(command)) = (a.tool, a.command) {
            let command = format!("forge {}", command.replace('.', " "));
            tools.entry(tool).or_insert(command);
        }
    }
    // a name of one word, like "overview", is also a common word: it stays
    tools.retain(|name, _| name.contains('_'));
    let said = |text: &str| -> String {
        text.split_inclusive(|c: char| !c.is_ascii_lowercase() && c != '_')
            .map(|word| {
                let name = word.trim_end_matches(|c: char| !c.is_ascii_lowercase() && c != '_');
                tools
                    .get(name)
                    .map_or_else(|| word.to_string(), |c| word.replacen(name, c, 1))
            })
            .collect()
    };
    all()
        .map(|a| {
            let (command, by, not) = match a.command {
                Reach::As(name) => (Some(name), None, None),
                Reach::By(name) => (None, Some(name), None),
                Reach::Not(why) => (None, None, Some(why)),
                Reach::Unsaid => (None, None, None),
            };
            let effect = match a.effect {
                Effect::Read => "read",
                Effect::Write => "write",
                Effect::Delete => "delete",
                Effect::Work => "work",
            };
            let mut input = schema::flags(a.input);
            say_all(&mut input, &said);
            json!({
                "id": a.id, "title": a.title, "about": said(a.about), "effect": effect, "input": input,
                "command": command, "by": by, "not": not, "file": a.gives == "Served",
            })
        })
        .collect()
}

/// The same change in what every field says, the ones inside others too.
fn say_all(v: &mut Value, said: &dyn Fn(&str) -> String) {
    match v {
        Value::Object(all) => {
            for (key, v) in all {
                match v {
                    Value::String(text) if key == "about" => *text = said(text),
                    v => say_all(v, said),
                }
            }
        }
        Value::Array(all) => all.iter_mut().for_each(|v| say_all(v, said)),
        _ => {}
    }
}

/// Runs an action, one of the agents' tools (`tool:<name>`), or `commands`, the list for the terminal.
pub fn call(id: &str, context: Context) -> Result<Value> {
    if id == "commands" {
        return Ok(commands());
    }
    if let Some(name) = id.strip_prefix("summary-tool:") {
        let _turn = reading();
        let mut context = context;
        prepare(&mut context, ai::SUMMARY_INPUT)?;
        return ai::summary_read(&context, name);
    }
    if let Some(name) = id.strip_prefix("tool:") {
        return tools::call(name, context);
    }
    match find(id) {
        Some(a) => in_turn(a.effect, only_watches(a.id), context, a.input, a.run),
        None => not_found(format!("no action \"{id}\"")),
    }
}

/// One call of an action, and the way back to whoever made it.
pub struct Context {
    pub home: PathBuf,
    pub input: Value,
    /// Where the entry was started: `forge` in a terminal works on that folder.
    pub cwd: Option<PathBuf>,
    /// The entry's environment: the programs it runs are found, and signed in, as in the user's own terminal.
    pub env: Arc<BTreeMap<String, String>>,
    /// The agent that asks, by the name it gave when it connected; none: the user.
    pub agent: Option<String>,
    /// How it came in: `app`, `forge` in a terminal, `mcp`.
    pub entry: String,
    pub link: Link,
}

impl Context {
    /// A text of the input; empty when it is not there.
    fn text(&self, name: &str) -> &str {
        self.input[name].as_str().unwrap_or_default()
    }
    fn project(&self) -> &str {
        self.text("project")
    }
    fn flag(&self, name: &str) -> bool {
        self.input[name].as_bool().unwrap_or(false)
    }
    /// A number of items: at least one, at most `max`.
    fn count(&self, name: &str, default: usize, max: usize) -> usize {
        self.input[name]
            .as_f64()
            .map_or(default, |n| n.max(1.0) as usize)
            .min(max)
    }
    fn has(&self, name: &str) -> bool {
        self.input.get(name).is_some()
    }
}

pub enum Out {
    Event(Value),
    Bytes(Vec<u8>),
}

/// What goes back and forth while an action runs.
pub struct Link {
    out: Box<dyn Fn(Out) + Send + Sync>,
    bytes: Mutex<mpsc::Receiver<Vec<u8>>>,
    canceled: Arc<AtomicBool>,
}

impl Link {
    pub fn new(
        out: impl Fn(Out) + Send + Sync + 'static,
        bytes: mpsc::Receiver<Vec<u8>>,
        canceled: Arc<AtomicBool>,
    ) -> Self {
        Self {
            out: Box::new(out),
            bytes: Mutex::new(bytes),
            canceled,
        }
    }
    /// For an action that only answers.
    pub fn none() -> Self {
        Self::new(|_| {}, mpsc::channel().1, Arc::default())
    }
    pub fn event(&self, value: Value) {
        (self.out)(Out::Event(value));
    }
    pub fn bytes(&self, data: Vec<u8>) {
        (self.out)(Out::Bytes(data));
    }
    /// What the entry sent; none when it will send no more (it says so with an empty piece).
    pub fn receive(&self) -> Option<Vec<u8>> {
        self.bytes.lock().ok()?.recv().ok().filter(|b| !b.is_empty())
    }
    /// Nobody waits for this call any more.
    pub fn is_canceled(&self) -> bool {
        self.canceled.load(Ordering::Relaxed)
    }
}

pub fn all() -> impl Iterator<Item = &'static Action> {
    [
        home::ACTIONS,
        projects::ACTIONS,
        areas::ACTIONS,
        tasks::ACTIONS,
        notes::ACTIONS,
        files::ACTIONS,
        intents::ACTIONS,
        flow::ACTIONS,
        preferences::ACTIONS,
        ai::ACTIONS,
        machines::ACTIONS,
        upkeep::ACTIONS,
    ]
    .into_iter()
    .flatten()
}

pub fn find(id: &str) -> Option<&'static Action> {
    all().find(|a| a.id == id)
}

/// It only tells what happens, for as long as someone wants to know: not work that has to end before the engine leaves.
pub fn only_watches(id: &str) -> bool {
    id.ends_with(".watch")
}
