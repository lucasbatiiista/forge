//! The preferences in `config.toml` (they sync) and `local/machine.toml` (they do not). One section is written at a time
//! and the rest of the file stays as it was, comments included.

use std::{
    fs,
    path::{Path, PathBuf},
};

use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::{error::*, formats::toml, re, text::quoted};

pub fn config_file(home: &Path) -> PathBuf {
    home.join("config.toml")
}
pub fn machine_file(home: &Path) -> PathBuf {
    home.join("local").join("machine.toml")
}

/// What the file says; nothing when it is missing or broken.
pub fn read(file: &Path) -> Value {
    fs::read_to_string(file)
        .ok()
        .and_then(|t| toml::parse(&t).ok())
        .unwrap_or(Value::Null)
}

/// Replaces one `[header]` table, or adds it. An empty body removes it.
pub fn write_section(file: &Path, header: &str, body: &str) -> Result<()> {
    let block = if body.is_empty() {
        String::new()
    } else {
        format!("[{header}]\n{body}\n")
    };
    let Ok(text) = fs::read_to_string(file) else {
        if !block.is_empty() {
            if let Some(dir) = file.parent() {
                fs::create_dir_all(dir)?;
            }
            fs::write(file, block)?;
        }
        return Ok(());
    };
    let found = Regex::new(&format!(r"(?m)^\[{}\][^\S\n]*$", regex::escape(header)))
        .expect("escaped")
        .find(&text);
    let Some(found) = found else {
        if !block.is_empty() {
            fs::write(file, format!("{}\n\n{block}", text.trim_end()))?;
        }
        return Ok(());
    };
    let rest = re!(r"(?m)^\[")
        .find(&text[found.end()..])
        .map_or("", |next| &text[found.end() + next.start()..]);
    let gap = if rest.is_empty() { "" } else { "\n" };
    let next = format!("{}{block}{gap}{rest}", &text[..found.start()]);
    fs::write(file, re!(r"\n{3,}").replace_all(&next, "\n\n").as_ref())?;
    Ok(())
}

// ---------- the user's name ----------

pub const NAME_MAX: usize = 40;

pub fn user_name(home: &Path) -> Option<String> {
    let name = read(&config_file(home))["user"]["name"].as_str()?.trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// Only the key changes: the user may keep others in the same section.
pub fn write_user_name(home: &Path, name: &str) -> Result<()> {
    let file = config_file(home);
    let line = format!("name = {}", quoted(name));
    let Ok(text) = fs::read_to_string(&file) else {
        fs::create_dir_all(home)?;
        return Ok(fs::write(file, format!("[user]\n{line}\n"))?);
    };
    let Some(section) = re!(r"(?m)^\[user\][^\S\n]*$").find(&text) else {
        return Ok(fs::write(file, format!("{}\n\n[user]\n{line}\n", text.trim_end()))?);
    };
    let (head, tail) = text.split_at(section.end());
    let (body, rest) = tail.split_at(re!(r"(?m)^\[").find(tail).map_or(tail.len(), |m| m.start()));
    let key = re!(r"(?m)^name\s*=.*$");
    let body = if key.is_match(body) {
        key.replace(body, regex::NoExpand(&line)).into_owned()
    } else {
        format!("\n{line}{body}")
    };
    Ok(fs::write(file, format!("{head}{body}{rest}"))?)
}

// ---------- this machine's name ----------

pub const MACHINE_NAME_MAX: usize = 40;

pub fn machine_name(home: &Path) -> String {
    read(&machine_file(home))["machine"]["name"]
        .as_str()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map_or_else(
            || gethostname::gethostname().to_string_lossy().into_owned(),
            str::to_string,
        )
}

/// Empty removes it, and the system's name is used again.
pub fn write_machine_name(home: &Path, name: &str) -> Result<String> {
    let clean = name.trim();
    if crate::text::len(clean) > MACHINE_NAME_MAX || clean.contains(['\n', '\r']) {
        return invalid(format!(
            "the machine name takes up to {MACHINE_NAME_MAX} characters, on one line"
        ));
    }
    fs::create_dir_all(home.join("local"))?;
    let body = if clean.is_empty() {
        String::new()
    } else {
        format!("name = {}", quoted(clean))
    };
    write_section(&machine_file(home), "machine", &body)?;
    Ok(machine_name(home))
}

// ---------- closing the window, on this machine ----------

/// Whether closing the window leaves the app in the system's tray.
pub fn close_to_tray(home: &Path) -> bool {
    read(&machine_file(home))["app"]["close"] != "quit"
}

pub fn write_close_to_tray(home: &Path, stays: bool) -> Result<()> {
    fs::create_dir_all(home.join("local"))?;
    let body = if stays { "" } else { "close = \"quit\"" };
    write_section(&machine_file(home), "app", body)
}

// ---------- the Home's layout ----------

/// Accepts only the shape the Home writes; anything else is dropped.
pub fn clean_layout(input: &Value) -> Option<Value> {
    let mut out = Map::new();
    for (breakpoint, cells) in input.as_object()? {
        let Some(cells) = cells.as_array().filter(|_| re!("^[a-z]{1,8}$").is_match(breakpoint)) else {
            continue;
        };
        let kept = cells.iter().filter_map(|c| {
            let id = c["i"].as_str().filter(|i| re!("^[a-z][a-z0-9-]{0,39}$").is_match(i))?;
            let n = |k: &str| c[k].as_u64().filter(|n| *n <= 10_000);
            Some(json!({ "i": id, "x": n("x")?, "y": n("y")?, "w": n("w")?, "h": n("h")? }))
        });
        out.insert(breakpoint.clone(), Value::Array(kept.collect()));
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

pub fn home_layout(home: &Path) -> Option<Value> {
    clean_layout(&read(&config_file(home))["ui"]["home"])
}

pub fn write_home_layout(home: &Path, layout: &Value) -> Result<()> {
    let body: Vec<String> = layout
        .as_object()
        .into_iter()
        .flatten()
        .map(|(breakpoint, cells)| {
            let row = |c: &Value| {
                format!(
                    "  {{ i = {}, x = {}, y = {}, w = {}, h = {} }},",
                    quoted(c["i"].as_str().unwrap_or_default()),
                    c["x"],
                    c["y"],
                    c["w"],
                    c["h"]
                )
            };
            let rows: Vec<String> = cells.as_array().into_iter().flatten().map(row).collect();
            format!("{breakpoint} = [\n{}\n]", rows.join("\n"))
        })
        .collect();
    write_section(&config_file(home), "ui.home", &body.join("\n"))
}

// ---------- the order of the projects ----------

pub const ORDER_MAX: usize = 1000;

pub fn clean_project_order(input: &Value) -> Option<Vec<String>> {
    let list = input.as_array().filter(|l| l.len() <= ORDER_MAX)?;
    let mut out: Vec<String> = Vec::new();
    for id in list {
        let id = id.as_str().filter(|id| re!("^[a-z0-9][a-z0-9-]{0,79}$").is_match(id))?;
        if !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
    }
    Some(out)
}

pub fn project_order(home: &Path) -> Vec<String> {
    clean_project_order(&read(&config_file(home))["ui"]["projects"]["order"]).unwrap_or_default()
}

pub fn write_project_order(home: &Path, order: &[String]) -> Result<()> {
    let ids: Vec<String> = order.iter().map(|id| quoted(id)).collect();
    let body = if ids.is_empty() {
        String::new()
    } else {
        format!("order = [{}]", ids.join(", "))
    };
    write_section(&config_file(home), "ui.projects", &body)
}

// ---------- limits ----------

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub cooling_days: i64,
    /// Off, nothing counts against the limit of active projects.
    pub wip_enabled: bool,
    pub wip_limit: i64,
    pub deadline_horizon_days: i64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            cooling_days: 7,
            wip_enabled: true,
            wip_limit: 4,
            deadline_horizon_days: 14,
        }
    }
}

/// The page's key, the file's, and the range (none: yes or no). In the order they are written.
type Limit = (&'static str, &'static str, Option<(i64, i64)>);
pub const LIMITS: [Limit; 4] = [
    ("wipEnabled", "wip_enabled", None),
    ("wipLimit", "wip", Some((1, 20))),
    ("coolingDays", "cooling_days", Some((1, 90))),
    ("deadlineHorizonDays", "deadline_horizon_days", Some((1, 90))),
];

impl Limits {
    /// False when the value is not one this limit takes; nothing changes then.
    pub fn set(&mut self, key: &str, v: &Value) -> bool {
        let Some((_, _, range)) = LIMITS.iter().find(|(page, file, _)| key == *page || key == *file) else {
            return false;
        };
        let Some((min, max)) = range else {
            return v.as_bool().map(|b| self.wip_enabled = b).is_some();
        };
        let Some(n) = v.as_i64().filter(|n| (min..=max).contains(&n)) else {
            return false;
        };
        *match key {
            "wipLimit" | "wip" => &mut self.wip_limit,
            "coolingDays" | "cooling_days" => &mut self.cooling_days,
            _ => &mut self.deadline_horizon_days,
        } = n;
        true
    }

    /// `wip_enabled = true`, one for each limit.
    pub fn lines(&self) -> Vec<String> {
        vec![
            format!("wip_enabled = {}", self.wip_enabled),
            format!("wip = {}", self.wip_limit),
            format!("cooling_days = {}", self.cooling_days),
            format!("deadline_horizon_days = {}", self.deadline_horizon_days),
        ]
    }
}

pub fn limits(home: &Path) -> Limits {
    let file = read(&config_file(home));
    let mut out = Limits::default();
    for (_, key, _) in LIMITS {
        out.set(key, &file["limits"][key]);
    }
    out
}

/// Changes what the patch has; refused whole when a value is out of range.
pub fn write_limits(home: &Path, patch: &Value) -> Result<Limits> {
    let mut next = limits(home);
    for (k, v) in patch.as_object().into_iter().flatten() {
        if LIMITS.iter().any(|(page, _, _)| page == k) && !next.set(k, v) {
            return invalid(format!("{k} is out of range"));
        }
    }
    write_section(&config_file(home), "limits", &next.lines().join("\n"))?;
    Ok(next)
}
