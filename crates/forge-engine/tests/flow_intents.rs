//! Intents: many at once, one with a quiet agent, odd texts, and who made each.

use std::{collections::HashSet, env, fs, path::PathBuf, process};

use forge_engine::{
    clock,
    flow::{
        intents::{children_of, create_intent, get_intent, list_intents, propose_profile, start_stage},
        split::{decide_on, propose_split},
        types::Actor,
    },
    projects::{project, settings},
    system,
};
use serde_json::json;

const P: &str = "one";

fn home(name: &str) -> PathBuf {
    let home = env::temp_dir().join(format!("forge-flow-intents-{}-{name}", process::id()));
    let _ = fs::remove_dir_all(&home);
    fs::create_dir_all(home.join("code")).unwrap();
    project::create(&home, &json!({ "id": P, "name": "One" })).unwrap();
    settings::write(&home, P, &json!({ "folder": home.join("code") }), &[]).unwrap();
    home
}
fn ui() -> Actor {
    Actor::new("ui")
}
fn agent() -> Actor {
    Actor::new("claude-code")
}

#[test]
fn many_created_at_once_never_share_a_number() {
    let home = home("many");
    let all: Vec<_> = (0..8)
        .map(|n| {
            let home = home.clone();
            system::spawn(move || {
                let made = create_intent(&home, P, &json!({ "title": format!("n {n}") }), &ui(), None).unwrap();
                made.intent.id
            })
        })
        .collect();
    let ids: HashSet<String> = all.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(ids, (1..=8).map(|n| format!("{n:04}")).collect());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn an_agent_quiet_for_15_minutes_may_have_stopped_and_one_that_waits_for_the_user_has_not() {
    const MIN: i64 = 60_000;
    let home = home("quiet");
    let made = create_intent(&home, P, &json!({ "idea": "x" }), &ui(), None)
        .unwrap()
        .intent;
    let running = start_stage(&home, P, &made.name, &agent()).unwrap();
    let at = clock::parse(&running.last.at).unwrap();
    assert!(!made.is_stalled(at + 60 * MIN));
    assert!(!running.is_stalled(at + 14 * MIN));
    assert!(running.is_stalled(at + 15 * MIN));
    let input = json!({ "profile": "feature", "type": "feat", "reason": "r" });
    let waiting = propose_profile(&home, P, &made.name, &input, &agent()).unwrap();
    assert!(!waiting.is_stalled(at + 60 * MIN));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn the_ones_waiting_for_the_user_come_first() {
    let home = home("first");
    let make = |idea: &str| {
        create_intent(&home, P, &json!({ "idea": idea }), &ui(), None)
            .unwrap()
            .intent
            .name
    };
    let (one, two, three) = (make("one"), make("two"), make("three"));
    let input = json!({ "profile": "feature", "type": "feat", "reason": "r" });
    propose_profile(&home, P, &one, &input, &agent()).unwrap();
    // changed later, and still after it
    for name in [&two, &three] {
        start_stage(&home, P, name, &agent()).unwrap();
    }
    let list = list_intents(&home, P).unwrap();
    assert_eq!(
        list.iter().map(|i| i.needs_you).collect::<Vec<_>>(),
        [true, false, false]
    );
    assert_eq!(list[0].name, one);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn any_text_survives_the_file() {
    let home = home("texts");
    let text = "---\n  indented\n\n```ts\nconst a = 1; # no\n```\n- [ ] ação\n\ttab: |\n---\nend";
    let titles = [
        "123",
        "true",
        "null",
        "1.0",
        "2026-12-22",
        "a: b # c",
        "- x",
        "'q\" \\",
        "Lançamentos ção",
        "~",
        "@a",
        "日本",
    ];
    for title in titles {
        let input = json!({ "title": title, "idea": text });
        let made = create_intent(&home, P, &input, &ui(), None).unwrap().intent;
        let read = get_intent(&home, P, &made.name).unwrap();
        assert_eq!(json!(read), json!(made));
        assert_eq!(
            (read.title.as_str(), json!(read.origin)["text"].as_str()),
            (title, Some(text))
        );
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn marked_by_who_created_them_not_by_who_worked_on_them() {
    let home = home("made-by");
    let mine = create_intent(&home, P, &json!({ "idea": "Mine" }), &ui(), None)
        .unwrap()
        .intent;
    let input = json!({ "profile": "bugfix", "type": "fix", "reason": "R" });
    assert_eq!(
        propose_profile(&home, P, &mine.name, &input, &agent()).unwrap().made_by,
        None
    );
    let its = create_intent(&home, P, &json!({ "idea": "Its" }), &agent(), None)
        .unwrap()
        .intent;
    assert_eq!(its.made_by.as_deref(), Some("claude-code"));
    assert_eq!(
        list_intents(&home, P)
            .unwrap()
            .iter()
            .filter(|i| i.made_by.is_some())
            .count(),
        1
    );

    // of a split the user confirmed, those the agent proposed
    let item = |key: &str| {
        json!({ "key": key, "title": key, "description": "d", "profile": "feature", "type": "feat", "reason": "r",
            "depends_on": [] })
    };
    let large = create_intent(&home, P, &json!({ "idea": "Large" }), &ui(), None)
        .unwrap()
        .intent
        .name;
    decide_on(
        &home,
        P,
        &large,
        &json!({ "what": "triage", "verdict": "split" }),
        &ui(),
    )
    .unwrap();
    let list = json!({ "overview": "All", "items": [item("one"), item("two")] });
    propose_split(&home, P, &large, &list, &agent()).unwrap();
    let list = json!({ "what": "split", "version": 1, "items": [item("one"), item("added")] });
    decide_on(&home, P, &large, &list, &ui()).unwrap();
    let made: Vec<_> = children_of(&home, P, &large)
        .unwrap()
        .into_iter()
        .map(|c| (c.key.unwrap(), c.made_by))
        .collect();
    assert_eq!(
        made,
        [
            ("one".to_string(), Some("claude-code".to_string())),
            ("added".to_string(), None)
        ]
    );
    fs::remove_dir_all(home).unwrap();
}
