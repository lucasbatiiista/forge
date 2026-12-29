//! The commands of a repo: what it says of itself, and running them.

use std::{fs, path::PathBuf, time::Duration};

use forge_engine::flow::checks::{Ran, lock_files, read, run, said, suggest, test_files};
use serde_json::json;

fn place(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("forge-checks-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}
const LONG: Duration = Duration::from_secs(30);
fn ran(command: &str) -> Ran {
    let r = run(command, &std::env::temp_dir(), LONG).unwrap();
    r.end.recv_timeout(LONG).unwrap()
}

#[test]
fn they_come_from_what_the_repo_says() {
    let dir = place("suggest");
    let package = json!({ "scripts": { "test": "vitest run", "typecheck": "tsc", "lint": "biome" } });
    fs::write(dir.join("package.json"), package.to_string()).unwrap();
    fs::write(dir.join("bun.lock"), "").unwrap();
    let expected = json!({
        "prepare": "bun install --frozen-lockfile",
        "test": "bun run test",
        "checks": ["bun run typecheck", "bun run lint"],
    });
    assert_eq!(json!(suggest(&dir)), expected);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn files_and_what_an_agent_said() {
    let list = |f: &[&str]| f.iter().map(|f| f.to_string()).collect::<Vec<_>>();
    let files = list(&[
        "src/a.ts",
        "tests/a.ts",
        "a.test.ts",
        "x/LoginTest.kt",
        "go.sum",
        "a_test.go",
        "latest.md",
    ]);
    assert_eq!(
        test_files(&files),
        list(&["tests/a.ts", "a.test.ts", "x/LoginTest.kt", "a_test.go"])
    );
    assert_eq!(test_files(&files[..1]), files[..1]);
    assert_eq!(lock_files(&files), ["go.sum"]);
    let text = "Done.\n**COMMANDS: {\"test\": \"make test\"} `\nbye";
    assert_eq!(said(text), Some(json!({ "test": "make test" })));
    assert!(said("COMMANDS: {nope}").is_none() && said("none").is_none());
    assert_eq!(
        read(&json!({ "test": " a ", "checks": ["", null, "b"] }))
            .unwrap()
            .checks,
        ["b"]
    );
    assert!(read(&json!({ "test": "a\nb" })).is_err());
}

#[test]
fn a_command_says_how_it_went() {
    let r = ran(if cfg!(windows) {
        "echo \"a b\"& echo no>&2& exit 3"
    } else {
        "echo \"a b\"; echo no >&2; exit 3"
    });
    assert!(!r.ok && !r.late);
    assert!(r.output.contains("a b") && r.output.contains("no"), "{r:?}");
    let ci = ran(if cfg!(windows) { "echo %CI%" } else { "echo $CI" });
    assert!(ci.ok);
    assert_eq!(ci.output.trim(), "1");
    assert!(run("x", &std::env::temp_dir().join("no-such-folder"), LONG).is_err());
}

#[test]
fn a_late_one_ends() {
    let slow = if cfg!(windows) {
        "ping -n 30 127.0.0.1 >nul"
    } else {
        "echo a; sleep 30"
    };
    let r = run(slow, &std::env::temp_dir(), Duration::from_millis(500)).unwrap();
    let r = r.end.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(r.late && !r.ok, "{r:?}");
    let r = run(slow, &std::env::temp_dir(), LONG).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    r.stop.now();
    let ended = r.end.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(!ended.late && !ended.ok);
    r.stop.now(); // nothing left to stop
}

#[cfg(unix)]
#[test]
fn it_ends_with_everything_it_started_and_without_waiting_for_what_it_left() {
    let r = run("sleep 30 & sleep 30", &std::env::temp_dir(), LONG).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    r.stop.now();
    assert!(!r.end.recv_timeout(Duration::from_secs(5)).unwrap().ok);
    let r = ran("sleep 30 & echo hi; echo $! >&2");
    let pid = r.output.lines().nth(1).unwrap().parse().unwrap();
    assert!(r.ok && r.output.starts_with("hi\n") && r.seconds < 5.0, "{r:?}");
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
    assert!(!forge_engine::system::is_alive(pid) || stat.contains(") Z "));
}

#[cfg(unix)]
#[test]
fn a_long_output_keeps_its_end_without_colors() {
    let r = ran("yes 'á😀b' | head -c 900000; printf '\\033[31mlast\\033[0m'");
    assert!(r.output.ends_with("last"));
    assert_eq!(r.output.encode_utf16().count(), 12_000);
}
