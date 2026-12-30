//! What every run makes up, told apart by its order and not by its value.

use std::{collections::HashMap, env, fs, path::Path, time::Duration};

use forge_engine::clock;
use regex::{Captures, Regex};
use serde_json::Value;

/// What answers with lists of what a scenario just made, all with the same date: their order is the one of the disk.
const LOOSE: [&str; 15] = [
    "activity",
    "activity.recent",
    "since",
    "intent.restore",
    "intent.list",
    "intent.across",
    "files",
    "notes",
    "note.images",
    "note.search",
    "notes.recent",
    "home",
    "list_saved_files",
    "list_notes",
    "list_intents",
];

/// Keys in order, which some answers do not have; with `loose`, the lists too, as always those of what just happened.
fn sorted(v: Value, loose: bool) -> Value {
    match v {
        Value::Array(a) => {
            let mut a: Vec<Value> = a.into_iter().map(|v| sorted(v, loose)).collect();
            if loose || a.iter().all(|v| v["at"] == "<now>") {
                a.sort_by_cached_key(ToString::to_string);
            }
            a.into()
        }
        Value::Object(o) => {
            let mut o: Vec<_> = o
                .into_iter()
                .map(|(k, v)| (sorted(v, loose && k != "order"), k))
                .map(|(v, k)| (k, v))
                .collect();
            o.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Object(o.into_iter().collect())
        }
        v => v,
    }
}

pub struct Plain {
    known: String,
    home: String,
    place: String,
    /// The start of now, for the time of files and for the day the scenarios are on.
    since: [i64; 2],
    today: String,
    computer: Regex,
    here: Regex,
    seen: HashMap<String, String>,
    commit: Regex,
    id: Regex,
    date: Regex,
    number: Regex,
    http: Regex,
    file: Regex,
    yaml: Regex,
    missing: Regex,
}

fn millis() -> i64 {
    let since = std::time::SystemTime::UNIX_EPOCH.elapsed().unwrap_or(Duration::ZERO);
    i64::try_from(since.as_millis()).unwrap_or_default()
}

impl Plain {
    pub fn new(fixture: &Path, home: &Path) -> Self {
        let texts = super::files(fixture)
            .into_iter()
            .filter_map(|f| fs::read_to_string(f).ok());
        let re = |s: &str| Regex::new(s).unwrap();
        Self {
            known: texts.collect::<Vec<_>>().join("\n"),
            place: home.parent().unwrap().to_string_lossy().into_owned(),
            home: home.to_string_lossy().into_owned(),
            // the clock of a virtual machine can go back some minutes
            since: [millis(), clock::now().timestamp().as_millisecond()].map(|now| now - 600_000),
            today: fs::read_to_string(home.with_extension("today")).unwrap(),
            computer: {
                let said = std::process::Command::new("hostname").output().unwrap();
                let name = String::from_utf8_lossy(&said.stdout).trim().to_string();
                // the name of a file has it in kebab-case, and cut
                let slug = Regex::new("[^A-Za-z0-9]+")
                    .unwrap()
                    .replace_all(&name, "-")
                    .into_owned();
                re(&format!(
                    "(?i){}|{}",
                    regex::escape(&name),
                    regex::escape(&slug[..slug.len().min(40)])
                ))
            },
            here: re(r"(the reviewing agent is [^:]*: )[a-z, -]*"),
            seen: HashMap::new(),
            commit: re(r"\b[0-9a-f]{40}\b"),
            id: re(r"\b(?:[tc]m[a-z0-9]{11}|m[a-z0-9]{11})\b"),
            date: re(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)"),
            number: re(r#""(mtime|updated|created|version|at)":(\d{13})(?:\.\d+)?"#),
            http: re(r#""last-modified":"[^"]+""#),
            file: re(r"\d{4}-\d\d-\d\d-\d{4}\b"),
            missing: re(r"sh: (?:0: cannot open )?([^\s:]+): No such file(?: or directory)?"),
            yaml: re(r#"(is not valid YAML: )[^"\n]*"#),
        }
    }

    fn named(&mut self, text: &str, what: &str) -> String {
        let pattern = if what == "commit" {
            self.commit.clone()
        } else {
            self.id.clone()
        };
        let (known, seen) = (&self.known, &mut self.seen);
        pattern
            .replace_all(text, |c: &Captures| {
                if known.contains(&c[0]) {
                    return c[0].to_string();
                }
                let n = seen.len() + 1;
                seen.entry(c[0].to_string())
                    .or_insert_with(|| format!("<{what} {n}>"))
                    .clone()
            })
            .into_owned()
    }

    fn is_now(&self, at: i64) -> bool {
        self.since.iter().any(|since| (*since..since + 1_200_000).contains(&at))
    }

    /// Folders as each system writes them, inside JSON or not, and from the user's own folder.
    fn placed(&self, text: &str) -> String {
        let mut text = text.to_string();
        for (path, name) in [(&self.home, "<home>"), (&self.place, "<place>")] {
            text = text.replace(path, name);
            if cfg!(windows) {
                let plain = path.replace('\\', "/");
                let own = env::var("USERPROFILE").unwrap_or_default().replace('\\', "/");
                text = text
                    .replace(&path.replace('\\', r"\\"), name)
                    .replace(&plain, name)
                    .replace(&plain.replace(&own, "~"), name);
            }
        }
        if cfg!(windows) {
            // inside JSON: a backslash of a path is two, and one alone is of something else
            let after = Regex::new(r#"<(?:home|place)>(?:\\\\|[^"\\\s:,])*"#).unwrap();
            text = after
                .replace_all(&text, |c: &Captures| c[0].replace(r"\\", "/"))
                .into_owned();
        }
        text
    }

    pub fn text(&mut self, text: &str) -> String {
        let text = self.placed(text);
        let text = self.named(&text, "commit");
        let text = self.named(&text, "id");
        let text = self.yaml.replace_all(&text, "$1<why>");
        // each shell says it its way
        let text = self.missing.replace_all(&text, "sh: no file $1");
        let text = self.here.replace_all(&text, "$1<the agents here>");
        let known = &self.known;
        let text = self.date.replace_all(&text, |c: &Captures| {
            let at = clock::parse(&c[0]).unwrap_or(0);
            if self.is_now(at) && !known.contains(&c[0]) {
                "<now>".into()
            } else {
                c[0].to_string()
            }
        });
        let text = self.number.replace_all(&text, |c: &Captures| {
            if c[2].parse::<i64>().is_ok_and(|n| self.is_now(n)) {
                format!("\"{}\":\"<now>\"", &c[1])
            } else {
                c[0].to_string()
            }
        });
        let text = self.http.replace_all(&text, "\"last-modified\":\"<when>\"");
        let text = self.file.replace_all(&text, |c: &Captures| {
            if known.contains(&c[0]) {
                c[0].to_string()
            } else {
                "<when>".into()
            }
        });
        // what an AI is told, and the files of a day
        let text = text.replace(&self.today, "<today>");
        self.computer.replace_all(&text, "<computer>").into_owned()
    }

    pub fn answer(&mut self, step: &str, answer: &str) -> String {
        let step: Value = serde_json::from_str(step).unwrap();
        let op = if step["op"] == "tool" {
            &step["args"][0]
        } else {
            &step["op"]
        };
        let loose = LOOSE.iter().any(|l| op == l);
        sorted(serde_json::from_str(&self.text(answer)).unwrap(), loose).to_string()
    }
}
