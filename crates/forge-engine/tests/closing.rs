//! The closing, and constructions that start from an empty folder or from what an older version left.
#![cfg(unix)]

mod build_tools;
#[path = "build_tools/scene.rs"]
mod scene;

use std::fs;

use forge_engine::{
    flow::{
        build::{build_view, evaluate_build, merge_build, start_build},
        delete::delete_intent,
        intents::cancel_intent,
        types::{MergeState, RepoState, StageId, State, WaitingFor},
    },
    formats::yaml,
    projects::settings,
};
use scene::*;
use serde_json::{Value, json};

fn one() -> Value {
    json!([unit(json!({ "key": "base", "criteria": ["C1", "C2"] }))])
}
/// A first unit that starts the repo, with the commands that check it.
fn founds() -> Value {
    let files = json!({ "base.txt": "base", "base.test.sh": "grep -q base base.txt" });
    json!({ "files": files, "say": format!("Done.\nCOMMANDS: {}", commands()) })
}
fn try_it(s: &Scene, r: &str) {
    let head = build_view(&s.home, P, r, None).unwrap().closing.head;
    let criteria = json!([{ "id": "C1", "ok": true }, { "id": "C2", "ok": true }]);
    let input = json!({ "criteria": criteria, "head": head });
    let after = evaluate_build(&s.home, P, r, &input, &ui()).unwrap();
    assert!(after.end.is_none());
    assert_eq!(after.intent.stage.waiting_for, Some(WaitingFor::Merge));
}
fn refused(s: &Scene, r: &str, input: &Value, by: &forge_engine::flow::types::Actor) -> String {
    start_build(&s.home, P, r, input, by).err().expect("a refusal").message
}

#[test]
fn it_goes_to_the_main_branch_but_never_over_what_the_user_did_not_commit() {
    scene("merge", |s| {
        s.code();
        s.git(&["switch", "-q", "main"]);
        s.plays(json!({ "tests": [red()], "code": [sum()] }));
        let r = s.planned(&one());
        s.start(&r, &json!({ "commands": commands() }));
        let merge = || merge_build(&s.home, P, &r, &json!({}), &ui());
        assert!(merge().unwrap_err().message.contains("after the user evaluates"));
        try_it(s, &r);
        s.write("old.txt", "in the middle");
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert!(v.closing.ways[0].problem.is_some());
        assert_eq!(merge().unwrap().stage.waiting_for, Some(WaitingFor::Merge));
        assert_eq!(s.closing(&r).merges[0].state, MergeState::Failed);
        assert_eq!(fs::read_to_string(s.repo.join("old.txt")).unwrap(), "in the middle");
        s.git(&["checkout", "-q", "--", "old.txt"]);
        assert_eq!(merge().unwrap().stage.state, State::Done);
        assert_eq!(fs::read_to_string(s.repo.join("sum.txt")).unwrap(), "3");
        assert_eq!(s.git(&["status", "--porcelain"]), "?? draft.txt");
        assert!(
            !s.home
                .join("local/worktrees")
                .join(P)
                .join(&r)
                .join("_closing")
                .exists()
        );
        // done: there is nothing to cancel, and it can be deleted
        assert!(
            cancel_intent(&s.home, P, &r, &ui())
                .unwrap_err()
                .message
                .contains("is done")
        );
        delete_intent(&s.home, P, &r).unwrap();
    });
}

#[test]
fn an_empty_folder_becomes_a_repo_whose_commands_the_user_confirms() {
    scene("empty", |s| {
        s.plays(json!({ "code": [founds()] }));
        let r = s.planned(&one());
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert_eq!((v.repos[0].state, v.repos[0].empty), (RepoState::New, true));
        assert!(!s.repo.join(".git").exists());
        // cut between the repo and its link, it goes on
        s.git(&["init", "-q", "-b", "main"]);
        assert_eq!(build_view(&s.home, P, &r, None).unwrap().repos[0].state, RepoState::New);
        let i = s.start(&r, &json!({}));
        assert_eq!(i.stage.waiting_for, Some(WaitingFor::Commands));
        assert_eq!(s.git(&["log", "--format=%s", "main"]), "chore: start app");
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert_eq!(
            (json!(v.commands_for), json!(v.repos[0].commands)),
            (json!([P]), commands())
        );
        // an agent cannot say that the user confirmed them
        assert!(refused(s, &r, &json!({}), &agent()).contains("confirm the commands"));
        assert!(refused(s, &r, &json!({ "commands": commands() }), &agent()).contains("only the user"));
        // it waits once more: nobody wrote acceptance tests before the work
        let i = s.start(&r, &json!({ "commands": commands() }));
        assert_eq!(i.stage.waiting_for, Some(WaitingFor::Unit));
    });
}

#[test]
fn a_project_with_no_folder_here_asks_where() {
    scene("nowhere", |s| {
        let r = s.planned(&one());
        settings::write(&s.home, P, &json!({ "folder": "" }), &[]).unwrap();
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert_eq!(json!(v.problem)["code"], "no-folder");
        assert!(refused(s, &r, &json!({}), &ui()).contains("say in which folder"));
        for repos in [json!([]), json!([{}]), json!("x")] {
            let input = json!({ "repos": repos, "commands": { "test": "true" } });
            assert!(!refused(s, &r, &input, &ui()).is_empty());
        }
        s.plays(json!({ "code": [founds()] }));
        let there = s.root.join("new/place");
        let i = s.start(&r, &json!({ "repos": [{ "name": P, "folder": there }] }));
        assert_eq!(i.stage.waiting_for, Some(WaitingFor::Commands));
        assert!(there.join(".git").exists());
    });
}

/// The file of an intent as an older version left it.
fn older(s: &Scene, file: &str, change: impl Fn(&mut Value)) {
    let file = s.home.join("projects").join(P).join("work").join(file);
    let mut v = yaml::parse(&fs::read_to_string(&file).unwrap()).unwrap();
    change(&mut v);
    fs::write(file, yaml::stringify(&v)).unwrap();
}
#[test]
fn a_plan_from_before_plans_had_repos_needs_the_user() {
    scene("old-plan", |s| {
        let r = s.planned(&one());
        older(s, &format!("{r}/intent.yaml"), |v| {
            v["plan"].as_object_mut().unwrap().shift_remove("repos");
            v["plan"]["units"][0]["repos"] = json!([]);
        });
        let v = build_view(&s.home, P, &r, None).unwrap();
        assert_eq!((v.repos[0].name.as_str(), v.repos[0].state), (P, RepoState::New));
        assert!(refused(s, &r, &json!({}), &agent()).contains("does not say where the code lives"));
        s.plays(json!({ "code": [founds()] }));
        let repos = json!([{ "name": "gastos", "folder": "gastos" }]);
        let i = s.start(&r, &json!({ "repos": repos }));
        assert_eq!(json!(i.construction.unwrap().own.repos), repos);
        assert_eq!(i.plan.unwrap().version, 1);
        assert!(s.repo.join("gastos/.git").exists());
    });
}
#[test]
fn a_unit_from_before_one_could_be_in_several_repos_goes_on() {
    scene("old-unit", |s| {
        s.code();
        s.plays(json!({ "tests": [red()], "code": [{ "fail": "limit" }, sum()] }));
        let r = s.planned(&one());
        s.start(&r, &json!({ "commands": commands() }));
        assert_eq!(s.unit(&r, "base").state, State::Blocked);
        older(s, &format!("{r}/units/base.yaml"), |v| {
            let v = v.as_object_mut().unwrap();
            let parts = v.shift_remove("parts").unwrap();
            for k in ["base", "tests", "locked", "head", "merged"] {
                v.insert(k.into(), parts[0][k].clone());
            }
        });
        let i = s.start(&r, &json!({}));
        assert_eq!((i.stage.id, i.stage.state), (StageId::Closing, State::Waiting));
        assert_eq!(s.unit(&r, "base").parts.len(), 1);
    });
}
