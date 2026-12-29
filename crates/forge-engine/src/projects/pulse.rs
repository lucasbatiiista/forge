//! `pulse.md` (D189): YAML frontmatter and "## Summary". The summary is a headline and a markdown description, written by
//! the AI model. Older files are read as they are (`next` as the headline, "## State" as the summary) and are converted on
//! their next save; an "## Open questions" section is dropped then too.

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::{
    clock,
    formats::yaml,
    maker, re,
    text::{front_matter, trim},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Active,
    Waiting,
    /// Thought of, not started yet: it does not count for the limit of active projects, nor cool.
    Planned,
    Paused,
    Archived,
}

impl Status {
    pub const ALL: [Self; 5] = [Self::Active, Self::Waiting, Self::Planned, Self::Paused, Self::Archived];
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Waiting => "waiting",
            Self::Planned => "planned",
            Self::Paused => "paused",
            Self::Archived => "archived",
        }
    }
    pub fn of(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|x| x.as_str() == s)
    }
}

/// What the file says, as far as it could be read; `invalid` says why it is not a good one.
#[derive(Debug, Clone, Default)]
pub struct Pulse {
    pub invalid: Option<String>,
    pub name: Option<String>,
    pub status: Option<Status>,
    pub headline: String,
    pub deadline: Option<String>,
    pub waiting_on: Option<String>,
    pub updated: Option<String>,
    pub machine: Option<String>,
    pub summary: String,
    pub summary_at: Option<String>,
    pub summary_machine: Option<String>,
    pub made_by: Option<String>,
}

fn text(v: &Value) -> Option<String> {
    let s = match v {
        Value::Null => return None,
        Value::String(s) => trim(s).to_string(),
        v => v.to_string(),
    };
    (!s.is_empty()).then_some(s)
}

fn heading(line: &str) -> Option<&str> {
    Some(re!(r"^##\s+(.+?)\s*$").captures(line)?.get(1)?.as_str())
}

fn lines(body: &str) -> impl Iterator<Item = &str> {
    body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

/// What comes before the first section, and each section with its title.
fn sections(body: &str) -> (String, Vec<(String, String)>) {
    let mut preamble = String::new();
    let mut out: Vec<(String, String)> = Vec::new();
    for line in lines(body) {
        if let Some(title) = heading(line) {
            out.push((title.to_string(), String::new()));
        } else {
            let text = out.last_mut().map_or(&mut preamble, |s| &mut s.1);
            text.push_str(line);
            text.push('\n');
        }
    }
    (trim(&preamble).to_string(), out)
}

pub fn parse(file: &str) -> Pulse {
    let bad = |reason: String| Pulse {
        invalid: Some(reason),
        ..Pulse::default()
    };
    let Some((head, body)) = front_matter(file) else {
        return bad("missing frontmatter".into());
    };
    let fm = match yaml::parse(head) {
        Ok(v) if v.is_object() => v,
        Ok(_) => return bad("invalid YAML: not a mapping".into()),
        Err(e) => return bad(format!("invalid YAML: {e}")),
    };
    let (_, sections) = sections(body);
    // a title written twice: the last one counts
    let section = |name: &str| {
        sections
            .iter()
            .rev()
            .find(|(t, _)| t.to_lowercase() == name)
            .map(|(_, text)| trim(text).to_string())
    };
    let status = text(&fm["status"]).unwrap_or_else(|| "active".into());
    let mut out = Pulse {
        invalid: None,
        name: text(&fm["name"]),
        status: Status::of(&status),
        headline: text(&fm["headline"]).or_else(|| text(&fm["next"])).unwrap_or_default(),
        deadline: text(&fm["deadline"]),
        waiting_on: text(&fm["waiting_on"]),
        updated: text(&fm["updated"]),
        machine: text(&fm["machine"]),
        // older files did not date the summary by itself
        summary_at: text(&fm["summary_updated"]).or_else(|| text(&fm["updated"])),
        summary_machine: text(&fm["summary_machine"]).or_else(|| text(&fm["machine"])),
        made_by: maker::made_by_in(fm.get("made_by")),
        summary: section("summary").or_else(|| section("state")).unwrap_or_default(),
    };
    out.invalid = if out.status.is_none() {
        Some(format!("unknown status \"{status}\""))
    } else if out.name.is_none() {
        Some("missing name".into())
    } else if out.status == Some(Status::Waiting) && out.waiting_on.is_none() {
        Some("a waiting project needs waiting_on".into())
    } else if out.deadline.as_deref().is_some_and(|d| !clock::is_day(d)) {
        Some("deadline must be an ISO date (YYYY-MM-DD)".into())
    } else if out.updated.as_deref().is_some_and(|u| clock::parse(u).is_none()) {
        Some("updated must be an ISO timestamp".into())
    } else {
        None
    };
    out
}

/// What changes in a pulse. `Some(None)` removes the key.
#[derive(Debug, Clone, Default)]
pub struct Patch {
    pub name: Option<String>,
    pub status: Option<Status>,
    pub headline: Option<String>,
    pub deadline: Option<Option<String>>,
    pub waiting_on: Option<Option<String>>,
    pub summary: Option<String>,
}

const ORDER: [&str; 10] = [
    "schema",
    "name",
    "status",
    "headline",
    "deadline",
    "waiting_on",
    "summary_updated",
    "summary_machine",
    "updated",
    "machine",
];

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        _ => true,
    }
}

/// Patches the pulse instead of writing it again: frontmatter keys Forge does not know and body sections other than
/// "## Summary" stay as they were (people and agents may write them). `auto`: written by itself, nobody worked on the
/// project.
pub fn render(previous: Option<&str>, patch: &Patch, updated: &str, machine: &str, auto: bool) -> String {
    let mut fm = Map::new();
    let mut body = "";
    if let Some(previous) = previous.filter(|p| !p.is_empty()) {
        body = previous;
        if let Some((head, rest)) = front_matter(previous) {
            body = rest;
            if let Ok(Value::Object(o)) = yaml::parse(head) {
                fm = o;
            }
        }
    }
    if fm.get("schema").is_none_or(Value::is_null) {
        fm.insert("schema".into(), json!(1));
    }
    if let Some(agent) = maker::agent_now().filter(|_| previous.is_none()) {
        fm.insert("made_by".into(), json!(agent));
    }
    // older files: `next` becomes the headline, "## State" the summary
    if let Some(next) = fm.shift_remove("next")
        && !fm.contains_key("headline")
        && next.as_str().is_some_and(|n| !trim(n).is_empty())
    {
        fm.insert("headline".into(), next);
    }
    let mut set = |key: &str, v: Option<Option<&str>>| {
        match v {
            None => return,
            Some(Some(v)) if !v.is_empty() => fm.insert(key.into(), json!(v)),
            Some(_) => fm.shift_remove(key),
        };
    };
    set("name", patch.name.as_deref().map(Some));
    set("status", patch.status.map(|s| Some(s.as_str())));
    set("headline", patch.headline.as_deref().map(Some));
    set("deadline", patch.deadline.as_ref().map(Option::as_deref));
    set("waiting_on", patch.waiting_on.as_ref().map(Option::as_deref));
    // the summary has its own date, which no other change renews
    if patch.headline.is_some() || patch.summary.is_some() {
        fm.insert("summary_updated".into(), json!(updated));
        fm.insert("summary_machine".into(), json!(machine));
    } else if !truthy(fm.get("summary_updated")) && truthy(fm.get("headline")) && truthy(fm.get("updated")) {
        fm.insert("summary_updated".into(), fm["updated"].clone());
        if truthy(fm.get("machine")) {
            fm.insert("summary_machine".into(), fm["machine"].clone());
        }
    }
    if !auto {
        fm.insert("updated".into(), json!(updated));
        fm.insert("machine".into(), json!(machine));
    }
    // every text is double-quoted (JSON is valid YAML), so one that starts with !, -, #, : … stays text
    let line = |k: &str, v: &Value| format!("{k}: {}", crate::text::json(v));
    let known = ORDER.iter().filter_map(|k| Some(line(k, fm.get(*k)?)));
    let others = fm
        .iter()
        .filter(|(k, _)| !ORDER.contains(&k.as_str()))
        .map(|(k, v)| line(k, v));
    let head: Vec<String> = known.chain(others).collect();

    let (preamble, mut sections) = sections(body);
    let at = |sections: &[(String, String)], title: &str| sections.iter().position(|(t, _)| t.to_lowercase() == title);
    if let Some(old) = at(&sections, "state") {
        if at(&sections, "summary").is_some() {
            sections.remove(old);
        } else {
            sections[old].0 = "Summary".into();
        }
    }
    if let Some(summary) = &patch.summary {
        match at(&sections, "summary") {
            Some(i) => sections[i].1 = summary.clone(),
            None => sections.push(("Summary".into(), summary.clone())),
        }
    }
    if let Some(i) = at(&sections, "open questions") {
        sections.remove(i);
    }
    if at(&sections, "summary").is_none() {
        sections.insert(0, ("Summary".into(), String::new()));
    }
    let parts: Vec<String> = Some(preamble)
        .filter(|p| !p.is_empty())
        .into_iter()
        .chain(
            sections
                .iter()
                .map(|(title, text)| format!("## {title}\n{}", trim(text))),
        )
        .collect();
    format!("---\n{}\n---\n\n{}\n", head.join("\n"), parts.join("\n\n"))
}
