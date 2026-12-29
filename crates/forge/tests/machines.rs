//! One Forge used from another, with the real programs: a stand-in for ssh runs the line it is given as another user, in a
//! folder of its own.
#![cfg(unix)]

mod common;

use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::PermissionsExt,
    path::Path,
    process::Stdio,
};

use common::{core, two::Two};
use serde_json::{Value, json};

fn names(v: &Value) -> Vec<&str> {
    let all = v["projects"].as_array().into_iter().flatten();
    all.filter_map(|p| p["id"].as_str()).collect()
}

#[test]
fn everything_happens_on_the_other_machine() {
    let two = Two::new();
    let added = two.data(&["machines", "add", "box", "--name", "Studio PC"]);
    assert_eq!((&added["id"], &added["system"]), (&json!("studio-pc"), &json!("unix")));
    assert!(two.data(&["machines", "check", "STUDIO pc"])["version"].is_string());

    let on = |rest: &[&str]| two.data(&[&["--machine", "Studio PC"], rest].concat());
    on(&["project", "create", "--name", "Loja", "--description", "Uma"]);
    assert_eq!(names(&on(&["project", "list"])), ["loja"]);
    assert!(names(&two.data(&["project", "list"])).is_empty());
    assert!(two.home_there().join("projects/loja").is_dir());

    // a file of here arrives there, byte by byte
    let file = two.there.path().join("Olá.bin");
    let bytes: Vec<u8> = (0..700_000_u32).map(|n| (n % 251) as u8).collect();
    fs::write(&file, &bytes).unwrap();
    let kept = on(&["file", "add", "loja", "--file", file.to_str().unwrap()]);
    let kept = two
        .home_there()
        .join("projects/loja/files")
        .join(kept["path"].as_str().unwrap());
    assert_eq!(fs::read(kept).unwrap(), bytes);

    // nothing opens on a screen that nobody sees
    assert_eq!(on(&["data", "folder"])["manager"], Value::Null);
    two.refusal(&["--machine", "studio-pc", "data", "open"]);
    two.refusal(&["--machine", "studio-pc", "setup"]);

    // ssh never asks, and the address is never an option
    let called = fs::read_to_string(two.there.path().join("called")).unwrap();
    assert!(
        called
            .lines()
            .all(|l| l.contains("BatchMode=yes") && l.contains(" -- box ")),
        "{called}"
    );

    two.data(&["machines", "rename", "studio-pc", "Desk"]);
    two.data(&["machines", "remove", "desk"]);
    assert_eq!(two.data(&["machines"])["machines"], json!([]));
    assert_eq!(two.refusal(&["--machine", "desk", "project", "list"]), "not-found");
    assert!(two.home_there().join("projects/loja").is_dir());
}

#[test]
fn a_machine_that_cannot_be_used_says_why() {
    let two = Two::new();
    assert_eq!(two.refusal(&["machines", "add", "closed"]), "needs-login");
    assert_eq!(two.refusal(&["machines", "add", "new"]), "host-key");
    assert_eq!(two.refusal(&["machines", "add", "bare"]), "not-installed");
    assert_eq!(two.refusal(&["machines", "add", "a b"]), "invalid");
    assert_eq!(two.data(&["machines"])["machines"], json!([]));
    // to install it there afterwards
    two.data(&["machines", "add", "bare", "--unchecked"]);
    assert_eq!(two.refusal(&["machines", "check", "bare"]), "not-installed");
    assert_eq!(two.refusal(&["machines", "add", "bare", "--unchecked"]), "invalid");
    // what a shell prints when it starts is not the channel
    two.data(&["machines", "add", "noisy"]);
    let relay = core().to_string_lossy().into_owned();
    let home = format!("FORGE_HOME={}", two.home_there().display());
    let said = two
        .command(&[
            "machines",
            "add",
            "--name",
            "Other way",
            "--json",
            "--via",
            "env",
            &home,
            &relay,
        ])
        .output()
        .unwrap();
    assert!(said.status.success(), "{}", String::from_utf8_lossy(&said.stdout));
    assert!(two.data(&["machines", "check", "other way"])["version"].is_string());
}

#[test]
fn an_agent_goes_to_another_machine_and_comes_back() {
    let two = Two::new();
    two.data(&["machines", "add", "box"]);
    two.data(&[
        "--machine",
        "box",
        "project",
        "create",
        "--name",
        "Loja",
        "--description",
        "Uma",
    ]);
    let mut child = two
        .command(&["mcp"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let (mut to, mut from) = (
        child.stdin.take().unwrap(),
        BufReader::new(child.stdout.take().unwrap()),
    );
    let mut tool = |name: &str, arguments: Value| {
        let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": arguments } });
        writeln!(to, "{ask}").unwrap();
        let mut line = String::new();
        from.read_line(&mut line).unwrap();
        let v: Value = serde_json::from_str(&line).unwrap();
        (
            v["result"]["isError"] == true,
            v["result"]["content"][0]["text"].to_string(),
        )
    };
    assert!(tool("list_machines", json!({})).1.contains("box"));
    assert!(!tool("list_projects", json!({})).1.contains("Loja"));
    assert!(tool("use_machine", json!({ "machine": "nobody" })).0);
    assert!(!tool("use_machine", json!({ "machine": "box" })).0);
    assert!(tool("list_projects", json!({})).1.contains("Loja"));
    assert!(tool("reveal_file", json!({ "project": "loja" })).0);
    assert!(!tool("use_machine", json!({ "machine": "here" })).0);
    assert!(!tool("list_projects", json!({})).1.contains("Loja"));
    drop(to);
    child.wait().unwrap();
}

#[test]
fn an_agent_of_the_other_machine_is_opened_in_this_terminal() {
    let two = Two::new();
    let user = two.there.path().join("box");
    let agents = user.join("agents"); // only the user's shell knows of it
    fs::create_dir_all(&agents).unwrap();
    fs::create_dir_all(user.join("loja")).unwrap();
    let claude = agents.join("claude");
    fs::write(&claude, "#!/bin/sh\necho \"agent in $(pwd)\"\n").unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(user.join(".bash_profile"), "export PATH=\"$HOME/agents:$PATH\"\n").unwrap();
    fs::write(
        user.join(".claude.json"),
        r#"{"mcpServers":{"forge":{"command":"forge-core"}}}"#,
    )
    .unwrap();
    two.data(&["machines", "add", "box"]);
    let on = |rest: &[&str]| {
        let mut c = two.command(&[&["--machine", "box"], rest].concat());
        let said = c.env("SHELL", "/bin/bash").output().unwrap();
        let text = String::from_utf8_lossy(&said.stdout).into_owned();
        assert!(said.status.success(), "{text}{}", String::from_utf8_lossy(&said.stderr));
        text
    };
    on(&["project", "create", "--name", "Loja", "--description", "Uma"]);
    let folder = user.join("loja");
    on(&["project", "save-settings", "loja", "--folder", folder.to_str().unwrap()]);
    on(&["intent", "create", "loja", "--idea", "Trocar o botão"]);
    let said = on(&["continue", "1", "--project", "loja", "--agent", "claude-code"]);
    assert!(
        said.contains(&format!("agent in {}", folder.canonicalize().unwrap().display())),
        "{said}"
    );
}

#[test]
fn the_engine_goes_on_when_the_connection_falls() {
    let two = Two::new();
    two.data(&["machines", "add", "box"]);
    let mut make = two.command(&[
        "--machine",
        "box",
        "project",
        "create",
        "--name",
        "Loja",
        "--description",
        "Uma",
    ]);
    assert!(make.env("FORGE_IDLE_MS", "5000").output().unwrap().status.success());
    let place =
        |home: &Path| -> Option<Value> { serde_json::from_slice(&fs::read(home.join("local/core.json")).ok()?).ok() };
    let mut watching = two
        .command(&[
            "--machine",
            "box",
            "file",
            "add",
            "loja",
            "--file",
            "-",
            "--name",
            "half.bin",
        ])
        .env("FORGE_IDLE_MS", "5000")
        .stdin(Stdio::piped()) // it never ends: the call is in the middle when the connection falls
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(700));
    let before = place(&two.home_there()).expect("an engine there");
    watching.kill().unwrap();
    watching.wait().unwrap();
    two.data(&["--machine", "box", "project", "list"]);
    assert_eq!(place(&two.home_there()).unwrap()["pid"], before["pid"]);
    assert!(!two.home_there().join("projects/loja/files/half.bin").exists());
}
