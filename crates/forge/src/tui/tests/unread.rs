//! Notes that cannot be read: the project stays in the list and says so, until F5 reads it again.

use std::os::unix::fs::PermissionsExt;

use super::*;

const NOTHING: &str = "notes could not be read";
const SOME: &str = "some notes could not be read";
const HINT: &str = "F5 read again";

/// A folder or a file that nobody reads until this is dropped, also when the test fails: the home can then be removed.
struct Closed {
    path: PathBuf,
    was: fs::Permissions,
}
impl Closed {
    fn new(path: PathBuf) -> Self {
        // the engine reads a note again only when its date changes, and the clock of the files is a coarse one
        std::thread::sleep(Duration::from_millis(50));
        let was = fs::metadata(&path).unwrap().permissions();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        let closed = Self { path, was };
        assert!(
            fs::File::open(&closed.path).is_err(),
            "root reads everything: run the tests as another user"
        );
        closed
    }
}
impl Drop for Closed {
    fn drop(&mut self) {
        let _ = fs::set_permissions(&self.path, self.was.clone());
    }
}

impl Demo {
    /// Its sample notes, and one more in another project.
    async fn with_notes() -> Self {
        let mut d = Self::new(160, 40).await;
        d.fill().await;
        d.call(
            "note.create",
            json!({ "project": "finannze", "path": "Budget.md", "body": "x" }),
        )
        .await;
        d.again().await;
        d
    }
    /// As when something changed in the home.
    async fn again(&mut self) {
        self.app.cx.reload();
        self.rest().await;
    }
    fn close(&self, path: &str) -> Closed {
        Closed::new(self.home.path().join("projects").join(path))
    }
    fn times(&self, text: &str) -> usize {
        self.shows().matches(text).count()
    }
    /// The warning is in the line below the name of the project.
    fn warns(&self, project: &str, text: &str) {
        let shown = self.shows();
        let mut lines = shown.lines().skip_while(|l| !l.contains(project)).skip(1);
        assert!(
            lines.next().is_some_and(|l| l.contains(text)),
            "no “{text}” below “{project}” in:\n{shown}"
        );
    }
}

#[test]
fn c18_projects_that_cannot_be_read_stay_with_a_warning_until_f5_reads_them_all() {
    with(|| async {
        let mut d = Demo::with_notes().await;
        d.press("5").await;
        d.has("Decisions");
        d.has("Budget");
        d.has_not(NOTHING);
        d.has_not(HINT);

        let closed = [d.close("acme-portal/notes"), d.close("finannze/notes")];
        d.again().await;
        d.warns("Acme Portal", NOTHING);
        d.warns("Finannze", NOTHING);
        assert_eq!(d.times(NOTHING), 2, "{}", d.shows());
        d.has_not(SOME);
        d.has(HINT);
        // what was already there still shows
        d.has("Meetings/");
        d.has("Decisions");
        d.has("Budget");

        // while they are closed, F5 changes nothing
        d.press("F5").await;
        assert_eq!(d.times(NOTHING), 2, "{}", d.shows());
        d.has("Decisions");
        d.has("Budget");

        drop(closed);
        d.call(
            "note.create",
            json!({ "project": "finannze", "path": "Invoices.md", "body": "x" }),
        )
        .await;
        d.press("F5").await;
        d.has_not(NOTHING);
        d.has_not(HINT);
        d.has("Decisions");
        d.has("Budget");
        d.has("Invoices");
    });
}

#[test]
fn c18_a_project_never_read_shows_with_the_warning() {
    with(|| async {
        let mut d = Demo::with_notes().await;
        let closed = d.close("acme-portal/notes");
        d.press("5").await;
        d.warns("Acme Portal", NOTHING);
        assert_eq!(d.times(NOTHING), 1, "{}", d.shows());
        d.has("Budget");
        d.has(HINT);

        drop(closed);
        d.press("F5").await;
        d.has("Acme Portal");
        d.has_not(NOTHING);
        d.has_not(HINT);
    });
}

#[test]
fn c18_one_note_that_cannot_be_read_leaves_the_others_in_the_list() {
    with(|| async {
        let mut d = Demo::with_notes().await;
        d.call(
            "note.create",
            json!({ "project": "finannze", "path": "Taxes.md", "body": "x" }),
        )
        .await;
        let closed = d.close("finannze/notes/taxes.md");
        d.press("5").await;
        d.warns("Finannze", SOME);
        assert_eq!(d.times(NOTHING), 1, "{}", d.shows());
        d.has("Budget");
        d.has(HINT);
        drop(closed);
        d.press("F5").await;
        d.has_not(NOTHING);
        d.has_not(HINT);
        d.has("Budget");
        d.has("Taxes");

        // one that was already in the list stays there too
        let closed = d.close("finannze/notes/taxes.md");
        d.again().await;
        d.warns("Finannze", SOME);
        d.has("Budget");
        d.has("Taxes");
        drop(closed);
        d.press("F5").await;
        d.has_not(NOTHING);
        d.has("Taxes");
    });
}

#[test]
fn c18_the_warnings_are_in_the_language_of_the_user() {
    with(|| async {
        let mut d = Demo::with_notes().await;
        lang::choose(Lang::Pt);
        let _whole = d.close("acme-portal/notes");
        d.call(
            "note.create",
            json!({ "project": "finannze", "path": "Taxes.md", "body": "x" }),
        )
        .await;
        let _part = d.close("finannze/notes/taxes.md");
        d.press("5").await;
        d.warns("Acme Portal", "as notas não foram lidas");
        d.warns("Finannze", "algumas notas não foram lidas");
        // the end of the second is the first
        assert_eq!(d.times("algumas notas"), 1, "{}", d.shows());
        d.has("F5 ler de novo");
    });
}
