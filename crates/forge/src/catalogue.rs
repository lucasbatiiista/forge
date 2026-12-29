//! What the engine can do, as it says it: `forge` keeps no list of its own.

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Clone, Deserialize)]
pub struct Action {
    pub id: String,
    pub title: String,
    pub about: String,
    pub effect: Effect,
    pub input: Vec<Field>,
    /// Its name in the terminal; none when a command of its own does it (`by`), or nothing does (`not`).
    pub command: Option<String>,
    pub by: Option<String>,
    pub not: Option<String>,
    /// It answers with the bytes of a file, which `--out` takes.
    #[serde(default)]
    pub file: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    Read,
    Write,
    Delete,
    Work,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Field {
    pub name: String,
    pub flag: String,
    pub kind: Kind,
    pub about: String,
    pub required: bool,
    pub nullable: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "is", content = "of", rename_all = "lowercase")]
pub enum Kind {
    Text,
    Project,
    Choice(Vec<String>),
    Number,
    Flag,
    List(Box<Kind>),
    Object(Vec<Field>),
    Json,
}

impl Kind {
    pub fn is_text(&self) -> bool {
        matches!(self, Kind::Text | Kind::Project | Kind::Choice(_))
    }
}

/// `move-to` and `move_to` are the same flag.
pub fn same(a: &str, b: &str) -> bool {
    let plain = |s: &str| s.replace('_', "-").to_lowercase();
    plain(a) == plain(b)
}

impl Action {
    pub fn field(&self, name: &str) -> Option<&Field> {
        self.input.iter().find(|f| f.name == name)
    }
    /// `task.create` is the verb `create` of `task`.
    pub fn parts(&self) -> (&str, &str) {
        let id = self.command.as_deref().unwrap_or(&self.id);
        id.split_once('.').unwrap_or((id, ""))
    }
    /// It can take a file of this machine, or its bytes: without either it would wait for them.
    pub fn takes_file(&self) -> bool {
        self.field("source").is_some_and(|f| !f.required)
    }
    pub fn in_terminal(&self) -> bool {
        self.command.is_some()
    }
}

#[derive(Debug, Clone, Default)]
pub struct Catalogue(pub Vec<Action>);

impl Catalogue {
    pub fn read(v: &Value) -> Result<Self, String> {
        Vec::deserialize(v).map(Self).map_err(|e| e.to_string())
    }
    pub fn find(&self, id: &str) -> Option<&Action> {
        self.0.iter().find(|a| a.id == id)
    }
    /// The commands made from the definitions.
    pub fn commands(&self) -> impl Iterator<Item = &Action> {
        self.0.iter().filter(|a| a.in_terminal())
    }
    pub fn areas(&self) -> Vec<&str> {
        let mut all: Vec<&str> = Vec::new();
        for a in self.commands() {
            if !all.contains(&a.parts().0) {
                all.push(a.parts().0);
            }
        }
        all
    }
    pub fn verbs<'a>(&'a self, area: &'a str) -> impl Iterator<Item = &'a Action> {
        self.commands().filter(move |a| a.parts().0 == area)
    }
}
