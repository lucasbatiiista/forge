//! The commands that say whether a work unit is right, with no AI: the user reads them before the construction starts, and
//! Forge runs them in the unit's folder. They run what agents wrote, with the user's own rights.

use std::{
    io::Read,
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

use serde_json::Value;

use super::turn::{Group, NOT_FOR_AGENTS, Signal, collect, held};
use crate::{
    disk,
    error::*,
    re, system,
    text::{collate, len, trim},
};

pub use super::types::{Commands, UnitCheck};

pub const LIMIT: Duration = Duration::from_secs(15 * 60);
const TAIL: usize = 12_000;
const COMMAND_MAX: usize = 600;
const CHECKS_MAX: usize = 6;
const APPS_MAX: usize = 6;

// ---------- what a repo says of itself ----------

/// Of one folder; none when it is of nothing Forge knows.
fn commands_in(dir: &Path) -> Option<Commands> {
    let has = |f: &str| dir.join(f).exists();
    let of = |prepare: &str, test: &str, checks: &[&str]| {
        Some(Commands {
            prepare: prepare.into(),
            test: test.into(),
            checks: checks.iter().map(|c| c.to_string()).collect(),
        })
    };
    if has("package.json") {
        return Some(package_commands(dir));
    }
    if has("Cargo.toml") {
        return of("", "cargo test", &["cargo clippy -- -D warnings"]);
    }
    if has("go.mod") {
        return of("", "go test ./...", &["go vet ./..."]);
    }
    if has("pyproject.toml") || has("pytest.ini") {
        return of("", "pytest", &[]);
    }
    let dotnet = re!(r"(?i)\.(sln|slnx|csproj)$");
    if disk::names(dir).iter().any(|f| dotnet.is_match(f)) {
        return of("dotnet restore", "dotnet test", &[]);
    }
    None
}

fn package_commands(dir: &Path) -> Commands {
    // the user writes them: a broken one says nothing
    let pkg: Value = serde_json::from_str(&disk::text(&dir.join("package.json"))).unwrap_or_default();
    let has = |f: &str| dir.join(f).exists();
    let needs = ["dependencies", "devDependencies"]
        .iter()
        .any(|k| pkg[*k].as_object().is_some_and(|o| !o.is_empty()));
    let manager = pkg["packageManager"].as_str().unwrap_or_default();
    let manager = manager.split('@').next().unwrap_or_default();
    let (run, prepare) = if has("bun.lock") || has("bun.lockb") {
        ("bun run", "bun install --frozen-lockfile".to_string())
    } else if has("pnpm-lock.yaml") {
        ("pnpm run", "pnpm install --frozen-lockfile".into())
    } else if has("yarn.lock") {
        ("yarn run", "yarn install".into())
    } else if has("package-lock.json") {
        ("npm run", "npm ci".into())
    } else {
        // no lock yet: the first install makes it
        let known = ["bun", "pnpm", "yarn"].into_iter().find(|m| *m == manager);
        let name = known.unwrap_or("npm");
        let run = match name {
            "bun" => "bun run",
            "pnpm" => "pnpm run",
            "yarn" => "yarn run",
            _ => "npm run",
        };
        (
            run,
            if needs {
                format!("{name} install")
            } else {
                String::new()
            },
        )
    };
    let find = |names: &[&str]| {
        let there = |n: &&&str| {
            pkg["scripts"][**n]
                .as_str()
                .is_some_and(|s| !s.contains("no test specified"))
        };
        names.iter().find(there).map(|n| format!("{run} {n}"))
    };
    Commands {
        prepare,
        test: find(&["test", "test:unit"]).unwrap_or_default(),
        checks: [
            find(&["typecheck", "type-check", "check-types", "tsc"]),
            find(&["lint", "check"]),
        ]
        .into_iter()
        .flatten()
        .collect(),
    }
}

/// The apps of a repo that has several, each in a folder: web/ and api/, or apps/web.
fn apps_in(dir: &Path, under: &str, deeper: bool) -> Vec<(String, Commands)> {
    let mut names = disk::folders(&dir.join(under));
    names.retain(|n| !re!(r"^(\.|node_modules$|dist$|build$|bin$|obj$|target$|vendor$)").is_match(n));
    names.sort_by(|a, b| collate(a, b));
    let mut out = Vec::new();
    for name in names {
        let at = if under.is_empty() {
            name
        } else {
            format!("{under}/{name}")
        };
        if at.contains(|c: char| crate::text::is_space(c) || "\"'$`\\".contains(c)) {
            continue;
        }
        match commands_in(&dir.join(&at)) {
            Some(own) => out.push((at, own)),
            None if deeper => out.extend(apps_in(dir, &at, false)),
            None => {}
        }
    }
    out.truncate(APPS_MAX);
    out
}

/// What the repo itself says, for the user to confirm.
pub fn suggest(dir: &Path) -> Commands {
    if let Some(own) = commands_in(dir) {
        return own;
    }
    let apps = apps_in(dir, "", true);
    let each = |pick: fn(&Commands) -> &String| {
        let parts = apps.iter().filter(|(_, c)| !pick(c).is_empty());
        let parts: Vec<String> = parts.map(|(at, c)| format!("(cd {at} && {})", pick(c))).collect();
        parts.join(" && ")
    };
    let checks = apps
        .iter()
        .flat_map(|(at, c)| c.checks.iter().map(move |x| format!("(cd {at} && {x})")));
    Commands {
        prepare: each(|c| &c.prepare),
        test: each(|c| &c.test),
        checks: checks.take(CHECKS_MAX).collect(),
    }
}

/// The exact versions of the dependencies, written by the first install of a repo that is starting.
pub fn lock_files(files: &[String]) -> Vec<String> {
    let name = re!(
        r"(^|/)(package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|packages\.lock\.json)$"
    );
    files.iter().filter(|f| name.is_match(f)).cloned().collect()
}

/// The files that are locked: what is written for the tests can be next to the code they need (a stub), which who builds
/// has to be able to change. In a project with names of its own, all of them.
pub fn test_files(files: &[String]) -> Vec<String> {
    let is_test = |f: &&String| {
        re!(r"(?i)(^|/)(tests?|specs?|__tests__|__mocks__|__snapshots__|e2e|cypress|fixtures?|testdata)/").is_match(f)
            || re!(r"(?i)(^|[/._-])(tests?|spec|conftest)[._-]|_test\.[^/]+$").is_match(f)
            || re!(r"(Tests?|Spec|IT)\.[a-z]+$").is_match(f)
    };
    let found: Vec<String> = files.iter().filter(is_test).cloned().collect();
    if found.is_empty() { files.to_vec() } else { found }
}

/// "COMMANDS: {…}" at the end of what an agent said, on the repo it started; none when it is not there or is wrong.
pub fn said(text: &str) -> Option<Value> {
    let line = re!(r"(?m)^[^0-9A-Za-z_]*COMMANDS:\s*(\{.*\})\s*`*\s*$").captures(text)?;
    serde_json::from_str(&line[1]).ok()
}

pub fn read(v: &Value) -> Result<Commands> {
    let one = |x: &Value| match x {
        Value::Null => Ok(String::new()),
        Value::String(s) if len(s) <= COMMAND_MAX && !s.contains(['\r', '\n', '\0']) => Ok(trim(s).to_string()),
        _ => invalid(format!("a command is one line of up to {COMMAND_MAX} characters")),
    };
    let checks = match &v["checks"] {
        Value::Null => &[][..],
        Value::Array(a) if a.len() <= CHECKS_MAX => a,
        _ => return invalid(format!("the other checks are a list of up to {CHECKS_MAX} commands")),
    };
    let (prepare, test) = (one(&v["prepare"])?, one(&v["test"])?);
    let mut checks = checks.iter().map(one).collect::<Result<Vec<_>>>()?;
    checks.retain(|c| !c.is_empty());
    Ok(Commands { prepare, test, checks })
}

// ---------- running them ----------

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Ran {
    pub ok: bool,
    pub seconds: f64,
    pub output: String,
    /// It took more than its limit, and was ended.
    pub late: bool,
}
/// A command at work. Its end comes once.
pub struct Running {
    pub end: mpsc::Receiver<Ran>,
    pub stop: Stop,
}
#[derive(Clone)]
pub struct Stop(Arc<Group>);
impl Stop {
    pub fn now(&self) {
        self.0.signal(Signal::Kill);
    }
}

/// One command, in a group of its own: ending it ends what it started.
pub fn run(command: &str, cwd: &Path, limit: Duration) -> Result<Running> {
    #[cfg(unix)]
    let mut c = {
        let mut c = system::command("sh");
        c.args(["-c", &format!("exec 2>&1\n{command}")]);
        c
    };
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = system::command("cmd");
        // cmd reads the line as the user wrote it: its quotes are not escaped
        c.raw_arg(format!("/d /s /c \"{command}\""));
        c
    };
    // a Forge started by a git hook must not send the command to another repo; and where this Forge has its data is not
    // for the command, which may be the tests of Forge itself
    for name in system::env()
        .keys()
        .filter(|k| k.starts_with("GIT_") || k.starts_with("FORGE_"))
    {
        c.env_remove(name);
    }
    let from = Instant::now();
    let mut child = c
        .env_remove(NOT_FOR_AGENTS)
        .env("CI", "1") // no watch mode and no question
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Error::new(Code::Unavailable, format!("the command did not start: {e}")))?;
    let output = Arc::new(Mutex::new(String::new()));
    let (reading, read) = mpsc::channel::<()>();
    let take = |mut from: Box<dyn Read + Send>| {
        let (output, reading) = (output.clone(), reading.clone());
        system::spawn(move || {
            let (mut piece, mut rest) = ([0; 8192], Vec::new());
            while let Ok(n @ 1..) = from.read(&mut piece) {
                rest.extend_from_slice(&piece[..n]);
                let mut output = held(&output);
                output.push_str(&decoded(&mut rest));
                // a byte is at most one unit: this keeps twice what is shown, and seldom copies
                if output.len() > TAIL * 12 {
                    *output = tail(&output, TAIL * 2).to_string();
                }
            }
            held(&output).push_str(&String::from_utf8_lossy(&rest));
            drop(reading);
        });
    };
    // cmd has no way to join them for the whole line, and errors that nobody reads would stop the command
    child.stdout.take().into_iter().for_each(|x| take(Box::new(x)));
    child.stderr.take().into_iter().for_each(|x| take(Box::new(x)));
    drop(reading);

    let group = Arc::new(Group::new(child.id()));
    let (tell, end) = mpsc::channel();
    let its = group.clone();
    system::spawn(move || {
        let (done, ended) = mpsc::channel();
        let guarded = its.clone();
        system::spawn(move || {
            let code = collect(&guarded, &mut child, &read);
            let _ = done.send(code);
        });
        let mut late = false;
        let code = ended.recv_timeout(limit).unwrap_or_else(|_| {
            late = true;
            its.signal(Signal::Kill);
            ended.recv().unwrap_or_default()
        });
        let output = held(&output);
        // the colors of a terminal
        let plain = re!(r"\x1b\[[0-9;?]*[A-Za-z]").replace_all(tail(&output, TAIL * 2), "");
        let _ = tell.send(Ran {
            ok: code == Some(0),
            seconds: (from.elapsed().as_secs_f64() * 10.0).round() / 10.0,
            output: tail(&plain, TAIL).to_string(),
            late,
        });
    });
    Ok(Running { end, stop: Stop(group) })
}

/// The whole characters of what was read, leaving the start of one that is still coming.
fn decoded(bytes: &mut Vec<u8>) -> String {
    let start = bytes.len().saturating_sub(3);
    let cut = (start..bytes.len()).find(|at| {
        let needs = match bytes[*at] {
            0xc0..=0xdf => 2,
            0xe0..=0xef => 3,
            0xf0..=0xf7 => 4,
            _ => 1,
        };
        at + needs > bytes.len()
    });
    let rest = bytes.split_off(cut.unwrap_or(bytes.len()));
    let whole = std::mem::replace(bytes, rest);
    String::from_utf8(whole).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

/// The last `max` UTF-16 units, never half a character.
fn tail(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > max {
            return &s[at + c.len_utf8()..];
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_does_not_know_where_the_data_is() {
        let mut env = (*system::env()).clone();
        for name in ["FORGE_HOME", "FORGE_DATA_FILE", "GIT_DIR"] {
            env.insert(name.into(), "of-the-user".into());
        }
        env.insert("OF_THE_PROJECT".into(), "kept".into());
        let dir = std::env::temp_dir();
        let said = system::with_env(env.into(), || {
            let all = if cfg!(windows) { "set" } else { "env" };
            run(all, &dir, Duration::from_secs(30)).unwrap().end.recv().unwrap()
        });
        assert!(
            said.ok && said.output.contains("OF_THE_PROJECT=kept"),
            "{}",
            said.output
        );
        assert!(!said.output.contains("of-the-user"), "{}", said.output);
    }

    #[test]
    fn characters_that_come_in_pieces() {
        let mut rest = Vec::new();
        let mut out = String::new();
        for b in "é😀a".bytes().chain([0xff, b'b']) {
            rest.push(b);
            out.push_str(&decoded(&mut rest));
        }
        assert_eq!((out.as_str(), rest.len()), ("é😀a\u{fffd}b", 0));
        assert_eq!((tail("a😀b", 3), tail("a😀b", 2), tail("ab", 9)), ("😀b", "b", "ab"));
    }
}
