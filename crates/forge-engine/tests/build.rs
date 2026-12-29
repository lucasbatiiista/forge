//! The construction, against a repo of its own and a stand-in for `claude` that does what the test says for each turn.
#![cfg(unix)]

mod build_tools;
#[path = "build_tools/scene.rs"]
mod scene;

use std::{fs, time::Instant};

use forge_engine::flow::{
    build::{build_view, close_build, decide_unit, set_build_mode, start_build, stop_build},
    intents::cancel_intent,
    plan::propose_plan,
    types::{BlockWhy, BuildRole, BuildStep, StageId, State, Status, WaitingFor},
};
use scene::*;
use serde_json::json;

#[test]
fn each_unit_goes_through_its_steps_and_the_users_folder_stays_as_it_was() {
    scene("whole", |s| {
        s.code();
        let before = s.mine();
        s.plays(json!({ "tests": [red()], "code": [base(), sum()] }));
        let r = s.planned(&two());
        assert_eq!(s.intent(&r).stage.state, State::Pending);
        let i = s.start(&r, &json!({ "commands": commands() }));
        assert_eq!((i.stage.id, i.stage.state), (StageId::Closing, State::Waiting));
        assert_eq!(i.stage.waiting_for, Some(WaitingFor::Evaluation));
        let c = i.construction.unwrap();
        assert_eq!((c.done, c.total, c.running), (2, 2, false));
        assert_eq!(s.git(&["show", &format!("{}:sum.txt", c.own.branch)]), "3");
        assert_eq!(s.mine(), before);
        // only the closing's folder is left, for the user to try the whole
        assert_eq!(s.git(&["worktree", "list"]).lines().count(), 2);
        let writers = s.roles().into_iter().filter(|r| r == "tests" || r == "code");
        assert_eq!(writers.collect::<Vec<_>>(), ["code", "tests", "code"]);
        // who builds has no command and no tool of Forge; who reviews only reads
        let args = s.asked("code-1.args");
        for has in [
            "--restricted\0",
            "--tools\0Read,Glob,Grep,Edit,Write\0",
            "{\"mcpServers\":{}}\0",
        ] {
            assert!(args.contains(has), "{has}");
        }
        assert!(!args.contains("--allowedTools") && !args.contains("--add-dir"));
        assert!(s.asked("review-code-1.args").contains("--tools\0Read,Glob,Grep\0"));
        assert!(s.asked("code-1.cwd").contains(&format!("local/worktrees/{P}/{r}/base")));
        close_build(&s.home, P, &r).unwrap();
        assert_eq!(s.git(&["worktree", "list"]).lines().count(), 1);
    });
}

#[test]
fn what_commands_leave_is_not_in_the_work() {
    scene("noisy", |s| {
        s.code();
        s.git(&["switch", "-q", "main"]);
        s.write(".gitignore", "deps/\n");
        s.write("config.json", "{}");
        s.git(&["add", ".gitignore", "config.json"]);
        s.git(&["commit", "-qm", "config"]);
        let before = s.mine();
        s.plays(json!({ "tests": [red()], "code": [base(), { "files": { "sum.txt": "2" } }, sum()] }));
        let r = s.planned(&two());
        let noisy = format!(
            "test -e gen/out.js && test -e deps/x && test ! -e report.txt; r=$?; echo 1 > report.txt; echo 1 >> config.json; [ $r = 0 ] || exit 1; {TEST}"
        );
        let prepare = "mkdir -p gen deps; echo 1 > gen/out.js; echo 1 > deps/x; echo 2 > config.json";
        let c = json!({ "prepare": prepare, "test": noisy, "checks": [] });
        let i = s.start(&r, &json!({ "commands": c }));
        let branch = i.construction.unwrap().own.branch;
        assert_eq!(s.unit(&r, "sum").attempt, 2);
        // in the same conversation, only what failed
        assert!(s.asked("code-3.args").contains("--resume"));
        assert!(!s.asked("code-3.text").contains("Build this work unit"));
        assert_eq!(
            s.git(&["ls-tree", "-r", "--name-only", &branch])
                .lines()
                .collect::<Vec<_>>(),
            [
                ".gitignore",
                "base.txt",
                "config.json",
                "old.test.sh",
                "old.txt",
                "sum.test.sh",
                "sum.txt"
            ]
        );
        assert_eq!(s.git(&["show", &format!("{branch}:config.json")]), "{}");
        assert_eq!(s.mine(), before);
    });
}

#[test]
fn the_repos_hooks_do_not_run_and_nothing_is_signed() {
    scene("hooks", |s| {
        s.code();
        let hook = format!("#!/bin/sh\necho x > '{}/hooked'\nexit 1\n", s.root.display());
        for name in [
            "pre-commit",
            "commit-msg",
            "post-checkout",
            "post-commit",
            "reference-transaction",
        ] {
            let file = s.repo.join(".git/hooks").join(name);
            build_tools::put(&file, &hook);
            fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        }
        s.git(&["config", "commit.gpgsign", "true"]);
        s.git(&["config", "gpg.program", "false"]);
        s.plays(json!({ "tests": [red()], "code": [base(), sum()] }));
        let i = s.start(&s.planned(&two()), &json!({ "commands": commands() }));
        assert_eq!(i.construction.unwrap().done, 2);
        assert!(!s.root.join("hooked").exists());
    });
}

#[test]
fn a_check_that_already_fails_stops_it_until_the_code_is_right() {
    scene("baseline", |s| {
        s.code();
        s.git(&["switch", "-q", "main"]);
        s.write("old.test.sh", "echo broken; exit 1");
        s.git(&["commit", "-qam", "break"]);
        s.plays(json!({ "tests": [red()], "code": [base(), sum()] }));
        let r = s.planned(&two());
        assert_eq!(
            s.start(&r, &json!({ "commands": commands() })).stage.state,
            State::Blocked
        );
        let block = s.unit(&r, "base").block.unwrap();
        assert_eq!(block.why, BlockWhy::Baseline);
        assert!(block.detail.contains("broken"));
        assert!(s.roles().is_empty());
        s.write("old.test.sh", "true");
        s.git(&["commit", "-qam", "mend"]);
        assert_eq!(s.start(&r, &json!({})).construction.unwrap().done, 2);
    });
}

#[test]
fn stop_ends_the_agent_and_going_on_takes_the_same_step_again() {
    scene("stop", |s| {
        s.code();
        s.plays(json!({ "tests": [red()], "code": [base(), { "wait": true }, sum()] }));
        let r = s.planned(&two());
        let from = Instant::now();
        let started = start_build(&s.home, P, &r, &json!({ "commands": commands() }), &ui()).unwrap();
        // it answers at once, and already says so
        assert_eq!(started.intent.stage.state, State::Running);
        assert!(started.intent.construction.as_ref().unwrap().running);
        assert!(from.elapsed().as_secs() < 3);
        until(|| s.roles().iter().filter(|x| *x == "code").count() == 2);
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert!(v.running && !v.stopping);
        assert_eq!((v.now[0].unit.as_str(), v.now[0].role), ("sum", BuildRole::Code));
        let plan = json!({ "units": two(), "base": 1, "spec": 1 });
        let refused = propose_plan(&s.home, P, &r, &plan, &agent()).unwrap_err();
        assert!(refused.message.contains("stop the construction"), "{}", refused.message);
        let again = start_build(&s.home, P, &r, &json!({}), &ui()).err().unwrap();
        assert!(again.message.contains("already building"));
        stop_build(&s.home, P, &r).unwrap();
        started.wait();
        assert_eq!(s.intent(&r).stage.state, State::Pending);
        let u = s.unit(&r, "sum");
        assert_eq!((u.state, u.step, u.attempt), (State::Pending, BuildStep::Code, 1));
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert!(!v.running && v.now.is_empty());
        assert_eq!(s.start(&r, &json!({})).construction.unwrap().done, 2);
        assert_eq!(s.roles().iter().filter(|x| *x == "tests").count(), 1);
    });
}

#[test]
fn stop_reaches_the_reviewers_and_the_commands() {
    scene("stop-all", |s| {
        s.code();
        let wait = json!([{ "wait": true }, {}]);
        s.plays(json!({ "code": [base()], "review-spec": wait, "review-code": wait, "review-tests": wait }));
        let r = s.planned(&json!([unit(json!({ "key": "base", "criteria": ["C1", "C2"] }))]));
        let slow = json!({ "commands": { "prepare": "", "test": "", "checks": ["test ! -e base.txt || sleep 30"] } });
        let started = start_build(&s.home, P, &r, &slow, &ui()).unwrap();
        let doing = |role| {
            let v = build_view(&s.home, P, &r, None).unwrap();
            v.now
                .iter()
                .filter(|n| n.role == role && n.doing.contains("sleep"))
                .count()
        };
        until(|| s.roles().len() == 1 && doing(BuildRole::Forge) == 1);
        let from = Instant::now();
        stop_build(&s.home, P, &r).unwrap();
        started.wait();
        assert!(from.elapsed().as_secs() < 5);
        assert_eq!(s.unit(&r, "base").step, BuildStep::Checks);
        let quick = json!({ "commands": { "prepare": "", "test": "", "checks": ["true"] } });
        let started = start_build(&s.home, P, &r, &quick, &ui()).unwrap();
        until(|| s.roles().iter().filter(|x| x.starts_with("review")).count() == 3);
        assert_eq!(build_view(&s.home, P, &r, None).unwrap().now.len(), 3);
        let from = Instant::now();
        stop_build(&s.home, P, &r).unwrap();
        started.wait();
        assert!(from.elapsed().as_secs() < 5);
        let u = s.unit(&r, "base");
        assert_eq!((u.state, u.step), (State::Pending, BuildStep::Review));
        assert_eq!(s.start(&r, &json!({})).stage.waiting_for, Some(WaitingFor::Unit));
        assert_eq!(s.unit(&r, "base").untested, Some(true));
    });
}

#[test]
fn canceling_the_intent_stops_it() {
    scene("cancel", |s| {
        s.code();
        s.plays(json!({ "code": [{ "wait": true }] }));
        let r = s.planned(&two());
        let started = start_build(&s.home, P, &r, &json!({ "commands": commands() }), &ui()).unwrap();
        until(|| !s.roles().is_empty());
        cancel_intent(&s.home, P, &r, &ui()).unwrap();
        stop_build(&s.home, P, &r).unwrap();
        started.wait();
        assert_eq!(s.intent(&r).status, Status::Canceled);
    });
}

#[test]
fn two_starts_at_once_are_one_construction() {
    scene("twice", |s| {
        s.code();
        s.plays(json!({ "code": [{ "wait": true }] }));
        let r = s.planned(&two());
        let input = json!({ "commands": commands() });
        let all = std::thread::scope(|t| {
            let one = || t.spawn(|| s.run(|| start_build(&s.home, P, &r, &input, &ui())));
            let both = [one(), one()];
            both.map(|x| x.join().unwrap())
        });
        let (ok, no): (Vec<_>, Vec<_>) = all.into_iter().partition(Result::is_ok);
        assert_eq!((ok.len(), no.len()), (1, 1));
        until(|| !s.roles().is_empty());
        stop_build(&s.home, P, &r).unwrap();
        ok.into_iter().for_each(|x| x.unwrap().wait());
        assert_eq!(s.roles(), ["code"]);
    });
}

#[test]
fn in_review_mode_what_was_read_is_what_goes_in_and_the_mode_changes_on_the_way() {
    scene("review", |s| {
        s.code();
        let better = json!({ "files": { "base.txt": "better" } });
        s.plays(json!({ "tests": [red()], "code": [base(), better, sum()] }));
        let r = s.planned(&two());
        let i = s.start(&r, &json!({ "commands": commands(), "mode": "review" }));
        assert_eq!(i.stage.waiting_for, Some(WaitingFor::Unit));
        let decide = |input| decide_unit(&s.home, P, &r, &input, &ui());
        let old = decide(json!({ "head": "other" })).err().unwrap();
        assert!(old.message.contains("read its change again"));
        let head = s.unit(&r, "base").head;
        let changes = json!({ "head": head, "verdict": "changes", "comment": "Make it better" });
        decide(changes).unwrap().wait();
        assert_eq!(s.unit(&r, "base").state, State::Waiting);
        assert!(s.asked("code-2.text").contains("Make it better"));
        // of a construction that stopped nothing is remembered: the agent is told everything again
        assert!(s.asked("code-2.text").contains("Build this work unit"));
        set_build_mode(&s.home, P, &r, &json!("auto"), &ui()).unwrap();
        decide(json!({ "head": s.unit(&r, "base").head })).unwrap().wait();
        let i = s.intent(&r);
        assert_eq!(i.construction.as_ref().unwrap().done, 2);
        assert_eq!(s.git(&["show", &format!("feat/{r}/intent:base.txt")]), "better");
    });
}
