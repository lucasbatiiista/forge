//! Which projects the notes show: only the ones with something, and the one opened from the projects until it is left. The
//! forms offer them all.

use super::*;
use crate::tui::theme;

const NOTICE: &str = "No notes yet. n creates the first one.";
/// The projects of the sample home, but the archived one, and what has no project.
const EVERY: [&str; 7] = [
    "3D travel map",
    "Acme Portal",
    "Broken one",
    "Finannze",
    "Home server",
    "No project",
    "Spanish B2",
];

impl Demo {
    /// The sample home, where only Acme Portal has a note.
    async fn with_one_note() -> Self {
        let mut d = Self::new(160, 40).await;
        d.add_note("acme-portal", "Decisions.md").await;
        d
    }
    async fn add_note(&mut self, project: &str, path: &str) {
        self.call("note.create", json!({ "project": project, "path": path, "body": "x" }))
            .await;
        self.read_all_again().await;
    }
    /// One more area, with nothing in it.
    async fn add_area(&mut self) {
        let mut areas = self.call("area.list", json!({})).await["areas"].clone();
        areas
            .as_array_mut()
            .unwrap()
            .push(json!({ "name": "Work", "color": "green" }));
        self.call("area.save", json!({ "areas": areas })).await;
        self.see_area("all").await;
    }
    async fn see_area(&mut self, area: &str) {
        self.call("area.choose", json!({ "area": area })).await;
        self.read_all_again().await;
    }
    /// As when something changed in the home.
    async fn read_all_again(&mut self) {
        self.app.cx.reload();
        self.rest().await;
    }
    /// The paths of a project's notes and folders, as the engine has them.
    async fn paths_of(&self, project: &str) -> Vec<String> {
        let list = self.call("note.list", json!({ "project": project })).await;
        let entries = list["entries"].as_array().unwrap();
        entries
            .iter()
            .map(|e| e["path"].as_str().unwrap().to_string())
            .collect()
    }

    /// Presses a key and draws, before any answer comes.
    fn press_unanswered(&mut self, key: &str) {
        self.app.key(&key_of(key));
        self.drawn = self.terminal.draw(|f| self.app.draw(f)).unwrap().buffer.clone();
    }

    /// What is written in the row the cursor is on.
    fn chosen_row(&self) -> String {
        let area = self.drawn.area;
        let rows = self.drawn.content().chunks(area.width as usize);
        // the bar on top marks its screen in the same way
        let body = rows.take(area.height as usize - 1).skip(1).flatten();
        body.filter(|cell| Some(cell.bg) == theme::selected().bg)
            .map(|cell| cell.symbol())
            .collect()
    }
    fn is_on(&self, name: &str) {
        let row = self.chosen_row();
        assert!(row.contains(name), "on “{row}”, not “{name}”:\n{}", self.shows());
    }
    async fn go_to_row(&mut self, name: &str) {
        self.press("g").await;
        for _ in 0..30 {
            if self.chosen_row().contains(name) {
                return;
            }
            self.press("Down").await;
        }
        panic!("no row “{name}” in:\n{}", self.shows());
    }
    async fn open_from_projects(&mut self, name: &str) {
        self.press("2").await;
        self.go_to_row(name).await;
        self.press("o").await;
    }

    /// Goes to a field of the form, wherever it is.
    async fn go_to_field(&mut self, label: &str) {
        for _ in 0..6 {
            if self.shows().contains(&format!("▌{label}")) {
                return;
            }
            self.press("Tab").await;
        }
        panic!("no field “{label}” in:\n{}", self.shows());
    }
    async fn pick_project(&mut self, name: &str) {
        self.go_to_field("Project").await;
        for _ in 0..12 {
            if self.picked() == name {
                return;
            }
            self.press("Right").await;
        }
        panic!("“{name}” is not offered in:\n{}", self.shows());
    }
    /// The project the form has now.
    fn picked(&self) -> String {
        let shown = self.shows();
        let name = shown.split_once("‹ ").and_then(|(_, rest)| rest.split_once(" ›"));
        let (name, _) = name.unwrap_or_else(|| panic!("no project to pick in:\n{shown}"));
        name.to_string()
    }
    /// Every project the form has to choose from.
    async fn offered(&mut self) -> Vec<String> {
        self.go_to_field("Project").await;
        let first = self.picked();
        let mut all = vec![first.clone()];
        for _ in 0..30 {
            self.press("Right").await;
            let now = self.picked();
            if now == first {
                break;
            }
            all.push(now);
        }
        all.sort();
        all
    }

    /// The notice, once, and nothing else that says there are no notes.
    fn has_only_the_notice(&self) {
        let shown = self.shows();
        assert_eq!(shown.matches(NOTICE).count(), 1, "{shown}");
        self.has_not("no notes");
        self.has_not("Choose a note to read it");
        for project in EVERY {
            self.has_not(project);
        }
    }
}

#[test]
fn c12_only_the_projects_with_notes_or_folders_are_in_the_list() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.call("note.folder", json!({ "project": "spanish-b2", "path": "lessons" }))
            .await;
        d.read_all_again().await;

        // what was not read yet does not show either
        d.press_unanswered("5");
        d.has_not("Finannze");
        d.rest().await;

        d.has("Acme Portal");
        d.has("Decisions");
        d.has("Spanish B2");
        d.has("lessons/");
        for empty in ["3D travel map", "Broken one", "Finannze", "Home server", "No project"] {
            d.has_not(empty);
        }
        d.has_not("no notes");
        d.has_not(NOTICE);
    });
}

#[test]
fn c12_no_project_shows_only_while_it_has_a_note_or_a_folder() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.press("5").await;
        d.has_not("No project");

        d.add_note("_general", "Ideas.md").await;
        d.has("No project");
        let path = d.paths_of("_general").await.remove(0);
        d.call("note.delete", json!({ "project": "_general", "path": path }))
            .await;
        d.read_all_again().await;
        d.has_not("No project");

        d.call("note.folder", json!({ "project": "_general", "path": "loose" }))
            .await;
        d.read_all_again().await;
        d.has("No project");
    });
}

#[test]
fn c12_a_project_leaves_the_list_with_its_last_note_and_comes_back_with_it() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.add_note("finannze", "Budget.md").await;
        d.press("5").await;
        d.go_to_row("Budget").await;
        d.press("D").await;
        d.has("Deleted “Budget”");
        d.has_not("Finannze");
        d.has("Acme Portal");
        d.press("u").await;
        d.has("Undone.");
        d.has("Finannze");
    });
}

#[test]
fn c13_the_new_note_form_offers_the_empty_projects() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.press("5").await;
        d.has_not("Finannze"); // it is offered, though the list does not have it
        d.press("n").await;
        assert_eq!(d.offered().await, EVERY);

        d.go_to_field("Title").await;
        d.write("Budget").await;
        d.pick_project("Finannze").await;
        d.press("Ctrl+s Esc").await;
        assert_eq!(d.paths_of("finannze").await, ["budget.md"]);
        assert_eq!(d.paths_of("acme-portal").await, ["decisions.md"]);
        d.has("Finannze");
        d.has("Budget");
    });
}

#[test]
fn c13_the_move_form_offers_the_empty_projects() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.press("5").await;
        d.has_not("Spanish B2"); // it is offered, though the list does not have it
        d.go_to_row("Decisions").await;
        d.press("m").await;
        assert_eq!(d.offered().await, EVERY);

        d.pick_project("Spanish B2").await;
        d.press("Ctrl+s").await;
        d.has("Moved.");
        assert_eq!(d.paths_of("spanish-b2").await, ["decisions.md"]);
        assert!(d.paths_of("acme-portal").await.is_empty());
        d.has("Spanish B2");
        d.has("Decisions");
        d.has_not("Acme Portal"); // it was its only note
    });
}

#[test]
fn c14_the_new_folder_form_chooses_the_project_an_empty_one_too() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.press("5").await;
        d.go_to_row("Acme Portal").await;
        d.press("N").await;
        d.has("New folder");
        // it starts in the one the cursor is on
        assert_eq!(d.picked(), "Acme Portal");
        assert_eq!(d.offered().await, EVERY);

        d.pick_project("Home server").await;
        d.go_to_field("Folder").await;
        d.write("plans").await;
        d.press("Ctrl+s").await;
        assert_eq!(d.paths_of("home-server").await, ["plans"]);
        assert_eq!(d.paths_of("acme-portal").await, ["decisions.md"]);
        d.has("Home server");
        d.has("plans/");
        d.is_on("plans/");
    });
}

#[test]
fn c15_with_no_notes_anywhere_there_is_one_notice() {
    with(|| async {
        let mut d = Demo::new(160, 40).await;
        // it waits until everything was read
        d.press_unanswered("5");
        d.has_not(NOTICE);
        d.rest().await;
        d.has_only_the_notice();

        // and what it says is so
        d.press("n").await;
        d.go_to_field("Title").await;
        d.write("Budget").await;
        d.pick_project("Finannze").await;
        d.press("Ctrl+s Esc").await;
        d.has_not(NOTICE);
        d.has("Finannze");
        d.has("Budget");
    });
}

#[test]
fn c15_an_area_with_nothing_has_the_notice_though_another_has_notes() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.add_area().await;
        d.press("5").await;
        d.has("Acme Portal");
        d.has_not(NOTICE);
        d.has_not("No project");

        d.see_area("work").await;
        d.has_only_the_notice();

        // a folder is enough
        d.call("note.folder", json!({ "project": "_work", "path": "plans" }))
            .await;
        d.read_all_again().await;
        d.has_not(NOTICE);
        d.has("No project · Work");
    });
}

#[test]
fn c15_the_notice_is_in_the_language_of_the_user() {
    with(|| async {
        let mut d = Demo::new(160, 40).await;
        lang::choose(Lang::Pt);
        d.press("5").await;
        d.has("Nenhuma nota ainda. n cria a primeira.");
        d.has_not("nenhuma nota");
    });
}

#[test]
fn c16_an_empty_project_opened_from_the_projects_is_chosen_and_in_both_forms() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.press("2").await;
        d.go_to_row("Finannze").await;
        // the first time the notes show: chosen before it is read, and after
        d.press_unanswered("o");
        d.is_on("Finannze");
        d.rest().await;
        d.is_on("Finannze");
        d.has("no notes");
        d.has("Acme Portal");
        d.has_not("Home server"); // the other empty ones stay out
        d.has_not(NOTICE);

        d.press("n").await;
        d.has("New note");
        assert_eq!(d.picked(), "Finannze");
        d.press("Esc N").await;
        d.has("New folder");
        assert_eq!(d.picked(), "Finannze");
        d.go_to_field("Folder").await;
        d.write("plans").await;
        d.press("Ctrl+s").await;
        assert_eq!(d.paths_of("finannze").await, ["plans"]);
        d.has("plans/");
    });
}

#[test]
fn c16_the_empty_project_stays_until_the_screen_is_left() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.open_from_projects("Finannze").await;
        // neither a change elsewhere nor the cursor on another takes it away
        d.read_all_again().await;
        d.is_on("Finannze");
        d.go_to_row("Acme Portal").await;
        d.has("Finannze");
        d.go_to_row("Finannze").await;

        d.press("1 5").await;
        d.has("Acme Portal");
        d.has_not("Finannze");

        // back to the projects, by Esc
        d.open_from_projects("Finannze").await;
        d.is_on("Finannze");
        d.press("Esc 5").await;
        d.has("Acme Portal");
        d.has_not("Finannze");

        // another one in its place
        d.open_from_projects("Finannze").await;
        d.open_from_projects("Home server").await;
        d.is_on("Home server");
        d.has_not("Finannze");
    });
}

#[test]
fn c16_a_project_with_notes_opened_from_the_projects_stays_chosen_once_read() {
    with(|| async {
        let mut d = Demo::with_one_note().await;
        d.add_note("spanish-b2", "Verbs.md").await;
        d.press("2").await;
        d.go_to_row("Spanish B2").await;
        d.press_unanswered("o");
        d.is_on("Spanish B2");
        d.rest().await;
        d.is_on("Spanish B2");
        d.has("Verbs");
        d.has_not("Finannze");
        d.press("n").await;
        assert_eq!(d.picked(), "Spanish B2");
    });
}

#[test]
fn c15_c16_with_no_notes_anywhere_the_opened_project_shows_instead_of_the_notice() {
    with(|| async {
        let mut d = Demo::new(160, 40).await;
        d.open_from_projects("Finannze").await;
        d.is_on("Finannze");
        d.has("no notes");
        d.has_not(NOTICE);
        d.has_not("Acme Portal");

        d.press("1 5").await;
        d.has_only_the_notice();
    });
}
