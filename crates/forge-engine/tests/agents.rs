//! Opening the user's agent. Which one, and the command of each system, are compared with the other engine
//! (`tests/scenarios/steps/talk-agents.jsonl`); here is what runs. No window is ever opened: there is no terminal in this machine.
#![cfg(unix)]

mod live_place;

use std::{fs, path::Path, process::Command};

use forge_engine::flow::agents::{self, AgentRun, On};
use live_place::*;
use serde_json::{Value, json};

#[test]
fn the_script_survives_spaces_and_quotes_and_deletes_itself() {
    with_place("script", |p| {
        let dir = p.root.join("it's a dir ");
        fs::create_dir(&dir).unwrap();
        let (script, out) = (dir.join("run.sh"), p.root.join("out"));
        let argv = [
            "/bin/sh",
            "-c",
            "pwd > \"$0\"; echo \"$1\" >> \"$0\"",
            out.to_str().unwrap(),
            "it's; $HOME",
        ];
        let text = agents::script_for(&argv.map(String::from), &p.root, &dir, On::Linux);
        fs::write(&script, text).unwrap();
        let ran = Command::new("/bin/sh")
            .arg(&script)
            .env("SHELL", "/usr/bin/true")
            .status();
        assert!(ran.unwrap().success());
        let said = fs::read_to_string(&out).unwrap();
        assert_eq!(said, format!("{}\nit's; $HOME\n", p.root.display()));
        assert!(!dir.exists());
    });
}

/// Runs in a process of its own, since the agent takes its place.
#[test]
#[ignore = "started by the test below"]
fn child() {
    let run: AgentRun = serde_json::from_str(&std::env::var("RUN").unwrap()).unwrap();
    std::process::exit(run.here().unwrap_or(99));
}
#[test]
fn it_runs_in_the_folder_with_one_message_and_leaves_with_its_code() {
    with_place("here", |p| {
        let r = &p.create();
        p.program(
            "claude",
            "#!/bin/sh\npwd > \"$ROOT/ran\"\nprintf '%s|' \"$#$CLAUDECODE\" \"$@\" >> \"$ROOT/ran\"\nexit 3\n",
        );
        let run = agents::agent_run(&p.home, None, "1", &Value::Null).unwrap();
        assert_eq!(run.agent.registered, Some(true));
        let code = |run: &AgentRun| {
            let mut c = Command::new(std::env::current_exe().unwrap());
            c.args(["--ignored", "--exact", "child", "--nocapture"]);
            c.envs(p.env.iter()).env("RUN", serde_json::to_string(run).unwrap());
            let out = c.output().unwrap();
            (out.status.code(), String::from_utf8_lossy(&out.stderr).into_owned())
        };
        let (exit, said) = code(&run);
        assert!(exit == Some(3) && !said.contains("could not read"), "{said}");
        let ran = fs::read_to_string(p.root.join("ran")).unwrap();
        let (cwd, args) = ran.split_once('\n').unwrap();
        assert_eq!(Path::new(cwd), p.root);
        assert!(
            args.starts_with("1|") && args.contains(&format!("intent {r} and project {P}")),
            "{args}"
        );
        let cmd = vec!["/not/there".into()];
        assert_eq!(code(&AgentRun { cmd, ..run }).0, Some(99));
        // settings that cannot be read are only a warning
        p.file(".claude.json", "{broken");
        let run = agents::agent_run(&p.home, Some(P), "1", &Value::Null).unwrap();
        let (exit, said) = code(&run);
        assert!(
            exit == Some(3) && said.contains("could not read Claude Code's config"),
            "{said}"
        );
    });
}

#[test]
fn with_no_terminal_the_command_is_there_to_copy() {
    with_place("none", |p| {
        let r = &p.create();
        let mut env = (*p.env).clone();
        // nothing of the system: neither its terminals nor those of Windows
        env.insert("PATH".into(), p.root.join("bin").display().to_string());
        let left = || {
            let all = fs::read_dir(std::env::temp_dir()).unwrap().flatten();
            all.filter(|e| e.file_name().to_string_lossy().starts_with("forge-open-"))
                .count()
        };
        let before = left();
        let opened = forge_engine::system::with_env(env.into(), || {
            agents::open_agent(&p.home, P, r, &json!("claude-code")).unwrap()
        });
        assert_eq!((opened.opened, opened.agent.as_str()), (false, "claude-code"));
        let line = format!(
            "FORGE_HOME={} {} continue {r} --project {P} --agent claude-code",
            p.home.display(),
            p.root.join("bin/engine").display()
        );
        assert_eq!(opened.command, line);
        assert_eq!(left(), before);
    });
}
