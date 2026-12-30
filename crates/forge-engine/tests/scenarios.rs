//! Lists of operations on a copy of the demo home, each compared with what was recorded: what every operation returned and
//! every file it left. `FORGE_WRITE=1 cargo test -p forge-engine --test scenarios` records them again; read the diff.
//! The answers were first recorded when they were the same, one by one, as those of the engine this one replaced.

#[path = "scenarios/ops/mod.rs"]
mod ops;
#[path = "scenarios/plain.rs"]
mod plain;

use forge_engine::clock;
use std::{
    collections::BTreeSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
    thread,
    time::{Duration, SystemTime},
};

const HOME: &str = "SCENARIO_HOME";
/// Every scenario runs on this day: how many days ago something was is part of the answers.
const DAY: jiff::civil::Date = jiff::civil::date(2026, 12, 29);

fn here() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/scenarios")
}

fn walk(dir: &Path, all: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).unwrap().flatten() {
        let path = e.path();
        if path.is_dir() {
            walk(&path, all)
        } else {
            all.push(path)
        }
    }
}
fn files(dir: &Path) -> Vec<PathBuf> {
    let mut all = Vec::new();
    walk(dir, &mut all);
    all.sort();
    all
}

fn copy(from: &Path, to: &Path) {
    let then = SystemTime::UNIX_EPOCH + Duration::from_secs(1_798_000_000);
    for file in files(from) {
        let there = to.join(file.strip_prefix(from).unwrap());
        fs::create_dir_all(there.parent().unwrap()).unwrap();
        fs::copy(&file, &there).unwrap();
        fs::File::options()
            .append(true)
            .open(&there)
            .unwrap()
            .set_modified(then)
            .unwrap();
    }
}

/// Code to read, and repos to find, beside the home.
fn code(place: &Path) {
    let write = |name: &str, text: &[u8]| {
        let file = place.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    };
    let lines = |n: usize| {
        (1..=n)
            .map(|i| format!("export const line{i} = {i}; // ação\n"))
            .collect::<String>()
    };
    write("hostname", b"a-computer\n");
    write("code/README.md", b"# Code\n");
    write("code/packages/core/package.json", b"{}\n");
    write("code/packages/core/README.md", b"nothing to export here\n");
    write(
        "code/packages/core/src/cli.ts",
        ("import { a } from \"./flow/agents.ts\";\n// ALREADY said\n".to_string() + &lines(40)).as_bytes(),
    );
    write(
        "code/packages/core/src/flow/agents.ts",
        b"import x from \"node:fs\";\nexport const a = x;\n",
    );
    write("code/packages/core/src/flow/build.ts", b"import x from \"node:os\";\n");
    write("code/packages/core/src/flow/turn.ts", b"export const already = true;\n");
    write("code/packages/core/src/mcp/tools.ts", lines(3000).as_bytes()); // more than one answer holds
    write(
        "code/packages/core/src/prompts/intents/start.md",
        "export: a ação\n".as_bytes(),
    );
    write("code/packages/core/ui/favicon.png", b"\x89PNG\r\n\x1a\n\0\0\0");
    write("code/packages/core/node_modules/typescript/package.json", b"{}\n");
    for (name, remote) in [
        ("web", "git@github.com:acme/web.git"),
        ("api", "https://gitlab.com/acme/back/api"),
    ] {
        let git = |args: &[&str]| {
            let done = Command::new("git")
                .arg("-C")
                .arg(place.join("code").join(name))
                .args(args)
                .output()
                .unwrap();
            assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
        };
        fs::create_dir_all(place.join("code").join(name)).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["remote", "add", "origin", remote]);
    }
}

/// Not a test: what each scenario runs, in a program of its own, since operations share what the program keeps in memory.
#[test]
fn child() {
    let Some(home) = env::var_os(HOME).map(PathBuf::from) else {
        return;
    };
    clock::stay_on(DAY);
    let steps = fs::read_to_string(env::var_os("SCENARIO_STEPS").unwrap()).unwrap();
    let place = home.parent().unwrap().to_string_lossy().replace('\\', "/");
    let steps = steps.replace("{place}", &place);
    fs::write(home.with_extension("today"), clock::day(&clock::now())).unwrap();
    fs::write(home.with_extension("answers"), ops::run(&home, &steps)).unwrap();
}

/// What an agent is told goes to a long text, over and over: of those only the start is kept, and whether they are the same.
fn short(answer: String) -> String {
    if answer.len() < 6000 {
        return answer;
    }
    let start: String = answer.chars().take(600).collect();
    let mark = answer.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{start}… ({} bytes, {mark:016x})", answer.len())
}

/// What a scenario returned and left, with what each run makes up (ids, dates, commits) told by its order.
fn told(name: &str) -> String {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/home");
    let temporary = tempfile::tempdir().unwrap();
    // it may be behind a link, or have a short name on Windows, and some answers give the real one
    let place = temporary.path().canonicalize().unwrap();
    let place = PathBuf::from(place.to_string_lossy().trim_start_matches(r"\\?\"));
    let home = place.join("home");
    copy(&fixture, &home);
    code(&place);
    let done = Command::new(env::current_exe().unwrap())
        .args(["--exact", "child"])
        .env(HOME, &home)
        .env("SCENARIO_STEPS", here().join("steps").join(format!("{name}.jsonl")))
        .env("TZ", "America/Sao_Paulo")
        .output()
        .unwrap();
    assert!(
        done.status.success(),
        "{name}: {}",
        String::from_utf8_lossy(&done.stdout)
    );
    let mut plain = plain::Plain::new(&fixture, &home);
    let mut out = String::new();
    let steps = fs::read_to_string(here().join("steps").join(format!("{name}.jsonl"))).unwrap();
    let answers = fs::read_to_string(home.with_extension("answers")).unwrap();
    for (step, answer) in ops::lines(&steps).zip(answers.lines()) {
        out += &short(plain.answer(step, answer));
        out.push('\n');
    }
    let mut left = BTreeSet::new();
    for file in files(&home) {
        let short = file.strip_prefix(&home).unwrap();
        let bytes = fs::read(&file).unwrap();
        if fs::read(fixture.join(short)).is_ok_and(|b| b == bytes)
            || short.components().any(|c| c.as_os_str() == ".git")
        {
            continue;
        }
        let text = match String::from_utf8(bytes) {
            Ok(text) => plain.text(&text),
            Err(e) => format!("({} bytes)", e.as_bytes().len()),
        };
        left.insert(format!(
            "--- {}\n{}\n",
            plain.text(&short.to_string_lossy().replace('\\', "/")),
            text.trim_end()
        ));
    }
    for file in files(&fixture) {
        let short = file.strip_prefix(&fixture).unwrap();
        if !home.join(short).exists() {
            left.insert(format!("--- {} is gone\n", short.display()));
        }
    }
    out + &left.into_iter().collect::<String>()
}

#[test]
fn every_scenario_ends_as_recorded() {
    if env::var_os(HOME).is_some() {
        return;
    }
    clock::stay_on(DAY);
    let mut names: Vec<String> = fs::read_dir(here().join("steps"))
        .unwrap()
        .flatten()
        .filter_map(|e| Some(e.file_name().to_str()?.strip_suffix(".jsonl")?.to_string()))
        .collect();
    names.sort();
    if cfg!(windows) {
        // paths of Unix are what the first is about, and the second has two folders that only differ in the case; the
        // agents of the others are scripts of a shell
        names.retain(|n| {
            n != "settings"
                && n != "agents-commands"
                && n != "flow-tools"
                && !n.starts_with("talk-")
                && !n.starts_with("build-")
        });
    }
    if cfg!(target_os = "macos") {
        names.retain(|n| n != "agents-commands"); // two folders that only differ in the case
    }
    let next = AtomicUsize::new(0);
    let write = env::var_os("FORGE_WRITE").is_some();
    let bad: Vec<String> = thread::scope(|s| {
        let workers = thread::available_parallelism().map_or(4, |n| n.get().min(8));
        let all: Vec<_> = (0..workers)
            .map(|_| {
                s.spawn(|| {
                    let mut bad = Vec::new();
                    while let Some(name) = names.get(next.fetch_add(1, Ordering::Relaxed)) {
                        let file = here().join("expected").join(format!("{name}.txt"));
                        let mut now = told(name);
                        if write {
                            // the clock of a virtual machine can go back in the middle: two that agree are right
                            loop {
                                let again = told(name);
                                if again == now {
                                    break;
                                }
                                now = again;
                            }
                            fs::create_dir_all(file.parent().unwrap()).unwrap();
                            fs::write(&file, &now).unwrap();
                            continue;
                        }
                        let then = fs::read_to_string(&file).unwrap_or_default();
                        // here too the clock can go back, and the newest is then another
                        for _ in 0..3 {
                            if now == then {
                                break;
                            }
                            now = told(name);
                        }
                        if let Some(n) = parted(&then, &now) {
                            bad.push(format!(
                                "{name}, line {}\n  recorded {}\n  now      {}",
                                n + 1,
                                around(&then, &now, n),
                                around(&now, &then, n)
                            ));
                        }
                    }
                    bad
                })
            })
            .collect();
        all.into_iter().flat_map(|w| w.join().unwrap()).collect()
    });
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

fn parted(a: &str, b: &str) -> Option<usize> {
    let lines = a.lines().count().max(b.lines().count());
    (0..lines).find(|n| a.lines().nth(*n) != b.lines().nth(*n))
}

/// The line, from a little before where it parts from the other.
fn around(text: &str, other: &str, n: usize) -> String {
    let (a, b) = (
        text.lines().nth(n).unwrap_or("(nothing)"),
        other.lines().nth(n).unwrap_or_default(),
    );
    let same = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
    a.chars().skip(same.saturating_sub(100)).take(400).collect()
}
