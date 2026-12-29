//! The commands, with the real programs: what they print, their exit codes and the envelope.

mod common;

use std::fs;

use common::Home;
use serde_json::json;

#[test]
fn a_task_from_start_to_trash_and_back() {
    let home = Home::demo();
    let task = home.data(&[
        "task",
        "create",
        "--project",
        "Finannze",
        "--title",
        "Ação",
        "--labels",
        "a",
        "--labels",
        "b",
        "--priority",
        "high",
    ]);
    assert_eq!((&task["title"], &task["labels"]), (&json!("Ação"), &json!(["a", "b"])));
    let id = task["id"].as_str().unwrap();

    // the needed ones go in order, without their flags
    let changed = home.data(&[
        "task",
        "update",
        "finannze",
        id,
        "--no-labels",
        "--priority",
        "null",
        "--body",
        "x",
    ]);
    assert_eq!((&changed["labels"], &changed["priority"]), (&json!([]), &json!(null)));

    let gone = home.forge(&["task", "delete", "finannze", id]);
    assert_eq!(gone.code, 0, "{}", gone.err);
    let back = gone
        .err
        .split("bring it back: forge ")
        .nth(1)
        .expect("how to restore")
        .trim();
    let back: Vec<&str> = back.split(' ').collect();
    assert_eq!(home.forge(&back).code, 0, "{back:?}");
    assert_eq!(home.data(&["task", "list", "finannze"])["tasks"][0]["id"], id);
}

#[test]
fn a_note_goes_through_a_pipe_whole() {
    let home = Home::demo();
    let text = "# Olá\r\n\r\n\ttab, sem fim";
    let made = home.forge_with(
        &["note", "create", "finannze", "Ideia.md", "--body", "-", "--json"],
        text.as_bytes(),
    );
    assert_eq!(made.code, 0, "{}", made.out);
    let path = made.json()["data"]["path"].as_str().unwrap().to_string();
    assert_eq!(home.data(&["note", "get", "finannze", &path])["body"], text);
    let shown = home.forge(&["note", "get", "finannze", &path]);
    assert!(shown.out.contains("# Olá\n\n\ttab, sem fim"), "{}", shown.out);

    // the deletion says how to restore it with every field the action needs
    let gone = home.forge(&["note", "delete", "finannze", &path]);
    assert!(gone.err.contains(&format!("--path {path}")), "{}", gone.err);
}

#[test]
fn files_come_and_go() {
    let home = Home::demo();
    let dir = tempfile::tempdir().unwrap();
    let bytes: Vec<u8> = (0..700_000u32).map(|n| (n % 251) as u8).collect();
    fs::write(dir.path().join("a.bin"), &bytes).unwrap();
    // a path from the folder of the terminal
    let mut add = home.command(&["file", "add", "finannze", "--file", "a.bin", "--json"]);
    let added = add.current_dir(dir.path()).output().unwrap();
    assert!(added.status.success(), "{}", String::from_utf8_lossy(&added.stdout));
    let sent = home.forge_with(
        &["file", "add", "finannze", "--file", "-", "--name", "b.bin", "--json"],
        &bytes,
    );
    assert_eq!(sent.json()["data"]["size"], bytes.len());

    let out = dir.path().join("out.bin");
    let kept = home.data(&["file", "read", "finannze", "b.bin", "--out", &out.to_string_lossy()]);
    assert_eq!(kept["size"], bytes.len());
    assert_eq!(fs::read(&out).unwrap(), bytes);
    let piped = home.command(&["file", "read", "finannze", "a.bin"]).output().unwrap();
    assert_eq!(piped.stdout, bytes);

    // nothing is left of one that does not exist, and none waits for bytes that nobody sends
    let nope = dir.path().join("nope.bin");
    assert_eq!(
        home.forge(&["file", "read", "finannze", "nope", "--out", &nope.to_string_lossy()])
            .code,
        1
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    assert_eq!(home.forge(&["file", "add", "finannze"]).code, 2);
    assert_eq!(home.forge(&["project", "set-image", "finannze"]).code, 2);
    assert_eq!(
        home.forge_with(&["file", "add", "finannze", "--file", "-"], b"x").code,
        2
    );
    assert_eq!(home.forge(&["file", "read", "finannze", "a.bin", "--json"]).code, 2);
}

#[test]
fn what_is_refused_says_why_and_how() {
    let home = Home::demo();
    let refused = home.forge(&["task", "list", "nope", "--json"]);
    assert_eq!(refused.code, 1);
    let v = refused.json();
    assert_eq!(
        (&v["schema"], &v["ok"], &v["error"]["code"]),
        (&json!(1), &json!(false), &json!("not-found"))
    );

    for (args, says) in [
        (vec!["taks", "list"], "task"),
        (vec!["task", "creat", "x"], "create"),
        (vec!["task", "create", "finannze", "--titel", "x"], "--title"),
        (vec!["task", "create"], "--project"),
        (vec!["task"], "forge task create"),
        (vec!["home", "layout"], "app"),
        (vec!["--nope"], "--nope"),
        (vec!["overview", "--jsn"], "--json"),
        (vec!["mcp", "instal"], "install"),
    ] {
        let said = home.forge(&args);
        assert_eq!(said.code, 2, "{args:?}: {}", said.err);
        assert!(said.err.contains(says) && said.out.is_empty(), "{args:?}: {}", said.err);
    }
    let usage = home.forge(&["task", "create", "--json"]);
    assert_eq!((usage.code, &usage.json()["error"]["code"]), (2, &json!("usage")));
}

#[test]
fn without_the_engine_it_says_so() {
    let home = Home::demo();
    let mut c = home.command(&["project", "list", "--json"]);
    let said = c.env("FORGE_CORE", "/not/there").output().unwrap();
    assert_eq!(said.status.code(), Some(3));
    let v: serde_json::Value = serde_json::from_slice(&said.stdout).unwrap();
    assert_eq!(v["error"]["code"], "not-started");
    assert!(v["error"]["hint"].as_str().is_some_and(|h| h.contains("forge-core")));
    // what does not need it still answers
    let help = home
        .command(&["--help"])
        .env("FORGE_CORE", "/not/there")
        .output()
        .unwrap();
    assert!(help.status.success() && String::from_utf8_lossy(&help.stdout).contains("forge overview"));
}

#[test]
fn the_version_starts_nothing() {
    let home = Home::empty();
    let said = home.forge(&["--version"]);
    assert_eq!(
        (said.code, said.out.as_str()),
        (0, concat!("forge ", env!("CARGO_PKG_VERSION"), "\n"))
    );
    assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
    home.data(&["area", "list"]);
    assert!(home.data(&["version"])["engine"]["pid"].is_number());
}

#[test]
fn help_is_at_every_level() {
    let home = Home::demo();
    let all = home.forge(&["--help"]).out;
    assert!(all.contains("forge task") && all.contains("forge completions"), "{all}");
    assert!(
        home.forge(&["task", "--help"])
            .out
            .contains("forge task create <project>")
    );
    let one = home.forge(&["task", "create", "--help"]);
    assert_eq!(one.code, 0);
    assert!(
        one.out.contains("--priority <high|medium|low>") && one.out.contains("null"),
        "{}",
        one.out
    );
    assert_eq!(home.forge(&["help", "task", "create"]).out, one.out);
    let mut pt = home.command(&["task", "create", "--help"]);
    let pt = pt.env("FORGE_LANG", "pt").output().unwrap();
    assert!(String::from_utf8_lossy(&pt.stdout).contains("obrigatório"));
}

#[test]
fn the_overview_is_for_a_person_or_a_program() {
    let home = Home::demo();
    // without a terminal, forge alone is the overview
    let text = home.forge(&[]);
    assert_eq!(text.code, 0);
    assert!(
        text.out.contains("Active (4/4)") && !text.out.contains('\x1b'),
        "{}",
        text.out
    );
    assert_eq!(home.data(&["overview"])["machine"]["name"], "work laptop");
}

#[cfg(unix)]
#[test]
fn other_programs_take_their_arguments_as_they_are() {
    use std::os::unix::fs::PermissionsExt;
    let home = Home::empty();
    let fake = home.path().join("fake");
    fs::write(&fake, "#!/bin/sh\necho \"$@\"\ncat\nexit 7\n").unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
    for (args, want) in [
        (&["setup", "--app"][..], "setup --app\n"),
        (&["mcp", "--page"], "mcp --page\n"),
        (&["continue", "--help"], "continue --help\n"),
        (
            &["continue", "0012", "--project", "shop", "--agent", "codex"],
            "continue 0012 --project shop --agent codex\n",
        ),
    ] {
        let said = home.command(args).env("FORGE_CORE", &fake).output().unwrap();
        assert_eq!(
            (said.status.code(), &*String::from_utf8_lossy(&said.stdout)),
            (Some(7), want)
        );
    }
    // the window: missing, one that cannot open, and one that does
    let mut none = home.command(&["app"]);
    let none = none
        .env_remove("WSL_DISTRO_NAME")
        .env("FORGE_APP", "/not/there")
        .output()
        .unwrap();
    assert_eq!(none.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&none.stderr).contains("forge setup --app"));
    let bad = home.command(&["app"]).env("FORGE_APP", &fake).output().unwrap();
    assert_eq!(bad.status.code(), Some(3));
    assert!(
        home.command(&["app"])
            .env("FORGE_APP", "/usr/bin/true")
            .status()
            .unwrap()
            .success()
    );
}

#[cfg(unix)]
#[test]
fn the_shell_completes_from_the_definitions() {
    let home = Home::demo();
    let script = home.forge(&["completions", "bash"]).out;
    let ask = |line: &str| {
        let words: Vec<String> = line.split(' ').map(|w| format!("'{w}'")).collect();
        let test = format!(
            "{script}\nCOMP_WORDS=({})\nCOMP_CWORD={}\n_forge\necho \"${{COMPREPLY[@]}}\"",
            words.join(" "),
            words.len() - 1
        );
        let said = std::process::Command::new("bash").args(["-c", &test]).output().unwrap();
        assert!(said.stderr.is_empty(), "{}", String::from_utf8_lossy(&said.stderr));
        String::from_utf8_lossy(&said.stdout).trim().to_string()
    };
    assert_eq!(ask("forge tas"), "task");
    assert_eq!(ask("forge task cre"), "create");
    assert_eq!(ask("forge task create --pri"), "--priority");
    assert_eq!(ask("forge task create --priority "), "high medium low");
    assert_eq!(ask("forge task create loja --priority m"), "medium");
    assert_eq!(home.forge(&["completions", "tcsh"]).code, 2);
}

#[test]
fn no_line_of_a_list_goes_past_the_width() {
    let home = Home::demo();
    let long = "Export the monthly transactions as a file, with the filters of the screen and the totals ".repeat(4);
    let title = &long[..180];
    let code = home.path().join("code");
    fs::create_dir(&code).unwrap();
    home.data(&[
        "project",
        "save-settings",
        "finannze",
        "--folder",
        &code.to_string_lossy(),
    ]);
    home.data(&["intent", "create", "finannze", "--idea", &long, "--title", &title[..70]]);
    let task = [
        "task",
        "create",
        "finannze",
        "--title",
        title,
        "--body",
        &long,
        "--labels",
        "review",
        "--due",
        "2027-01-08",
    ];
    home.data(&task);
    home.data(&[
        "note",
        "create",
        "finannze",
        &format!("{}.md", &title[..70]),
        "--body",
        &long,
    ]);

    for list in [
        &["intent", "list"][..],
        &["project", "list"],
        &["task", "list", "finannze"],
        &["note", "list", "finannze"],
        &["file", "list", "finannze"],
        &["project", "activity", "finannze"],
        &["home", "activity"],
        &["home", "notes"],
        &["home", "tasks"],
        &["area", "list"],
        &["trash", "list", "finannze"],
        &["agent", "list"],
    ] {
        let said = home.forge(list);
        assert_eq!(said.code, 0, "{list:?}: {}", said.err);
        for line in said.out.lines() {
            assert!(line.chars().count() <= 100, "{list:?}: {line}");
        }
    }
    let shown = home.forge(&["intent", "list"]).out;
    for word in [
        "number",
        "needs you",
        "0001",
        "finannze",
        "triage: pending",
        "Export the monthly",
    ] {
        assert!(shown.contains(word), "no {word} in:\n{shown}");
    }
    // for a program, everything
    assert!(home.data(&["intent", "list"])[0]["stages"].as_array().unwrap().len() > 3);
}

/// The engine that a command starts gets no copy of any output around it, or whoever reads that waits until it leaves.
#[cfg(windows)]
#[test]
fn what_reads_a_command_ends_with_it() {
    use std::{os::windows::process::CommandExt, process::Command, sync::mpsc, time::Duration};
    let home = Home::demo();
    let (tell, told) = mpsc::channel();
    let mut c = Command::new("cmd");
    c.raw_arg(format!(
        "/d /c \"\"{}\" project list | C:\\Windows\\System32\\findstr finannze\"",
        env!("CARGO_BIN_EXE_forge")
    ));
    c.envs(home.environment())
        .env("FORGE_IDLE_MS", "60000") // still there when the command ends
        .stdin(std::process::Stdio::null());
    std::thread::spawn(move || tell.send(c.output().unwrap()));
    let said = told.recv_timeout(Duration::from_secs(15));
    let left = Command::new(common::core())
        .arg("leave")
        .envs(home.environment())
        .status()
        .unwrap();
    assert!(left.success());
    let said = said.expect("it ended before the engine");
    let err = String::from_utf8_lossy(&said.stderr);
    assert!(String::from_utf8_lossy(&said.stdout).contains("finannze"), "{err}");
}
