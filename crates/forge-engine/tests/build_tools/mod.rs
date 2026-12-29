//! Stand-ins for the programs a construction starts, and a PATH that has nothing else: the real agents, `gh` and `glab` are
//! never found. The tests and the comparison between engines (`examples/probe`) use the same ones.
#![allow(dead_code)]

use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
};

use forge_engine::system::{self, Env};
use serde_json::{Value, json};

const CLAUDE: &str = include_str!("claude.sh");
const HOST: &str = include_str!("host.sh");
const SSH: &str = include_str!("ssh.sh");
/// What the stand-ins and the commands of a test need of the system.
const NEEDS: [&str; 16] = [
    "sh", "cat", "sed", "basename", "dirname", "git", "grep", "sleep", "mkdir", "cp", "rm", "touch", "ln", "test",
    "true", "false",
];
/// The moves of who was given none.
const ROLES: [&str; 7] = [
    "tests",
    "code",
    "review-spec",
    "review-code",
    "review-tests",
    "whole-spec",
    "whole-code",
];

/// Written by another process: a script this one still had open to write could not be run.
fn program(path: &Path, text: &str) {
    let mut c = Command::new("/bin/sh");
    c.args(["-c", "cat > \"$0\" && chmod 755 \"$0\""]).arg(path);
    let mut c = c.stdin(Stdio::piped()).spawn().expect("sh");
    std::io::Write::write_all(&mut c.stdin.take().expect("its input"), text.as_bytes()).expect("the script");
    assert!(c.wait().expect("sh").success());
}
pub fn put(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().expect("a folder")).expect("the folder");
    fs::write(file, text).expect("the file");
}

/// The programs in `<root>/bin`, with `<root>/me` as the user's home. `hosts`: which of `gh` and `glab` there are.
#[cfg(unix)]
pub fn install(root: &Path, hosts: &[&str]) -> Env {
    let bin = root.join("bin");
    fs::create_dir_all(&bin).expect("the folder");
    for name in NEEDS {
        let real = ["/usr/bin", "/bin"].map(|d| Path::new(d).join(name));
        let real = real.iter().find(|p| p.exists()).expect("the program");
        if !bin.join(name).exists() {
            std::os::unix::fs::symlink(real, bin.join(name)).expect("the link");
        }
    }
    program(&bin.join("claude"), CLAUDE);
    program(&bin.join("ssh"), SSH);
    for host in hosts {
        program(&bin.join(host), HOST);
    }
    let me = root.join("me");
    put(
        &me.join(".gitconfig"),
        "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = trunk\n",
    );
    let mut env = (*system::env()).clone();
    let me = me.display().to_string();
    for (k, v) in [
        ("PATH", bin.display().to_string()),
        ("HOME", me.clone()),
        ("XDG_CONFIG_HOME", me),
    ] {
        env.insert(k.into(), v);
    }
    Arc::new(env)
}

/// What each role does from here on, turn after turn; the last move is done again. A move: `files` to write, what to `say`, or how to
/// `fail`; `wait`: until it is stopped.
pub fn plays(root: &Path, plan: &Value) {
    for old in ["moves", "asked"] {
        let _ = fs::remove_dir_all(root.join(old));
    }
    fs::create_dir_all(root.join("asked")).expect("the folder");
    for role in ROLES {
        let none = Vec::new();
        let given = plan[role].as_array().unwrap_or(&none);
        let moves = std::iter::once(&Value::Null).chain(given);
        for (n, m) in moves.enumerate() {
            let at = root.join("moves").join(role).join(n.to_string());
            let line = |v: Value| {
                let mut o = json!({ "session_id": "@SESSION@" });
                o.as_object_mut()
                    .expect("an object")
                    .extend(v.as_object().expect("an object").clone());
                format!("{o}\n")
            };
            let content = |v: Value| line(json!({ "type": "assistant", "message": { "content": [v] } }));
            let result = |bad: bool, text: &str| {
                line(json!({ "type": "result", "subtype": "success", "is_error": bad, "result": text }))
            };
            put(
                &at.join("begin"),
                &line(json!({ "type": "system", "subtype": "init", "apiKeySource": "none" })),
            );
            if m["wait"] == true {
                put(&at.join("wait"), "");
            }
            if let Some(why) = m["fail"].as_str() {
                put(&at.join("end"), &result(true, why));
                continue;
            }
            let mut end = String::new();
            for (file, text) in m["files"].as_object().into_iter().flatten() {
                put(&at.join("files").join(file), text.as_str().expect("a text"));
                let input = json!({ "file_path": format!("@CWD@/{file}") });
                end += &content(json!({ "type": "tool_use", "name": "Write", "input": input }));
            }
            let reads = role.starts_with("review") || role.starts_with("whole");
            let none = if reads {
                r#"{"findings": [], "risk": ""}"#
            } else {
                "done"
            };
            let said = m["say"].as_str().unwrap_or(none);
            end += &content(json!({ "type": "text", "text": said }));
            put(&at.join("end"), &(end + &result(false, said)));
        }
    }
}
