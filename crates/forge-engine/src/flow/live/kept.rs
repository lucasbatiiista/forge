//! What is kept of the agents of an intent, in `local/agents/<project>/`, which never syncs:
//! - `<intent>.json`: whose conversation it is, its session and how its last turn ended;
//! - `<intent>.jsonl`: the conversation;
//! - `<intent>.agent`: who goes on with the intent.

use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::{intents, turn::NewItem, turn::Usage, types::*};
use crate::{clock, disk, error::*, system, text};

/// Agents clean up old sessions; the next step rebuilds the context anyway.
const RESUME_DAYS: i64 = 20;
/// What a turn that was cut may still have been saving.
const CUT_MS: i64 = 10_000;
const TALK_ITEMS: usize = 20;
const TALK_CHARS: usize = 8_000;

/// `claude-code` works inside Forge, `claude-code:terminal` in a terminal; one that never runs inside has no suffix.
pub const TERMINAL: &str = ":terminal";

/// An intent on this machine.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct At {
    pub home: PathBuf,
    pub project: String,
    /// The name of its folder.
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Saved {
    pub agent: String,
    pub session: Option<String>,
    pub state: LiveState,
    /// None while it never ran.
    pub ended: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<bool>,
    /// Of the turn that is running, and of the Forge that runs it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<u32>,
    /// What agents had done on the intent when our last turn began or ended.
    pub seen: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Said {
    /// "user", or the agent.
    pub who: String,
    pub text: String,
}

impl At {
    pub fn new(home: &Path, project: &str, name: &str) -> Self {
        Self {
            home: home.into(),
            project: project.into(),
            name: name.into(),
        }
    }
    pub fn of(home: &Path, i: &IntentView) -> Self {
        Self::new(home, &i.project, &i.name)
    }
    pub fn intent(&self) -> Result<IntentView> {
        intents::get_intent(&self.home, &self.project, &self.name)
    }
    fn file(&self, end: &str) -> PathBuf {
        let dir = self.home.join("local").join("agents").join(&self.project);
        dir.join(format!("{}{end}", self.name))
    }

    pub fn saved(&self) -> Option<Saved> {
        let v: Value = serde_json::from_str(&disk::text(&self.file(".json"))).ok()?;
        v["agent"].is_string().then(|| loose(&v))
    }
    pub fn save(&self, s: &Saved) -> Result<()> {
        let text = serde_json::to_string_pretty(s).unwrap_or_default();
        put_private(&self.file(".json"), &format!("{text}\n"))
    }

    pub fn items(&self) -> Vec<LiveItem> {
        let text = disk::text(&self.file(".jsonl"));
        // a line can be cut by a crash
        let read = |l: &str| serde_json::from_str::<Value>(l).ok().filter(Value::is_object);
        text.lines().filter_map(read).map(|v| loose(&v)).collect()
    }
    /// One more line of the conversation. Only one thread at a time has it: that of the turn.
    pub fn add(&self, item: NewItem) -> Result<LiveItem> {
        let item = LiveItem {
            id: self.items().last().map_or(0, |x| x.id) + 1,
            at: clock::iso_utc(clock::now().timestamp()),
            item,
        };
        let file = self.file(".jsonl");
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let line = format!("{}\n", serde_json::to_string(&item).unwrap_or_default());
        options.open(file)?.write_all(line.as_bytes())?;
        Ok(item)
    }

    pub fn chosen(&self) -> Option<String> {
        match fs::read_to_string(self.file(".agent")) {
            Ok(id) => Some(text::trim(&id).to_string()).filter(|id| !id.is_empty()),
            Err(_) => self.saved().map(|s| s.agent),
        }
    }
    pub fn choose(&self, id: &str) -> Result<()> {
        put_private(&self.file(".agent"), &format!("{id}\n"))
    }

    /// The session a terminal can go on with, while the agent still has it.
    pub fn resumable(&self, agent: &str) -> Option<String> {
        let s = self.saved().filter(|s| s.agent == agent)?;
        let age = clock::now().timestamp().as_millisecond() - clock::parse(s.ended.as_deref()?)?;
        s.session.filter(|id| !id.is_empty() && age < RESUME_DAYS * 86_400_000)
    }

    /// The end of the conversation in Forge, for an agent that was not in it.
    pub fn talk_before(&self, via: &str) -> Vec<Said> {
        let Some(s) = self.saved().filter(|s| s.agent != via) else {
            return Vec::new();
        };
        let items = self.items();
        let said = items.into_iter().rev().filter_map(|x| {
            let who = match x.item.kind.as_str() {
                "user" => "user",
                "text" => &s.agent,
                _ => return None,
            };
            let (who, text) = (who.into(), x.item.text);
            Some(Said { who, text })
        });
        let mut size = 0;
        let mut talk: Vec<Said> = said
            .take(TALK_ITEMS)
            .take_while(|x| {
                size += text::len(&x.text);
                size <= TALK_CHARS
            })
            .collect();
        talk.reverse();
        talk
    }

    /// Whether another agent (a terminal) did something on this intent since our last turn. Known by the acts and not by
    /// comparing times: a machine's clock can step back.
    pub fn elsewhere(&self, i: &IntentView) -> bool {
        let s = self.saved().unwrap_or_default();
        let seen: HashSet<&String> = s.seen.iter().collect();
        let mut others = self.acts(i).into_iter().filter(|a| !seen.contains(&a.key));
        if s.state != LiveState::Running {
            return others.next().is_some();
        }
        // a turn that Forge's own end cut could not say what it did: up to its last sign, and time for what it was saving
        let last = self.items().last().and_then(|x| clock::parse(&x.at)).unwrap_or(0);
        others.any(|a| clock::parse(&a.at).is_some_and(|at| at > last + CUT_MS))
    }
    /// What agents did on the intent: when, through what and which kind of act.
    fn acts(&self, i: &IntentView) -> Vec<Act> {
        let history = intents::intent_history(&self.home, &self.project, &self.name).unwrap_or_default();
        let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let mut acts: Vec<Act> = history
            .iter()
            .filter_map(|e| {
                let via = e["ref"]["via"].as_str().filter(|v| !v.is_empty() && is_agent(v))?;
                let at = text(&e["at"]);
                let key = format!("{at} {via} {}", text(&e["kind"]));
                Some(Act { at, key })
            })
            .collect();
        if is_agent(&i.last.via) {
            acts.push(Act {
                at: i.last.at.clone(),
                key: format!("{} {}", i.last.at, i.last.via),
            });
        }
        acts
    }
    pub fn seen(&self, i: &IntentView) -> Vec<String> {
        self.acts(i).into_iter().map(|a| a.key).collect()
    }
}
struct Act {
    at: String,
    key: String,
}

/// A turn of a Forge that is gone may still be finishing: two at once would write over each other.
pub fn end_left(pid: Option<u32>) {
    let Some(pid) = pid.filter(|p| *p > 0 && cfg!(unix)) else {
        return;
    };
    let ran = system::run(
        "ps",
        &["-p", &pid.to_string(), "-o", "command="],
        &system::Options::default(),
    );
    // the number may belong to another program by now
    if crate::re!(r"--input-format stream-json|\bagy acp\b|\bcodex app-server\b").is_match(&ran.out) {
        system::end_tree(pid, true);
    }
}
impl Saved {
    /// How it is once its turn ended.
    pub fn over(self, state: LiveState) -> Self {
        let ended = Some(clock::iso_utc(clock::now().timestamp()));
        Self { state, ended, ..self }
    }
    pub fn end_left(&self) {
        if self.state == LiveState::Running {
            end_left(self.pid);
        }
    }
}

/// Every intent of the home with a conversation.
pub fn all(home: &Path) -> Vec<At> {
    let mut out = Vec::new();
    let agents = home.join("local").join("agents");
    for project in disk::folders(&agents) {
        for file in disk::names(&agents.join(&project)) {
            out.extend(file.strip_suffix(".json").map(|name| At::new(home, &project, name)));
        }
    }
    out
}
