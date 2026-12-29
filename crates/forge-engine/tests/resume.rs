//! "Where you left off": which unfinished things it offers, and in what order.

use forge_engine::{
    clock,
    projects::{
        notes::Recent,
        resume::{self, From, Item, Standing, step_of},
        tasks::{Board, Task, default_columns},
    },
};
use serde_json::{Value, json};

fn now() -> i64 {
    clock::parse("2026-12-22T12:00:00Z").unwrap()
}
fn ms(hours: i64) -> i64 {
    now() - hours * 3_600_000
}
fn ago(hours: i64) -> String {
    clock::iso_utc(clock::local(ms(hours)).unwrap().timestamp())
}
fn task(id: &str, column: &str, hours: i64) -> Task {
    Task {
        id: id.into(),
        title: id.into(),
        column: column.into(),
        order: 0.into(),
        priority: None,
        due: None,
        labels: Vec::new(),
        body: String::new(),
        created: ago(500),
        updated: ago(hours),
        made_by: None,
        comments: None,
    }
}
/// Only written down.
fn new(id: &str, hours: i64, priority: &str) -> Task {
    Task {
        created: ago(hours),
        priority: Some(priority.into()),
        ..task(id, "todo", hours)
    }
}
fn note(project: &str, path: &str, hours: i64) -> Recent {
    Recent {
        project: project.into(),
        path: path.into(),
        title: path.into(),
        mtime: ms(hours) as f64,
        snippet: String::new(),
    }
}
fn intent(id: &str, project: &str, hours: i64, more: Value) -> Value {
    let mut out = json!({ "ref": id, "project": project, "status": "active", "children": null, "parent": null,
        "created": { "at": ago(500) }, "last": { "at": ago(hours) } });
    out.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    out
}
fn waiting(n: i64) -> Vec<(Value, Standing)> {
    let one = |i| (intent(&format!("i{i}"), "a", i + 1, json!({})), Standing::Waiting);
    (0..n).map(one).collect()
}

/// What is offered, and what to start next.
fn names(a: Vec<Task>, b: Vec<Task>, from: From) -> (Vec<String>, Vec<String>) {
    let board = |tasks| Board {
        columns: default_columns(),
        tasks,
        loose_at: 0,
    };
    let projects = [("a".to_string(), board(a)), ("b".to_string(), board(b))];
    let found = resume::of(&From {
        projects: &projects,
        now: now(),
        ..from
    });
    let name = |x: &Item| match x {
        Item::Task { task, .. } => task.id.clone(),
        Item::Note { note, .. } => note.path.clone(),
        Item::Intent { intent, .. } => intent["ref"].as_str().unwrap().into(),
    };
    let next = found.next.iter().map(|x| x.task.id.clone()).collect();
    (found.items.iter().map(name).collect(), next)
}

#[test]
fn a_task_counts_when_someone_worked_on_it() {
    let started = Task {
        created: ago(5),
        ..task("doing", "doing", 5)
    };
    let tasks = vec![
        started,
        task("edited", "todo", 3),
        new("written", 1, "low"),
        task("done", "done", 1),
    ];
    assert_eq!(names(tasks, vec![], From::default()).0, ["edited", "doing"]);
    let said = [("a".to_string(), "x".to_string(), ago(1))];
    let from = From {
        comments: &said,
        ..From::default()
    };
    let tasks = vec![task("x", "doing", 9), task("y", "doing", 5)];
    assert_eq!(names(tasks, vec![], from).0, ["x", "y"]);
}

#[test]
fn an_intent_counts_when_there_is_something_to_go_on_with() {
    use Standing::*;
    let born = json!({ "parent": { "id": "0001" }, "created": { "at": ago(2) } });
    let intents = [
        (intent("waiting", "a", 4, json!({})), Waiting),
        (intent("running", "a", 3, json!({})), Running),
        (intent("ready", "a", 5, json!({})), Ready),
        (intent("later", "a", 1, json!({})), Later),
        (intent("done", "a", 1, json!({})), Done),
        (intent("canceled", "a", 1, json!({ "status": "canceled" })), Waiting),
        (
            intent("divided", "a", 1, json!({ "children": { "total": 2 } })),
            Waiting,
        ),
        (intent("untouched", "a", 2, born), Ready),
        (intent("elsewhere", "paused", 1, json!({})), Waiting),
    ];
    let from = From {
        intents: &intents,
        ..From::default()
    };
    // three, so what to start next stays out
    let found = names(vec![new("new", 9, "high")], vec![], from);
    assert_eq!(
        found,
        (vec!["running".into(), "waiting".into(), "ready".into()], vec![])
    );
}

#[test]
fn of_the_old_notes_only_the_last_shows() {
    let of = |notes: &[Recent]| {
        names(
            vec![],
            vec![],
            From {
                notes,
                ..From::default()
            },
        )
        .0
    };
    let notes = [
        note("a", "new.md", 24),
        note("a", "old.md", 480),
        note("paused", "x.md", 1),
    ];
    assert_eq!(of(&notes), ["new.md"]);
    assert_eq!(of(&[note("a", "old.md", 480), note("a", "older.md", 600)]), ["old.md"]);
}

#[test]
fn a_mix_however_many_intents_are_newer() {
    let intents = waiting(9);
    let notes = [80, 90, 95].map(|h| note("a", &format!("n{h}"), h));
    let from = From {
        intents: &intents,
        notes: &notes,
        ..From::default()
    };
    let tasks = vec![task("t1", "doing", 50), task("t2", "todo", 60), task("t3", "todo", 70)];
    assert_eq!(names(tasks, vec![], from).0, ["i0", "i1", "t1", "t2", "n80", "n90"]);
    // no more than three of a kind, and a quiet project still there
    let from = From {
        intents: &intents,
        ..From::default()
    };
    assert_eq!(
        names(vec![], vec![task("quiet", "doing", 200)], from).0,
        ["i0", "i1", "i2", "quiet"]
    );
}

#[test]
fn what_to_start_next_goes_by_priority() {
    let todo = vec![new("low", 9, "low"), new("high", 9, "high")];
    assert_eq!(names(todo, vec![], From::default()).1, ["high", "low"]);
}

#[test]
fn the_next_step_of_a_checklist() {
    let step = step_of("Plan\n- [x] one\n- [ ] **two** in [here](http://x)\n- [ ] three").unwrap();
    assert_eq!(
        (step.done, step.total, step.next.as_deref()),
        (1, 3, Some("two in here"))
    );
    assert!(step_of("no list").is_none());
}
