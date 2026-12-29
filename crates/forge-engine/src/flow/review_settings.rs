//! Whether another agent reviews a document before the user reads it, and which one: `[intents.review]` in `config.toml`, for
//! every project (synced), or `intents.review` in a project's `config.yaml`, which wins field by field.

use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::{config, error::*, projects::areas::read_yaml, text::quoted};

/// The one working on the intent, with a conversation of its own.
pub const SAME_AGENT: &str = "intent";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Prefs {
    pub spec: bool,
    pub requirements: bool,
    pub code: bool,
    pub agent: String,
}
impl Default for Prefs {
    fn default() -> Self {
        Self {
            spec: true,
            requirements: false,
            code: true,
            agent: SAME_AGENT.into(),
        }
    }
}

/// What was chosen; none follows the general settings, or Forge's own.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Own {
    pub spec: Option<bool>,
    pub requirements: Option<bool>,
    pub code: Option<bool>,
    pub agent: Option<String>,
}

impl Own {
    /// A value changed by hand into something else counts as not set.
    pub fn of(v: &Value) -> Self {
        Self {
            spec: v["spec"].as_bool(),
            requirements: v["requirements"].as_bool(),
            code: v["code"].as_bool(),
            agent: v["agent"].as_str().filter(|a| !a.is_empty()).map(Into::into),
        }
    }

    /// Only what was given changes; null: back to what it follows. `agents`: those that can review.
    pub fn with(mut self, input: &Value, agents: &[&str]) -> Result<Self> {
        let Some(input) = input.as_object() else {
            return invalid("the review settings are { spec, requirements, code, agent }");
        };
        let fields = [
            ("spec", &mut self.spec),
            ("requirements", &mut self.requirements),
            ("code", &mut self.code),
        ];
        for (k, field) in fields {
            match input.get(k) {
                None => {}
                Some(Value::Null) => *field = None,
                Some(Value::Bool(b)) => *field = Some(*b),
                Some(_) => return invalid(format!("the review of the {k} is on or off")),
            }
        }
        match input.get("agent") {
            None => {}
            Some(Value::Null) => self.agent = None,
            Some(a) if a.as_str() == self.agent.as_deref() => {}
            Some(a) => match a.as_str().filter(|a| *a == SAME_AGENT || agents.contains(a)) {
                Some(a) => self.agent = Some(a.into()),
                None => {
                    let list = agents.join(", ");
                    return invalid(format!("the reviewing agent is \"{SAME_AGENT}\" or one of: {list}"));
                }
            },
        }
        Ok(self)
    }

    pub fn set_only(&self) -> Map<String, Value> {
        let all = json!(self).as_object().cloned().unwrap_or_default();
        all.into_iter().filter(|(_, v)| !v.is_null()).collect()
    }

    fn over(self, base: Prefs) -> Prefs {
        Prefs {
            spec: self.spec.unwrap_or(base.spec),
            requirements: self.requirements.unwrap_or(base.requirements),
            code: self.code.unwrap_or(base.code),
            agent: self.agent.unwrap_or(base.agent),
        }
    }
}

fn general(home: &Path) -> Own {
    Own::of(&config::read(&config::config_file(home))["intents"]["review"])
}
pub fn read(home: &Path) -> Prefs {
    general(home).over(Prefs::default())
}
pub fn write(home: &Path, input: &Value, agents: &[&str]) -> Result<Prefs> {
    let next = general(home).with(input, agents)?.set_only();
    let line = |(k, v): (&String, &Value)| format!("{k} = {}", v.as_str().map_or_else(|| v.to_string(), quoted));
    let body: Vec<String> = next.iter().map(line).collect();
    config::write_section(&config::config_file(home), "intents.review", &body.join("\n"))?;
    Ok(read(home))
}
/// What holds for a project.
pub fn of_project(home: &Path, project: &str) -> Prefs {
    let config = Value::Object(read_yaml(&home.join("projects").join(project).join("config.yaml")));
    Own::of(&config["intents"]["review"]).over(read(home))
}
