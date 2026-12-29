//! An agent inside Forge, against a stand-in.
#![cfg(unix)]

mod live_place;

use std::{
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};

use forge_engine::{
    flow::{
        agents, intents,
        live::{self, LiveEvent},
        next::{Action, next_step},
        prd, review_run, review_settings, reviews, rounds, split,
        types::{Actor, DocKind, LiveState, ReviewState, StageId, WaitingFor},
    },
    projects::settings,
};
use live_place::*;
use serde_json::{Value, json};

/// Everything a page is told of the conversation.
fn watched(p: &Place, r: &str) -> (live::Watching, Arc<Mutex<Vec<LiveEvent>>>) {
    let told = Arc::new(Mutex::new(Vec::new()));
    let to = told.clone();
    let watching = live::watch(&p.home, P, r, move |e| to.lock().unwrap().push(e)).unwrap();
    (watching, told)
}
fn saved(p: &Place, r: &str) -> live::Saved {
    live::saved_run(&p.home, P, r).unwrap()
}
fn save(p: &Place, r: &str, change: Value) {
    let mut v = json!(saved(p, r));
    v.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
    let file = p.home.join(format!("local/agents/{P}/{r}.json"));
    fs::write(file, v.to_string()).unwrap();
}
fn refused<T>(done: forge_engine::error::Result<T>, why: &str) {
    let e = done.err().expect("refused");
    assert!(e.message.contains(why), "{}", e.message);
}

mod a_turn {
    use super::*;

    #[test]
    fn runs_the_users_program_reading_only_and_keeps_the_conversation_here() {
        with_place("turn", |p| {
            let r = &p.create();
            let (watching, told) = watched(p, r);
            assert_eq!(p.view(r).state, LiveState::None);
            let v = p.start(r, json!({})).unwrap();
            assert_eq!((v.state, v.agent.as_deref()), (LiveState::Running, Some("claude-code")));
            let v = p.rest(r);
            assert_eq!((v.state, v.api_key), (LiveState::Idle, false));
            assert_eq!(json!(v.usage), json!({ "session": 16, "week": 68 }));
            let call = &p.calls()[0];
            assert!(
                call.text.starts_with(&format!("Work on Forge intent {r}")),
                "{}",
                call.text
            );
            assert!(call.args.contains(&"--restricted".into()));
            assert_eq!(call.after("--tools"), "Read,Glob,Grep");
            let servers: Value = serde_json::from_str(call.after("--mcp-config")).unwrap();
            assert_eq!(servers["mcpServers"]["forge"]["env"]["FORGE_HOME"], json!(p.home));
            let items = json!(p.items(r));
            assert_eq!(
                (&items[0]["id"], &items[0]["tool"], &items[0]["text"]),
                (&json!(1), &json!("read"), &json!("a/b.md"))
            );
            assert_eq!(
                (&items[1]["id"], &items[1]["kind"], &items[1]["text"]),
                (&json!(2), &json!("text"), &json!("hello"))
            );
            // what a page is told: everything so far, then each change, each item once
            until("the last view", || {
                let last = told.lock().unwrap().last().cloned();
                matches!(last, Some(LiveEvent::View { view }) if view.state == LiveState::Idle)
            });
            let told = told.lock().unwrap().clone();
            assert!(
                matches!(&told[0], LiveEvent::All { items, partial, .. } if items.is_empty() && partial.is_empty())
            );
            let ids: Vec<u64> = told
                .iter()
                .filter_map(|e| match e {
                    LiveEvent::Item { item } => Some(item.id),
                    _ => None,
                })
                .collect();
            assert_eq!(ids, [1, 2]);
            assert!(told.contains(&LiveEvent::Partial { text: "hel".into() }));
            assert!(told.contains(&LiveEvent::Partial { text: String::new() }));
            drop(watching);
            // the next one goes on in the same session, and a terminal can too
            p.start(r, json!({ "message": " and you? " })).unwrap();
            p.rest(r);
            let session = saved(p, r).session.unwrap();
            assert_eq!(p.calls()[1].text, "and you?");
            assert_eq!(p.calls()[1].after("--resume"), session);
            let run = agents::agent_run(&p.home, Some(P), r, &json!("claude-code")).unwrap();
            assert_eq!(run.cmd[1..3], ["--resume".to_string(), session]);
        });
    }

    #[test]
    fn a_page_that_comes_late_gets_it_all_and_one_that_left_gets_nothing() {
        with_place("late", |p| {
            let r = &p.create();
            let (gone, before) = watched(p, r);
            drop(gone);
            let n = before.lock().unwrap().len();
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            until("it says something", || {
                let (_w, told) = watched(p, r);
                until("the first event", || !told.lock().unwrap().is_empty());
                let first = told.lock().unwrap()[0].clone();
                matches!(first, LiveEvent::All { items, partial, view }
                    if items.len() == 2 && partial == "hel" && view.state == LiveState::Running)
            });
            assert!(before.lock().unwrap().len() <= n + 1);
            p.file("go", "");
            p.rest(r);
        });
    }

    #[test]
    fn a_second_start_is_the_same_turn_and_what_is_written_goes_after_it() {
        with_place("queue", |p| {
            let r = &p.create();
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.start(r, json!({})).unwrap();
            assert_eq!(p.start(r, json!({ "message": "one" })).unwrap().queued, ["one"]);
            p.start(r, json!({ "message": "two" })).unwrap();
            refused(
                agents::open_agent(&p.home, P, r, &json!("claude-code")),
                "stop it first",
            );
            p.file("go", "");
            p.rest(r);
            let texts: Vec<String> = p.calls().into_iter().map(|c| c.text).skip(1).collect();
            assert_eq!(texts, ["one\n\ntwo"]);
            assert_eq!(p.texts(r, "user"), ["WAIT", "one\n\ntwo"]);
        });
    }

    #[test]
    fn many_entries_at_once_start_one_turn() {
        with_place("race", |p| {
            let r = &p.create();
            std::thread::scope(|s| {
                for n in 0..8 {
                    let env = p.env.clone();
                    s.spawn(move || {
                        forge_engine::system::with_env(env, || {
                            p.start(r, json!({ "message": format!("WAIT {n}") })).unwrap();
                        });
                    });
                }
            });
            p.file("go", "");
            p.rest(r);
            let texts: Vec<String> = p.calls().into_iter().map(|c| c.text).collect();
            assert_eq!(texts.len(), 2, "{texts:?}");
            for n in 0..8 {
                let said = format!("WAIT {n}");
                assert_eq!(texts.iter().filter(|t| t.contains(&said)).count(), 1);
            }
        });
    }

    #[test]
    fn stopping_it_answers_to_being_asked_or_is_ended() {
        with_place("stop", |p| {
            let r = &p.create();
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.start(r, json!({ "message": "later" })).unwrap();
            let v = live::stop_live(&p.home, P, r).unwrap();
            assert!(v.state == LiveState::Stopping && v.queued.is_empty());
            assert_eq!(p.rest(r).state, LiveState::Stopped);
            assert_eq!(p.texts(r, "note"), ["stopped"]);
            assert_eq!(p.calls().len(), 1);
            p.start(r, json!({ "message": "DEAF" })).unwrap();
            until("it runs", || p.calls().len() == 2);
            live::stop_live(&p.home, P, r).unwrap();
            assert_eq!(p.rest(r).state, LiveState::Stopped);
            until("it ended", || !is_alive(p.calls()[1].pid));
        });
    }

    #[test]
    fn a_crash_a_missing_sign_in_and_a_lost_session() {
        with_place("fails", |p| {
            let r = &p.create();
            let note = || json!(p.items(r).last().unwrap().item);
            p.start(r, json!({ "message": "CRASH" })).unwrap();
            assert_eq!(p.rest(r).state, LiveState::Failed);
            assert_eq!(note(), json!({ "kind": "note", "text": "failed", "detail": "boom" }));
            p.start(r, json!({ "message": "LOGIN KEY" })).unwrap();
            let v = p.rest(r);
            assert!(v.state == LiveState::Failed && v.api_key);
            assert_eq!(note()["detail"], "Please run /login");
            // a failure that is not a lost session keeps the conversation
            let kept = saved(p, r).session;
            p.start(r, json!({ "message": "LOGIN again" })).unwrap();
            assert_eq!(p.rest(r).state, LiveState::Failed);
            assert_eq!(saved(p, r).session, kept);
            save(p, r, json!({ "session": "gone", "state": "idle" }));
            p.start(r, json!({ "message": "LOST" })).unwrap();
            assert_eq!(p.rest(r).state, LiveState::Idle);
            let calls = p.calls();
            let last = calls.last().unwrap();
            assert!(!last.args.contains(&"--resume".into()));
            assert!(last.text.contains("The user also wrote:\nLOST"));
            assert_eq!(p.texts(r, "user").iter().filter(|t| *t == "LOST").count(), 1);
            // an engine that ended in the middle
            save(p, r, json!({ "state": "running" }));
            assert_eq!(p.view(r).state, LiveState::Interrupted);
        });
    }

    #[test]
    fn too_many_at_once_are_refused_and_a_construction_takes_a_place() {
        with_place("many", |p| {
            let all: Vec<String> = (0..4).map(|_| p.create()).collect();
            for r in &all[..3] {
                p.start(r, json!({ "message": "WAIT" })).unwrap();
            }
            refused(p.start(&all[3], json!({})), "already working");
            p.file("go", "");
            all.iter().for_each(|r| drop(p.rest(r)));
            assert_eq!(p.view(&all[3]).state, LiveState::None);

            struct Fake(Arc<Mutex<Vec<&'static str>>>);
            impl forge_engine::flow::turn::Driver for Fake {
                fn pid(&self) -> u32 {
                    0
                }
                fn stop(&self) {
                    self.0.lock().unwrap().push("stop");
                }
                fn kill(&self) {
                    self.0.lock().unwrap().push("kill");
                }
            }
            let asked = Arc::default();
            let hold = |r: &str| live::hold_turn(&p.home, P, r, Arc::new(Fake(Arc::clone(&asked))));
            let held = hold(&all[0]).unwrap();
            assert_eq!(p.view(&all[0]).state, LiveState::Running);
            refused(hold(&all[0]), "stop it first");
            refused(agents::open_agent(&p.home, P, &all[0], &Value::Null), "stop it first");
            assert_eq!(live::stop_live(&p.home, P, &all[0]).unwrap().state, LiveState::Stopping);
            assert_eq!(*asked.lock().unwrap(), ["stop"]);
            until("it is ended after a moment", || asked.lock().unwrap().len() == 2);
            drop(held);
            assert_ne!(p.view(&all[0]).state, LiveState::Stopping);
            drop(hold(&all[0]).unwrap());
        });
    }

    #[test]
    fn what_an_engine_that_is_gone_left_running_is_ended() {
        with_place("left", |p| {
            let (r, other) = (&p.create(), &p.create());
            let left = |r: &str, server: u32| {
                p.start(r, json!({})).unwrap();
                p.rest(r);
                p.no_file("go");
                let mut c = std::process::Command::new("sh");
                c.args(["-c", "sleep 60; : --input-format stream-json"]);
                std::os::unix::process::CommandExt::process_group(&mut c, 0);
                let child = c.spawn().unwrap();
                save(p, r, json!({ "state": "running", "pid": child.id(), "server": server }));
                child
            };
            // that engine is gone; the other's is still there
            let mut gone = std::process::Command::new("true").spawn().unwrap();
            gone.wait().unwrap();
            let mut one = left(r, gone.id());
            let mut two = left(other, std::os::unix::process::parent_id());
            p.begin(r); // what its last call saved, just before its last sign: the clock may jump meanwhile
            let talk = p.home.join(format!("local/agents/{P}/{r}.jsonl"));
            let ahead = p.items(r).last().unwrap().at.clone();
            fs::write(
                &talk,
                fs::read_to_string(&talk)
                    .unwrap()
                    .replace(&ahead, "2099-01-01T00:00:00.000Z"),
            )
            .unwrap();
            let v = p.view(r);
            assert!(v.state == LiveState::Interrupted && !v.busy_elsewhere);
            live::end_leftovers(&p.home);
            assert!(!one.wait().unwrap().success());
            assert!(two.try_wait().unwrap().is_none());
            // the next turn ends it
            p.start(other, json!({})).unwrap();
            assert!(!two.wait().unwrap().success());
            assert_eq!(p.rest(other).state, LiveState::Idle);
            // a number that belongs to another program by now
            let mut mine = std::process::Command::new("sleep").arg("60").spawn().unwrap();
            save(p, r, json!({ "state": "running", "pid": mine.id() }));
            live::end_leftovers(&p.home);
            assert!(mine.try_wait().unwrap().is_none());
            mine.kill().unwrap();
            mine.wait().unwrap();
        });
    }
}

mod going_on_by_itself {
    use super::*;

    fn divide(p: &Place, r: &str) {
        p.decide(r, json!({ "what": "triage", "verdict": "split" })).unwrap();
    }

    #[test]
    fn after_what_the_user_does_without_the_tools_that_decide() {
        with_place("goes-on", |p| {
            let r = &p.create();
            let running = || p.view(r).state == LiveState::Running;
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.propose(r);
            p.file("go", "");
            p.rest(r);
            p.file("hold", ""); // from here on each turn waits for the test
            p.no_file("go");
            divide(p, r);
            assert!(running());
            p.file("go", "");
            p.rest(r);
            let calls = p.calls();
            assert!(calls[0].after("--allowedTools").contains("record_decision"));
            assert!(
                calls[1].text.starts_with("The user decided or answered"),
                "{}",
                calls[1].text
            );
            assert!(!calls[1].after("--allowedTools").contains("record_decision"));
            for tool in ["mcp__forge__record_decision", "mcp__forge__answer_questions"] {
                assert!(calls[1].after("--disallowedTools").contains(tool));
            }
            // nothing was delivered: it does not try again by itself
            assert_eq!(calls.len(), 2);
            // some answers are missing: the user still has the turn
            p.no_file("go");
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.ask(r, &["A?", "B?"]);
            p.file("go", "");
            p.rest(r);
            p.answer(r, json!({ "answers": [{ "id": "Q1", "answer": "x" }] }))
                .unwrap();
            assert!(!running());
            p.answer(r, json!({ "all_recommended": true })).unwrap();
            p.rest(r);
            assert_eq!(p.calls().len(), 4);
            // back to one intent, the triage waits for the user again; confirmed, the interview starts by itself
            p.decide(r, json!({ "what": "split", "verdict": "one" })).unwrap();
            assert_eq!(p.view(r).state, LiveState::Idle);
            p.decide(r, json!({ "what": "triage", "profile": "feature", "type": "feat" }))
                .unwrap();
            p.rest(r);
            assert_eq!(p.calls().len(), 5);
            // the same for changes and approvals
            p.begin(r);
            rounds::close_interview(&p.home, P, r, &ui()).unwrap();
            p.begin(r);
            p.submit(r, DocKind::Prd, PRD, 0);
            live::choose_for(&p.home, P, r, &json!("claude-code")).unwrap();
            let ask = json!({ "what": "prd", "verdict": "changes", "version": 1, "comment": "Totals" });
            p.decide(r, ask).unwrap();
            p.rest(r);
            assert_eq!(p.calls().len(), 6);
            p.begin(r);
            p.submit(r, DocKind::Prd, &PRD.replace("People.", "Persons."), 1);
            live::choose_for(&p.home, P, r, &json!("claude-code")).unwrap();
            p.decide(r, json!({ "what": "prd", "verdict": "approved", "version": 2 }))
                .unwrap();
            // the user's answer comes first
            assert_eq!(p.view(r).state, LiveState::Idle);
            assert_eq!(p.intent(r).stage.waiting_for, Some(WaitingFor::Level));
            p.decide(r, json!({ "what": "level", "level": "all" })).unwrap();
            p.rest(r);
            assert_eq!(p.calls().len(), 7);
        });
    }

    #[test]
    fn a_decision_while_it_still_talks_waits_for_the_end_of_the_turn() {
        with_place("again", |p| {
            let r = &p.create();
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.propose(r);
            divide(p, r);
            until("it runs", || p.calls().len() == 1);
            p.file("go", "");
            p.rest(r);
            assert_eq!(p.calls().len(), 2);
        });
    }

    #[test]
    fn also_when_the_clock_stepped_back_after_what_it_did() {
        with_place("clock", |p| {
            let r = &p.create();
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.propose(r);
            let file = p.home.join(format!("projects/{P}/work/{r}/intent.yaml"));
            let text = fs::read_to_string(&file).unwrap();
            let (before, last) = text.split_once("\nlast:\n  at: ").unwrap();
            let rest = last.split_once('\n').unwrap().1;
            fs::write(&file, format!("{before}\nlast:\n  at: 2099-01-01T00:00:00Z\n{rest}")).unwrap();
            p.file("go", "");
            p.rest(r);
            divide(p, r);
            p.rest(r);
            assert_eq!(p.calls().len(), 2);
        });
    }

    #[test]
    fn an_intent_canceled_meanwhile_starts_nothing_more() {
        with_place("canceled", |p| {
            let r = &p.create();
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            p.start(r, json!({ "message": "more" })).unwrap();
            intents::cancel_intent(&p.home, P, r, &ui()).unwrap();
            p.file("go", "");
            p.rest(r);
            assert_eq!(p.calls().len(), 1);
            refused(p.start(r, json!({})), "canceled");
        });
    }

    #[test]
    fn never_when_it_was_not_started_here_or_a_terminal_took_over() {
        with_place("elsewhere", |p| {
            let r = &p.create();
            p.propose(r);
            divide(p, r);
            assert_eq!(p.view(r).state, LiveState::None);
            let other = &p.create();
            p.start(other, json!({})).unwrap();
            p.rest(other);
            // a terminal comes, on a clock that stepped back: earlier than the end of ours
            save(p, other, json!({ "ended": "2099-01-01T00:00:00Z" }));
            p.begin(other);
            assert!(p.view(other).busy_elsewhere);
            refused(p.start(other, json!({})), "another agent");
            p.propose(other);
            divide(p, other);
            assert_eq!(p.view(other).state, LiveState::Idle);
            assert_eq!(p.calls().len(), 1);
            p.start(other, json!({ "force": true })).unwrap();
            p.rest(other);
        });
    }
}

mod the_review_by_another_agent {
    use super::*;

    const FINDING: &str = r#"{\"section\":5,\"serious\":true,\"problem\":\"It loses the pins\",\"evidence\":\"a.ts:1\",\"suggestion\":\"Keep them\"}"#;
    const NONE: &str = r#"{\"findings\":[]}"#;
    /// As the stand-in puts it in its line: escaped once.
    fn found(p: &Place, text: &str) {
        p.file("found", text);
    }
    fn state(p: &Place, r: &str) -> ReviewState {
        p.intent(r).spec.unwrap().review.state
    }
    fn next(p: &Place, r: &str) -> Value {
        json!(next_step(&p.home, P, r, &agent()).unwrap())
    }

    /// An agent in the app that is about to write the Spec.
    fn writing(p: &Place, message: &str) -> String {
        let what = json!({ "idea": "See the month", "profile": "feature", "type": "feat" });
        let r = intents::create_intent(&p.home, P, &what, &ui(), None)
            .unwrap()
            .intent
            .name;
        p.begin(&r);
        rounds::close_interview(&p.home, P, &r, &agent()).unwrap();
        p.begin(&r);
        p.submit(&r, DocKind::Prd, PRD, 0);
        for what in [
            json!({ "what": "prd", "version": 1 }),
            json!({ "what": "level", "level": "all" }),
        ] {
            split::decide_on(&p.home, P, &r, &what, &ui()).unwrap();
        }
        live::choose_for(&p.home, P, &r, &json!("claude-code")).unwrap();
        p.start(&r, json!({ "message": message })).unwrap();
        p.begin(&r);
        r
    }

    #[test]
    fn starts_by_itself_and_with_nothing_found_the_document_goes_to_the_user() {
        with_place("clean", |p| {
            found(p, NONE);
            let r = &writing(p, "WAIT");
            p.submit(r, DocKind::Spec, SPEC, 0);
            assert_eq!(state(p, r), ReviewState::Due);
            // the one in the app only waits: its turn ends and the review comes
            assert_eq!(next(p, r)["action"], "stop");
            assert_eq!(
                next_step(&p.home, P, r, &Actor::new("codex")).unwrap().action,
                Action::Work
            );
            p.file("go", "");
            p.rest(r);
            let calls = p.calls();
            assert_eq!(calls.len(), 2);
            let c = &calls[1];
            assert_eq!(c.after("--tools"), "Read,Glob,Grep");
            assert!(!c.after("--allowedTools").contains("submit_spec"));
            assert!(c.args.contains(&"--no-session-persistence".into()) && !c.args.contains(&"--effort".into()));
            assert!(c.text.contains("## The approved requirements"));
            let i = p.intent(r);
            let review = i.spec.as_ref().unwrap().review.clone();
            assert_eq!((review.state, review.open), (ReviewState::Done, 0));
            let last = review.last.unwrap();
            assert!(last.version == 1 && last.agent == "claude-code" && last.findings.is_empty());
            assert!(i.needs_you && i.stage.waiting_for == Some(WaitingFor::Spec));
            assert_eq!(p.texts(r, "note"), ["review-clean"]);
            assert_eq!(next(p, r)["action"], "ask_the_user");
            // what the reviewer did does not look like someone in a terminal
            p.decide(r, json!({ "what": "spec", "version": 1 })).unwrap();
            p.rest(r);
            assert_eq!(p.calls().len(), 3);
        });
    }

    #[test]
    fn what_it_finds_goes_to_who_wrote_it_once() {
        with_place("found", |p| {
            found(
                p,
                &format!(r#"{{\"findings\":[{FINDING},{FINDING},{{\"problem\":\"\"}}]}}"#),
            );
            let r = &writing(p, "WAIT");
            p.submit(r, DocKind::Spec, SPEC, 0);
            until("it runs", || p.calls().len() == 1);
            p.file("hold", "dealt"); // what the turn that deals with it waits for
            p.file("go", "");
            until("the answering", || state(p, r) == ReviewState::Answering);
            assert!(!p.intent(r).needs_you);
            let review = json!(p.view(r).review);
            assert_eq!(
                (&review["doc"], &review["phase"]),
                (&json!("spec"), &json!("answering"))
            );
            refused(p.decide(r, json!({ "what": "spec", "version": 1 })), "dealing with");
            let step = next(p, r);
            assert_eq!(step["action"], "work");
            for (at, tool) in [
                ("deliver", "submit_spec"),
                ("or", "ask_questions"),
                ("also", "answer_findings"),
            ] {
                assert_eq!(step[at]["tool"], tool);
            }
            assert_eq!(step["read"]["findings"][1]["id"], "F2");
            let answer =
                |findings: Value| reviews::answer_findings(&p.home, &p.intent(r), &json!({ "findings": findings }));
            p.submit(r, DocKind::Spec, &SPEC.replace("Text 7.", "On the home."), 1);
            answer(json!([{ "id": "F1", "outcome": "fixed", "note": "Kept" }])).unwrap();
            answer(json!([{ "id": "F2", "outcome": "kept", "note": "It is not slow" }])).unwrap();
            p.file("dealt", "");
            p.rest(r);
            assert_eq!(p.calls().len(), 3); // the corrected version is not reviewed by itself
            assert!(p.calls()[2].text.contains("Another agent reviewed"));
            let review = p.intent(r).spec.unwrap().review;
            assert_eq!((review.state, review.open, review.count), (ReviewState::Done, 0, 1));
            assert!(p.intent(r).needs_you);
            // again only when the user asks
            found(p, NONE);
            live::start_review(&p.home, P, r, &json!("spec")).unwrap();
            p.rest(r);
            let review = p.intent(r).spec.unwrap().review;
            assert_eq!((review.count, review.last.unwrap().version), (2, 2));
        });
    }

    #[test]
    fn a_finding_can_become_a_question_and_the_answer_brings_the_document_back() {
        with_place("review-asks", |p| {
            found(p, &format!(r#"{{\"findings\":[{FINDING}]}}"#));
            let r = &writing(p, "WAIT");
            p.submit(r, DocKind::Spec, SPEC, 0);
            until("it runs", || p.calls().len() == 1);
            p.file("hold", "asked"); // what the answering waits for
            p.file("go", "");
            until("the answering", || state(p, r) == ReviewState::Answering);
            p.ask(r, &["Where?"]);
            let stage = p.intent(r).stage;
            assert_eq!(
                (stage.id, stage.waiting_for),
                (StageId::Spec, Some(WaitingFor::Answers))
            );
            p.file("asked", "");
            p.rest(r);
            assert_eq!(p.calls().len(), 3);
            p.answer(r, json!({ "all_recommended": true })).unwrap();
            let step = next(p, r);
            assert_eq!(
                (&step["action"], &step["also"]["tool"]),
                (&json!("work"), &json!("answer_findings"))
            );
            assert_eq!(step["read"]["findings"][0]["id"], "F1");
            p.rest(r);
            assert_eq!(p.calls().len(), 4); // it went on by itself
        });
    }

    #[test]
    fn one_that_fails_or_is_stopped_leaves_the_document_to_be_approved() {
        with_place("review-fails", |p| {
            let r = &writing(p, "WAIT");
            p.submit(r, DocKind::Spec, SPEC, 0);
            p.file("go", "");
            p.rest(r);
            let review = p.intent(r).spec.unwrap().review;
            assert_eq!(
                (review.state, review.failure.as_deref()),
                (ReviewState::Failed, Some("bad-answer"))
            );
            assert!(review.last.is_none());
            assert_eq!(next(p, r)["action"], "ask_the_user");
            found(p, "SLOW");
            let v = live::start_review(&p.home, P, r, &json!("spec")).unwrap();
            assert_eq!(
                (v.state, v.review.unwrap().phase),
                (LiveState::Running, ReviewState::Running)
            );
            assert!(state(p, r) == ReviewState::Running && !p.intent(r).needs_you);
            refused(live::start_review(&p.home, P, r, &json!("spec")), "working");
            refused(p.decide(r, json!({ "what": "spec", "version": 1 })), "reviewing");
            // asked at once, before or after its program is there
            live::stop_live(&p.home, P, r).unwrap();
            p.rest(r);
            assert_eq!(state(p, r), ReviewState::Stopped);
            assert_eq!(p.texts(r, "note"), ["review-failed", "review-stopped"]);
            // what the user writes during one goes to who wrote the document
            live::start_review(&p.home, P, r, &json!("spec")).unwrap();
            until("it runs", || p.calls().len() == 4);
            p.start(r, json!({ "message": "wait for me" })).unwrap();
            p.file("reviewed", "");
            p.rest(r);
            assert_eq!(p.calls().last().unwrap().text, "wait for me");
            p.decide(r, json!({ "what": "spec", "version": 1 })).unwrap();
            assert_eq!(p.intent(r).stage.id, StageId::Plan);
            p.rest(r);
        });
    }

    #[test]
    fn off_for_the_project_off_for_all_or_written_by_the_user_none() {
        with_place("review-off", |p| {
            let set = |on: Value| settings::write(&p.home, P, &json!({ "review": { "spec": on } }), &[]).unwrap();
            set(json!(false));
            let r = &writing(p, "WAIT");
            p.submit(r, DocKind::Spec, SPEC, 0);
            assert_eq!(state(p, r), ReviewState::None);
            p.file("go", "");
            p.rest(r);
            assert_eq!(p.calls().len(), 1);
            set(Value::Null);
            assert_eq!(state(p, r), ReviewState::Due);
            review_settings::write(&p.home, &json!({ "spec": false }), &[]).unwrap();
            assert_eq!(state(p, r), ReviewState::None);
            set(json!(true));
            assert_eq!(state(p, r), ReviewState::Due);
            let mine = json!({ "text": SPEC.replace("Text 7.", "Mine."), "base": 1, "requirements": 1 });
            prd::submit_doc(&p.home, P, r, DocKind::Spec, &mine, &ui()).unwrap();
            assert_eq!(state(p, r), ReviewState::None);
        });
    }

    #[test]
    fn in_a_terminal_the_agent_asks_for_it_and_waits() {
        with_place("review-terminal", |p| {
            found(p, &format!(r#"{{\"findings\":[{FINDING}]}}"#));
            let r = &writing(p, "hi");
            p.rest(r);
            p.submit(r, DocKind::Spec, SPEC, 0);
            assert_eq!(next(p, r)["deliver"]["fields"]["document"], "spec");
            let ask = |wait| {
                review_run::review_some(&p.home, P, r, DocKind::Spec, "claude-code", Duration::from_millis(wait))
            };
            assert_eq!(ask(0).unwrap().state, ReviewState::Running);
            let v = ask(15_000).unwrap(); // the same one
            assert_eq!((v.state, v.open, v.count), (ReviewState::Done, 1, 1));
            assert_eq!(next(p, r)["also"]["tool"], "answer_findings");
            // the user can decide without waiting for the answers
            split::decide_on(&p.home, P, r, &json!({ "what": "spec", "version": 1 }), &ui()).unwrap();
            assert_eq!(p.intent(r).spec.unwrap().review.open, 0);
        });
    }
}

mod changing_the_agent {
    use super::*;

    #[test]
    fn another_goes_on_with_the_conversation_and_back() {
        with_place("change", |p| {
            p.program("opencode", "#!/bin/sh\nexit 0\n");
            let r = &p.create();
            p.start(r, json!({ "message": "keep it simple WAIT" })).unwrap();
            p.begin(r);
            p.file("go", "");
            p.rest(r);
            let session = saved(p, r).session.unwrap();
            assert_eq!(p.view(r).chosen.as_deref(), Some("claude-code"));
            let v = live::choose_for(&p.home, P, r, &json!("opencode")).unwrap();
            assert_eq!(
                (v.chosen.as_deref(), v.agent.as_deref()),
                (Some("opencode"), Some("claude-code"))
            );
            let by = Actor::new("opencode");
            let step = json!(next_step(&p.home, P, r, &by).unwrap());
            assert_eq!(
                step["read"]["conversation"],
                json!([{ "who": "user", "text": "keep it simple WAIT" }, { "who": "claude-code", "text": "hello" }])
            );
            // a decision in the app does not wake the one that was left
            let what = json!({ "profile": "feature", "type": "feat", "reason": "x", "large": true });
            intents::propose_profile(&p.home, P, r, &what, &by).unwrap();
            p.decide(r, json!({ "what": "triage", "verdict": "split" })).unwrap();
            assert_eq!(p.calls().len(), 1);
            // back: what the other did is known, and it goes on after the user's next act
            let questions = json!([{ "text": "A?", "recommended": "a" }]);
            rounds::ask_questions(&p.home, P, r, &questions, &by).unwrap();
            let v = live::choose_for(&p.home, P, r, &json!("claude-code")).unwrap();
            assert!(!v.busy_elsewhere);
            p.answer(r, json!({ "all_recommended": true })).unwrap();
            p.rest(r);
            assert_eq!(p.calls()[1].after("--resume"), session);
        });
    }

    #[test]
    fn one_chosen_before_it_ever_ran_goes_on_after_the_user_answers() {
        with_place("chosen", |p| {
            let (r, by) = (&p.create(), Actor::new("opencode"));
            intents::start_stage(&p.home, P, r, &by).unwrap();
            let what = json!({ "profile": "feature", "type": "feat", "reason": "x", "large": true });
            intents::propose_profile(&p.home, P, r, &what, &by).unwrap();
            assert_eq!(
                live::choose_for(&p.home, P, r, &json!("claude-code")).unwrap().state,
                LiveState::None
            );
            p.decide(r, json!({ "what": "triage", "verdict": "split" })).unwrap();
            p.rest(r);
            assert!(p.calls()[0].text.starts_with("Work on Forge intent"));
        });
    }

    #[test]
    fn the_one_at_work_stops_and_the_terminal_keeps_its_choice() {
        with_place("change-stops", |p| {
            let r = &p.create();
            let choose = |c: &str| live::choose_for(&p.home, P, r, &json!(c));
            p.start(r, json!({ "message": "WAIT" })).unwrap();
            refused(choose("nope"), "not installed");
            refused(choose("codex"), "not installed");
            assert_eq!(choose("claude-code").unwrap().state, LiveState::Running);
            assert_eq!(choose("claude-code:terminal").unwrap().state, LiveState::Stopping);
            assert_eq!(p.rest(r).state, LiveState::Stopped);
            choose("claude-code").unwrap();
            let (_w, told) = watched(p, r);
            assert_eq!(
                agents::agent_run(&p.home, Some(P), r, &Value::Null).unwrap().agent.id,
                "claude-code"
            );
            until("the page is told", || {
                let last = told.lock().unwrap().last().cloned();
                matches!(last, Some(LiveEvent::View { view }) if view.chosen.as_deref() == Some("claude-code:terminal"))
            });
        });
    }
}
