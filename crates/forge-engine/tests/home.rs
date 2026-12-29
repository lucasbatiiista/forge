//! The Home: signals and order, its text in a terminal, and what tells that it changed; and the Tasks widget. The Home of
//! more than one area, and every way to group and sort the tasks, are in tests/scenarios/steps/{home,widget}.jsonl.

use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

use forge_engine::{
    clock,
    config::{self, Limits},
    maker::as_agent,
    projects::{
        compute::{self, HomeData, Signal},
        home, notes, project,
        pulse::Status,
        task_groups::{self, Widget, due_of},
        task_widget, tasks,
    },
};
use serde_json::json;

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/home")
}
struct Copy(PathBuf);
impl Drop for Copy {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn copy(name: &str) -> Copy {
    fn go(from: &Path, to: &Path) {
        fs::create_dir_all(to).unwrap();
        for e in fs::read_dir(from).unwrap().flatten() {
            let to = to.join(e.file_name());
            if e.path().is_dir() {
                go(&e.path(), &to);
            } else {
                fs::copy(e.path(), to).unwrap();
            }
        }
    }
    let to = std::env::temp_dir().join(format!("forge-home-{name}-{}", std::process::id()));
    go(&fixture(), &to);
    Copy(to)
}

/// At noon of that day, wherever the tests run.
fn at(day: &str) -> HomeData {
    let now = clock::local(clock::parse(&format!("{day}T12:00:00")).unwrap()).unwrap();
    home::load(&fixture(), &now).unwrap()
}
fn signals<'a>(d: &'a HomeData, id: &str) -> &'a [Signal] {
    &d.projects.iter().find(|p| p.id == id).unwrap().signals
}

#[test]
fn signals_by_the_day() {
    let is_cooling = |d| {
        signals(&at(d), "spanish-b2")
            .iter()
            .any(|s| matches!(s, Signal::Cooling { .. }))
    };
    assert!(!is_cooling("2026-12-14") && is_cooling("2026-12-17"));
    assert_eq!(
        signals(&at("2026-12-20"), "acme-portal"),
        [Signal::DueSoon { days: 13 }]
    );
    assert_eq!(signals(&at("2026-12-10"), "acme-portal"), []); // 23 days ahead
    assert!(signals(&at("2027-01-05"), "acme-portal").contains(&Signal::Overdue { days: 3 }));
    assert_eq!(signals(&at("2026-12-20"), "travel-map"), []); // paused
}

#[test]
fn what_is_in_it_and_in_which_order() {
    let d = at("2026-12-20");
    assert_eq!(d.machine.name, "work laptop");
    assert!(
        !d.projects
            .iter()
            .any(|p| ["not-a-project", "old-thing"].contains(&p.id.as_str()))
    );
    assert!(matches!(signals(&d, "broken"), [Signal::InvalidPulse { .. }]));
    assert_eq!((d.summary.invalid, d.summary.active, d.summary.over_wip), (1, 4, false));
    let list = project::list(&fixture()).unwrap();
    let three = Limits {
        wip_limit: 3,
        ..Limits::default()
    };
    let now = clock::now();
    assert!(compute::home(&list, "x", &now, three, false).summary.over_wip);
    assert!(home::load(&fixture().join("nope"), &now).unwrap().projects.is_empty());
}

#[test]
fn anything_that_changes_the_home_changes_its_signature() {
    let c = copy("signature");
    let mut last = home::signature(&c.0);
    assert_eq!(last, home::signature(&c.0));
    let project = c.0.join("projects/finannze");
    let task = tasks::create(&c.0, "finannze", &json!({ "title": "A" })).unwrap();
    let mut changed = |what: &str| {
        let now = home::signature(&c.0);
        assert_ne!(now, last, "{what}");
        last = now;
    };
    changed("a task");
    tasks::create(&c.0, "_general", &json!({ "title": "B" })).unwrap();
    changed("a loose task");
    notes::create(&c.0, "finannze", &json!({ "path": "n.md", "body": "x" })).unwrap();
    changed("a note");
    let files = [
        "files/a.png",
        "work/0001-a/intent.yaml",
        "work/0001-a/units/1.yaml",
        "project.yaml",
        "image.webp",
    ];
    for (n, file) in files.iter().enumerate() {
        let file = project.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "x").unwrap();
        changed(&file.display().to_string());
        // only its date, as the next write in the same moment would leave it
        let later = UNIX_EPOCH + Duration::from_secs(2_000_000_000 + n as u64);
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(later)
            .unwrap();
        if !file.ends_with("units/1.yaml") {
            changed(&format!("the date of {}", file.display()));
        }
    }
    config::write_machine_name(&c.0, "other").unwrap();
    changed("the machine's name");
    project::update(&c.0, "finannze", &json!({ "status": "paused" }), None).unwrap();
    changed("a pulse");
    tasks::delete(&c.0, "finannze", &task.id).unwrap();
    changed("a deleted task");
}

#[test]
fn a_project_of_another_area_stays_out() {
    use forge_engine::projects::areas;
    let c = copy("areas");
    let ids = project::ids(&c.0).unwrap();
    let list = json!([{ "id": "personal", "name": "Personal" }, { "name": "Work", "focus": { "wipLimit": 1 } }]);
    areas::save(&c.0, &list, &ids).unwrap();
    areas::set_of_project(&c.0, "finannze", &json!("work")).unwrap();
    let load = |area: &str| {
        areas::set_current(&c.0, &json!(area)).unwrap();
        home::load(&c.0, &clock::now()).unwrap()
    };
    let work = load("work");
    assert_eq!(
        work.projects.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["finannze"]
    );
    assert_eq!(work.limits.wip_limit, 1);
    assert!(!load("personal").projects.iter().any(|p| p.id == "finannze"));
    let all = load("all");
    assert!(all.projects.iter().any(|p| p.id == "finannze"));
    assert_eq!(all.limits.wip_limit, Limits::default().wip_limit + 1);
    assert!(all.projects.iter().all(|p| p.status != Status::Archived));
}

#[test]
fn a_due_date_is_read_by_the_day_here() {
    let today = "2026-12-22".parse().unwrap();
    let days = ["2026-12-21", "2026-12-22", "2026-12-29", "2026-12-30"].map(|d| due_of(Some(d), today));
    assert_eq!(days, ["late", "today", "week", "later"]);
    assert_eq!(due_of(None, today), "none");
    // 1 March
    assert_eq!(due_of(Some("2027-02-29"), "2027-03-01".parse().unwrap()), "today");
}

#[test]
fn the_choices_of_the_widget_are_kept_beside_the_layout() {
    let c = copy("widget");
    let layout = |cells| config::write_home_layout(&c.0, &json!({ "lg": cells })).unwrap();
    assert_eq!(task_widget::read(&c.0), Widget::default());
    layout(json!([{ "i": "tasks", "x": 0, "y": 0, "w": 8, "h": 10 }]));
    let choices = json!({ "group": "due", "show": ["done", "nope"], "labels": ["a \"b\" ]", 3], "extra": 1 });
    let kept = Widget {
        group: "due",
        show: vec!["done"],
        labels: vec!["a \"b\" ]".into()],
        ..Widget::default()
    };
    assert_eq!(task_widget::write(&c.0, &choices).unwrap(), kept);
    assert_eq!(config::home_layout(&c.0).unwrap()["lg"].as_array().unwrap().len(), 1);
    layout(json!([]));
    assert_eq!(task_widget::read(&c.0), kept);
    assert!(
        fs::read_to_string(config::config_file(&c.0))
            .unwrap()
            .contains("[user]")
    );
    assert!(task_widget::write(&c.0, &json!("x")).is_err());
}

#[test]
fn the_widget_tells_what_an_agent_created() {
    let c = copy("made-by");
    let create = |title: &str| tasks::create(&c.0, "finannze", &json!({ "title": title })).unwrap();
    create("Mine");
    as_agent(Some("codex"), || create("By the agent"));
    let boards = [("finannze".to_string(), tasks::board(&c.0, "finannze").unwrap())];
    let entries = task_groups::entries(&boards);
    let of = |made_by| {
        let w = Widget {
            made_by,
            ..Widget::default()
        };
        let found = task_groups::matching(&entries, &w, "", clock::now().date());
        found.iter().map(|e| e.task.title.as_str()).collect::<Vec<_>>()
    };
    assert_eq!((of(vec!["ai"]), of(vec!["user"])), (vec!["By the agent"], vec!["Mine"]));
    assert_eq!(of(vec![]).len(), 2);
}
