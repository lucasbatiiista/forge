//! The notes: each project's tree of folders, the note that is chosen, and a search over all of them.

use std::collections::{BTreeMap, BTreeSet};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, text::Line};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{Two, scope_for_new, scopes};
use crate::{
    lang::{t, tv},
    text::{ago, line, of_mtime},
    tui::{
        Answer, Cx, Hint, Screen, Target,
        form::{Field, Form},
        markdown, on,
        rows::{Click, Row, Rows, span},
        theme, trash, writer,
        writing::Writing,
    },
};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct Entry {
    path: String,
    kind: String,
    title: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct Hit {
    path: String,
    title: String,
    snippet: String,
}

#[derive(Debug, Default)]
struct Tree {
    entries: Vec<Entry>,
    /// The names of each folder as the user put them.
    order: BTreeMap<String, Vec<String>>,
    /// The text that says it, when all or some of it could not be read.
    unread: Option<&'static str>,
}

pub struct Notes {
    trees: BTreeMap<String, Tree>,
    /// The projects and folders that are open, by their key.
    open: BTreeSet<String>,
    /// The first time it shows, what has notes is opened.
    begun: bool,
    /// The project opened from the projects: in the list though it is empty, until the screen is left.
    opened: Option<String>,
    asking: BTreeSet<String>,
    stale: BTreeSet<String>,
    list: Rows,
    /// The list fills as its projects are read: until the user moves, the cursor waits on the first row.
    filling: bool,
    one: Rows,
    two: Two,
    /// The note that is read: its key, and what came.
    note: Option<(String, Result<Value, String>)>,
    reading: Option<String>,
    read_again: bool,
    /// What is looked for, and what was found for which text.
    text: Writing,
    typing: bool,
    hits: Vec<(String, Hit)>,
    /// What comes of a search that still runs: the last one shows until it ends.
    coming: Vec<(String, Hit)>,
    looked: String,
    looking: usize,
}

impl Default for Notes {
    fn default() -> Self {
        Self {
            trees: BTreeMap::new(),
            open: BTreeSet::new(),
            begun: false,
            opened: None,
            asking: BTreeSet::new(),
            stale: BTreeSet::new(),
            list: Rows::default(),
            filling: false,
            one: Rows::default(),
            two: Two::default(),
            note: None,
            reading: None,
            read_again: false,
            text: Writing::new("", true),
            typing: false,
            hits: Vec::new(),
            coming: Vec::new(),
            looked: String::new(),
            looking: 0,
        }
    }
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}
fn name_in(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}
fn is_note(path: &str) -> bool {
    path.ends_with(".md")
}
fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.into()
    } else {
        format!("{dir}/{name}")
    }
}

impl Entry {
    fn name(&self) -> String {
        match &self.title {
            Some(title) if !title.trim().is_empty() => line(title),
            _ => line(name_in(&self.path).trim_end_matches(".md")),
        }
    }
}

impl Tree {
    /// What was read now, and what was already there of what could not be.
    fn after(self, answer: Answer) -> Self {
        let Ok(v) = answer else {
            return Self {
                unread: Some("note.unread"),
                ..self
            };
        };
        let mut entries = Vec::<Entry>::deserialize(&v["entries"]).unwrap_or_default();
        let unread = Vec::<String>::deserialize(&v["unread"]).unwrap_or_default();
        let nothing = entries.iter().all(|e| unread.contains(&e.path));
        let failed = |path: &str| {
            let within = |u: &String| path == u || path.starts_with(&format!("{u}/"));
            unread.iter().any(|u| u.is_empty() || within(u))
        };
        for e in self.entries {
            if failed(&e.path) && !entries.iter().any(|now| now.path == e.path) {
                entries.push(e);
            }
        }
        let order = if unread.iter().any(String::is_empty) {
            self.order // it is in the folder that did not open
        } else {
            serde_json::from_value(v["order"].clone()).unwrap_or_default()
        };
        let unread = match (unread.is_empty(), nothing) {
            (true, _) => None,
            (_, true) => Some("note.unread"),
            _ => Some("note.unread-some"),
        };
        Self {
            entries,
            order,
            unread,
        }
    }

    /// What is right inside a folder, in its order.
    fn inside(&self, dir: &str) -> Vec<&Entry> {
        let mut all: Vec<&Entry> = self.entries.iter().filter(|e| parent(&e.path) == dir).collect();
        let saved = self.order.get(dir);
        let rank = |e: &Entry| {
            let at = saved.and_then(|names| names.iter().position(|n| n == name_in(&e.path)));
            at.unwrap_or(usize::MAX)
        };
        all.sort_by_cached_key(|e| (rank(e), e.kind != "folder", e.name().to_lowercase()));
        all
    }
}

impl Notes {
    fn searches(&self) -> bool {
        !self.text.text().trim().is_empty()
    }

    /// The projects of the current area, with the opened one though it is archived.
    fn scopes(&self, cx: &Cx) -> Vec<String> {
        let mut all = cx.data.scopes();
        let opened = self.opened.iter().filter(|id| cx.data.here().any(|p| p.id == **id));
        for id in opened {
            if !all.contains(id) {
                all.push(id.clone());
            }
        }
        all
    }
    /// The ones that show: with something in them or that could not be read, and the opened one.
    fn listed(&self, cx: &Cx) -> Vec<String> {
        let mut all = self.scopes(cx);
        all.retain(|scope| {
            let tree = self.trees.get(scope);
            let has = tree.is_some_and(|t| !t.entries.is_empty() || t.unread.is_some());
            has || self.opened.as_ref() == Some(scope)
        });
        all
    }
    fn all_read(&self, cx: &Cx) -> bool {
        self.scopes(cx).iter().all(|scope| self.trees.contains_key(scope))
    }
    /// There is no note nor folder to show: only the notice.
    fn is_empty(&self, cx: &Cx) -> bool {
        !self.searches() && self.all_read(cx) && self.listed(cx).is_empty()
    }

    fn rows(&self, cx: &Cx) -> Vec<Row> {
        if self.searches() {
            return self.found(cx);
        }
        if self.is_empty(cx) {
            return vec![Row::note(t("note.none-yet"))];
        }
        let mut out = Vec::new();
        for scope in self.listed(cx) {
            let open = self.open.contains(&scope);
            let count = self
                .trees
                .get(&scope)
                .map(|t| t.entries.iter().filter(|e| e.kind != "folder").count());
            let name = vec![
                span(if open { "▾ " } else { "▸ " }, theme::dim()),
                span(cx.data.scope_name(&scope), theme::bold()),
            ];
            let count = count.filter(|n| *n > 0).map(|n| span(n.to_string(), theme::dim()));
            out.push(Row::item(scope.clone(), name).right(count.into_iter().collect()));
            let unread = self.trees.get(&scope).and_then(|t| t.unread);
            if let Some(why) = unread {
                out.push(Row::text(vec![span(format!("    {}", t(why)), theme::warn())]));
            }
            if open && let Some(tree) = self.trees.get(&scope) {
                if tree.entries.is_empty() && unread.is_none() {
                    out.push(Row::note(format!("    {}", t("note.none"))));
                }
                self.branch(&scope, tree, "", 1, &mut out);
            }
        }
        out
    }

    fn branch(&self, scope: &str, tree: &Tree, dir: &str, deep: usize, out: &mut Vec<Row>) {
        for e in tree.inside(dir) {
            let key = format!("{scope}/{}", e.path);
            let indent = span("  ".repeat(deep), theme::plain());
            if e.kind == "folder" {
                let open = self.open.contains(&key);
                let mark = span(if open { "▾ " } else { "▸ " }, theme::accent());
                out.push(Row::item(
                    key,
                    vec![indent, mark, span(format!("{}/", e.name()), theme::plain())],
                ));
                if open && deep < 30 {
                    self.branch(scope, tree, &e.path, deep + 1, out);
                }
            } else {
                out.push(Row::item(
                    key,
                    vec![indent, span("  ", theme::plain()), span(e.name(), theme::plain())],
                ));
            }
        }
    }

    fn found(&self, cx: &Cx) -> Vec<Row> {
        let mut out = Vec::new();
        for (scope, hit) in &self.hits {
            let name = vec![span(line(&hit.title), theme::bold())];
            let place = span(cx.data.scope_name(scope), theme::dim());
            out.push(Row::item(format!("{scope}/{}", hit.path), name).right(vec![place]));
            if !hit.snippet.trim().is_empty() {
                out.push(Row::note(format!("  {}", line(hit.snippet.trim()))));
            }
        }
        if out.is_empty() && self.looking == 0 {
            out.push(Row::note(t("note.no-match")));
        }
        out
    }

    /// The project and the path of the chosen row; the path is empty on a project.
    fn chosen(&self) -> Option<(String, String)> {
        let key = self.list.on.as_deref()?;
        let (scope, path) = key.split_once('/').unwrap_or((key, ""));
        Some((scope.into(), path.into()))
    }
    fn chosen_note(&self) -> Option<(String, String)> {
        self.chosen().filter(|(_, path)| is_note(path))
    }
    fn name(&self, scope: &str, path: &str) -> String {
        let tree = self.trees.get(scope);
        let entry = tree.and_then(|t| t.entries.iter().find(|e| e.path == path));
        entry.map_or_else(|| line(name_in(path).trim_end_matches(".md")), Entry::name)
    }
    /// Where something new goes.
    fn place(&self, cx: &Cx) -> (String, String) {
        match self.chosen() {
            Some((scope, path)) if is_note(&path) => {
                let dir = parent(&path).to_string();
                (scope, dir)
            }
            Some(found) => found,
            None => (scope_for_new(cx, None), String::new()),
        }
    }

    fn page(&self, cx: &Cx, key: &str, room: usize) -> Vec<Row> {
        let Some((_, note)) = self.note.as_ref().filter(|(k, _)| k == key) else {
            return Vec::new();
        };
        let note = match note {
            Ok(note) => note,
            Err(why) => return vec![Row::text(vec![span(line(why), theme::bad())])],
        };
        let text = |k: &str| note[k].as_str().unwrap_or_default();
        let mut out = Vec::new();
        markdown::wrapped(vec![span(line(text("title")), theme::title())], room, "", "", &mut out);
        let when = note["mtime"]
            .as_f64()
            .and_then(of_mtime)
            .map(|at| ago(&at, &cx.now))
            .unwrap_or_default();
        out.push(Line::from(span(
            format!("{}  ·  {when}", line(text("path"))),
            theme::dim(),
        )));
        out.push(Line::default());
        if text("body").trim().is_empty() {
            out.push(Line::from(span(t("note.empty"), theme::dim())));
        }
        out.extend(markdown::lines(text("body"), room));
        out.into_iter().map(Row::from).collect()
    }

    /// Every project that failed is asked for again.
    fn read_failed(&mut self) {
        let failed = self.trees.iter().filter(|(_, tree)| tree.unread.is_some());
        self.stale.extend(failed.map(|(scope, _)| scope.clone()));
        self.read_again = true; // the open note may be one of them
    }

    /// Opens and closes a project or a folder.
    fn turn(&mut self, key: &str, open: bool) {
        if open {
            self.open.insert(key.into());
        } else {
            self.open.remove(key);
        }
    }

    /// Looks in every project; when the text changed meanwhile, looks again after.
    fn look(&mut self, cx: &mut Cx) {
        let text = self.text.text().trim().to_string();
        if self.looking > 0 || text == self.looked {
            return;
        }
        self.looked = text.clone();
        self.coming.clear();
        if text.is_empty() {
            self.hits.clear();
            return;
        }
        for scope in cx.data.scopes() {
            self.looking += 1;
            let input = json!({ "project": scope, "query": text });
            cx.ask(
                "note.search",
                input,
                on(move |s: &mut Self, cx: &mut Cx, answer: Answer| {
                    s.looking -= 1;
                    let hits = answer
                        .ok()
                        .and_then(|v| Vec::<Hit>::deserialize(&v["hits"]).ok())
                        .unwrap_or_default();
                    // a note is one row, though it has the text many times
                    for hit in hits {
                        if !s.coming.iter().any(|(p, h)| *p == scope && h.path == hit.path) {
                            s.coming.push((scope.clone(), hit));
                        }
                    }
                    if s.looking == 0 {
                        let order = cx.data.scopes();
                        s.hits = std::mem::take(&mut s.coming);
                        s.hits.sort_by_key(|(p, _)| order.iter().position(|x| x == p));
                    }
                }),
            );
        }
    }

    fn stop_search(&mut self) {
        // what was found stays chosen, in its place in the tree
        if let Some((scope, path)) = self.chosen_note() {
            self.reveal(&scope, &path);
        }
        self.text.put("");
        self.typing = false;
    }

    /// Opens what holds it.
    fn reveal(&mut self, scope: &str, path: &str) {
        self.open.insert(scope.into());
        let mut dir = parent(path);
        while !dir.is_empty() {
            self.open.insert(format!("{scope}/{dir}"));
            dir = parent(dir);
        }
        self.list.choose(if path.is_empty() {
            scope.to_string()
        } else {
            format!("{scope}/{path}")
        });
    }

    fn rename(&self, cx: &mut Cx) {
        let Some((scope, path)) = self.chosen().filter(|(_, p)| !p.is_empty()) else {
            return;
        };
        let now = self.name(&scope, &path);
        let (project, note) = (scope.clone(), is_note(&path));
        let send = move |f: &Form, _: bool| {
            let name = f.value("name");
            let name = name.trim();
            if name.is_empty() {
                return Err(t("note.no-title").to_string());
            }
            let to = if note {
                path.clone()
            } else {
                join(parent(&path), &name.replace(['/', '\\'], "-"))
            };
            let mut input = json!({ "project": project, "from": path, "to": to });
            if note {
                input["title"] = json!(name);
            }
            Ok(vec![("note.move".to_string(), input)])
        };
        let form = Form::new(
            cx,
            t("note.rename"),
            vec![Field::line("name", t("field.name"), &now)],
            send,
            move |app, f, v| {
                let path = v["path"].as_str().unwrap_or_default().to_string();
                app.cx.say(tv("toast.renamed", &[("name", &line(&f.value("name")))]));
                app.cx.go(Target::Note(scope, path));
            },
        );
        cx.open(form);
    }

    fn move_it(&self, cx: &mut Cx) {
        let Some((scope, path)) = self.chosen().filter(|(_, p)| !p.is_empty()) else {
            return;
        };
        let fields = vec![
            Field::choice("project", t("field.project"), scopes(cx, &scope), &scope),
            Field::line("folder", t("field.folder"), parent(&path)).about(t("note.folder.about")),
        ];
        let send = move |f: &Form, _: bool| {
            let to = join(f.value("folder").trim().trim_matches('/'), name_in(&path));
            let project = f.value("project");
            Ok(if project != scope {
                let input = json!({ "fromProject": scope, "from": path, "toProject": project, "to": to });
                vec![("note.transfer".to_string(), input)]
            } else if to == path {
                Vec::new()
            } else {
                vec![(
                    "note.move".to_string(),
                    json!({ "project": scope, "from": path, "to": to }),
                )]
            })
        };
        let form = Form::new(cx, t("note.move"), fields, send, |app, f, v| {
            if let Some(path) = v["path"].as_str() {
                app.cx.say(t("toast.moved"));
                app.cx.go(Target::Note(f.value("project"), path.into()));
            }
        });
        cx.open(form);
    }

    fn new_folder(&self, cx: &mut Cx) {
        let (scope, dir) = self.place(cx);
        let start = if dir.is_empty() {
            String::new()
        } else {
            format!("{dir}/")
        };
        let fields = vec![
            Field::choice("project", t("field.project"), scopes(cx, &scope), &scope),
            Field::line("path", t("field.folder"), &start).about(t("note.folder.about")),
        ];
        let send = move |f: &Form, _: bool| {
            let path = f.value("path");
            let path = path.trim().trim_matches('/');
            if path.is_empty() {
                return Err(t("note.no-folder").to_string());
            }
            Ok(vec![(
                "note.folder".to_string(),
                json!({ "project": f.value("project"), "path": path }),
            )])
        };
        let form = Form::new(cx, t("note.new-folder"), fields, send, |app, f, v| {
            let typed = f.value("path");
            let path = v["path"].as_str().unwrap_or(typed.trim().trim_matches('/')).to_string();
            app.cx.go(Target::Note(f.value("project"), path));
        });
        cx.open(form.from("path"));
    }
}

impl Screen for Notes {
    fn title(&self) -> &'static str {
        "screen.notes"
    }

    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        if !cx.data.ready {
            return;
        }
        let searching = self.typing || self.searches();
        let (mut left, mut right) = self.two.split(area, 36);
        if self.is_empty(cx) {
            // the notice takes the place of both
            self.two.inside = false;
            (left, right) = (Some(area), None);
        }
        self.two.rule(f, right);
        if let Some(mut left) = left {
            if searching {
                f.render_widget(span("/ ", theme::accent()), Rect::new(left.x + 1, left.y, 2, 1));
                let field = Rect::new(left.x + 3, left.y, left.width - 4, 1);
                self.text.draw(f, field, theme::plain(), self.typing);
                left = Rect::new(left.x, left.y + 2, left.width, left.height - 2);
            }
            let before = self.list.on.clone();
            let rows = self.rows(cx);
            if self.filling {
                self.list.restart();
                self.filling = !self.all_read(cx);
            }
            self.filling |= rows.is_empty() && !self.searches();
            self.list.draw(f, left, &rows, !self.two.inside && !self.typing);
            if before != self.list.on {
                self.one.restart();
                self.two.inside = false;
            }
        }
        if let Some(right) = right {
            let size = Rect {
                width: right.width.min(100),
                ..right
            };
            match self.chosen_note() {
                Some((scope, path)) => {
                    let page = self.page(cx, &format!("{scope}/{path}"), size.width as usize - 3);
                    self.one.draw(f, size, &page, self.two.inside);
                }
                None if left.is_none() => self.two.inside = false,
                None => self.one.draw(f, size, &[Row::note(t("note.choose"))], false),
            }
        }
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        self.filling = false;
        if self.typing {
            match key.code {
                KeyCode::Esc => self.stop_search(),
                KeyCode::Enter | KeyCode::Down | KeyCode::Tab => self.typing = false,
                _ => {
                    self.text.key(key);
                }
            }
            return true;
        }
        if key.modifiers.contains(KeyModifiers::CONTROL) {
            return if self.two.inside {
                self.one.key(key)
            } else {
                self.list.key(key)
            };
        }
        let note = self.chosen_note();
        if self.two.key(key, note.is_some()) {
            return true;
        }
        if self.two.inside && self.one.key(key) {
            return true;
        }
        match key.code {
            KeyCode::Char('/') => {
                self.typing = true;
                self.two.inside = false;
            }
            KeyCode::Esc if self.searches() => self.stop_search(),
            KeyCode::Char('n') => {
                let (scope, dir) = self.place(cx);
                writer::new_note(cx, &scope, &dir);
            }
            KeyCode::Char('N') => self.new_folder(cx),
            KeyCode::Char('R') | KeyCode::F(2) => self.rename(cx),
            KeyCode::Char('m') => self.move_it(cx),
            KeyCode::F(5) => self.read_failed(),
            KeyCode::Char('r') => {
                let scopes = cx.data.scopes();
                trash::open(cx, scopes, &["notes"]);
            }
            KeyCode::Char('e') => {
                if let Some((scope, path)) = note {
                    writer::write_note(cx, &scope, &path);
                }
            }
            KeyCode::Char('D') | KeyCode::Delete => {
                if let Some((scope, path)) = self.chosen().filter(|(_, p)| !p.is_empty()) {
                    let name = self.name(&scope, &path);
                    cx.delete("note.delete", json!({ "project": scope, "path": path }), &name);
                }
            }
            KeyCode::Enter | KeyCode::Char(' ') => {
                if let Some(key) = self.list.on.clone() {
                    let open = !self.open.contains(&key);
                    self.turn(&key, open);
                }
            }
            KeyCode::Right | KeyCode::Char('l') => {
                if let Some(key) = self.list.on.clone() {
                    self.turn(&key, true);
                }
            }
            KeyCode::Left | KeyCode::Char('h') => {
                let Some((scope, path)) = self.chosen() else {
                    return true;
                };
                let key = self.list.on.clone().unwrap_or_default();
                if self.open.contains(&key) {
                    self.turn(&key, false);
                } else if !path.is_empty() {
                    let up = parent(&path);
                    self.list
                        .choose(if up.is_empty() { scope } else { format!("{scope}/{up}") });
                }
            }
            _ => {
                let before = self.list.on.clone();
                let used = self.list.key(key);
                if before != self.list.on {
                    self.one.restart();
                }
                return used;
            }
        }
        true
    }

    fn paste(&mut self, _cx: &mut Cx, text: &str) {
        if self.typing {
            self.text.insert(text);
        }
    }

    fn mouse(&mut self, _cx: &mut Cx, mouse: &MouseEvent) {
        self.filling = false;
        let (x, y) = (mouse.column, mouse.row);
        let inside = if self.two.wide {
            self.one.holds(x, y)
        } else {
            self.two.inside
        };
        let list = if inside { &mut self.one } else { &mut self.list };
        match mouse.kind {
            MouseEventKind::ScrollDown => list.scroll(true, 3),
            MouseEventKind::ScrollUp => list.scroll(false, 3),
            _ if inside => self.two.inside = true,
            _ => {
                self.typing = false;
                self.two.inside = false;
                let click = list.click(x, y);
                if matches!(click, Click::Nothing) {
                    return;
                }
                if matches!(click, Click::Chose) {
                    self.one.restart();
                }
                if self.chosen_note().is_some() {
                    self.two.inside = !self.two.wide || matches!(click, Click::Again);
                } else if let Some(key) = self.list.on.clone() {
                    let open = !self.open.contains(&key);
                    self.turn(&key, open);
                }
            }
        }
    }

    fn hints(&self, cx: &Cx) -> Vec<Hint> {
        if self.typing {
            return vec![("Enter", "key.keep"), ("Esc", "key.clear")];
        }
        let mut out = vec![("↑↓", "key.move")];
        out.push(if self.two.inside {
            ("Esc", "key.back")
        } else {
            ("Enter", "key.open")
        });
        let failed = |scope: &String| self.trees.get(scope).is_some_and(|t| t.unread.is_some());
        if self.scopes(cx).iter().any(failed) {
            out.push(("F5", "key.read-again"));
        }
        out.extend([
            ("n", "key.new"),
            ("e", "key.write"),
            ("/", "key.search"),
            ("R", "key.rename"),
            ("m", "key.move-to"),
            ("D", "key.delete"),
            ("N", "key.folder"),
            ("r", "key.restore"),
        ]);
        out
    }

    fn open(&mut self, _cx: &mut Cx, to: &Target) -> bool {
        let (scope, path) = match to {
            Target::Notes(scope) => (scope, ""),
            Target::Note(scope, path) => (scope, path.as_str()),
            _ => return false,
        };
        if path.is_empty() {
            self.opened = Some(scope.clone());
        }
        self.filling = false;
        self.text.put("");
        self.typing = false;
        self.begun = true;
        // it may be newer than the tree: until that comes again, it is there on its own
        if let Some(tree) = self.trees.get_mut(scope).filter(|_| !path.is_empty()) {
            let mut at = path;
            while !at.is_empty() && !tree.entries.iter().any(|e| e.path == at) {
                let kind = if is_note(at) { "note" } else { "folder" };
                tree.entries.push(Entry {
                    path: at.into(),
                    kind: kind.into(),
                    title: None,
                });
                at = parent(at);
            }
            self.stale.insert(scope.clone());
        }
        self.reveal(scope, path);
        self.one.restart();
        self.two.inside = false;
        true
    }

    fn entered(&mut self) {
        self.read_failed();
    }
    fn left(&mut self) {
        self.opened = None;
    }

    fn care(&mut self, cx: &mut Cx) {
        if !cx.data.ready {
            return;
        }
        let first = !self.begun;
        for scope in self.scopes(cx) {
            let known = self.trees.contains_key(&scope) && !self.stale.contains(&scope);
            if known || self.asking.contains(&scope) {
                continue;
            }
            self.asking.insert(scope.clone());
            self.stale.remove(&scope);
            let input = json!({ "project": scope });
            cx.ask(
                "note.list",
                input,
                on(move |s: &mut Self, _: &mut Cx, answer: Answer| {
                    s.asking.remove(&scope);
                    let tree = s.trees.remove(&scope).unwrap_or_default().after(answer);
                    if first && !tree.entries.is_empty() {
                        s.open.insert(scope.clone());
                    }
                    s.trees.insert(scope, tree);
                }),
            );
        }
        self.begun = true;
        self.look(cx);

        let shows = self.two.wide || self.two.inside;
        let Some((scope, path)) = self.chosen_note().filter(|_| shows) else {
            return;
        };
        let key = format!("{scope}/{path}");
        let same = self.note.as_ref().is_some_and(|(k, _)| *k == key);
        if (same && !self.read_again) || self.reading.as_ref() == Some(&key) {
            return;
        }
        self.read_again = false;
        self.reading = Some(key.clone());
        cx.ask(
            "note.get",
            json!({ "project": scope, "path": path }),
            on(move |s: &mut Self, _: &mut Cx, answer: Answer| {
                if s.reading.as_ref() == Some(&key) {
                    s.reading = None;
                    s.note = Some((key, answer.map_err(|e| e.message)));
                }
            }),
        );
    }

    fn changed(&mut self, _cx: &mut Cx) {
        self.stale.extend(self.trees.keys().cloned());
        self.read_again = true;
        // what was found may be another by now
        if !self.looked.is_empty() && self.looking == 0 {
            self.looked = String::new();
        }
    }

    fn context(&self, _cx: &Cx) -> Map<String, Value> {
        let mut out = Map::new();
        if let Some((scope, path)) = self.chosen() {
            out.insert("project".into(), json!(scope));
            if !path.is_empty() {
                out.insert("path".into(), json!(path));
                out.insert("from".into(), json!(path));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use forge_protocol::wire::Failure;
    use ratatui::{Terminal, backend::TestBackend};

    use super::*;
    use crate::{
        catalogue::Catalogue,
        tui::{App, Wish, data::Project},
    };

    fn home(projects: &[(&str, &str)]) -> Cx {
        let mut cx = Cx::new(Catalogue::default());
        let one = |(id, status): &(&str, &str)| Project {
            id: (*id).into(),
            name: (*id).into(),
            status: (*status).into(),
            ..Project::default()
        };
        cx.data.projects = projects.iter().map(one).collect();
        cx.data.ready = true;
        cx
    }
    fn draw(s: &mut Notes, cx: &Cx, width: u16) -> String {
        let mut terminal = Terminal::new(TestBackend::new(width, 10)).unwrap();
        let drawn = terminal.draw(|f| s.draw(f, f.area(), cx)).unwrap();
        drawn.buffer.content().iter().map(|cell| cell.symbol()).collect()
    }
    fn read(s: &mut Notes, project: &str, paths: &[&str]) {
        let tree = Tree::default().after(answer(paths, &[]));
        s.trees.insert(project.into(), tree);
    }

    #[test]
    fn the_cursor_waits_on_the_first_project_until_all_were_read() {
        let mut cx = home(&[("one", "active"), ("two", "active"), ("three", "active")]);
        let mut s = Notes::default();
        draw(&mut s, &cx, 120);
        read(&mut s, "three", &["a.md"]);
        draw(&mut s, &cx, 120);
        assert_eq!(s.list.on.as_deref(), Some("three"));
        read(&mut s, "two", &["a.md"]);
        draw(&mut s, &cx, 120);
        assert_eq!(s.list.on.as_deref(), Some("two"));

        // the user is on it now
        s.key(&mut cx, &KeyEvent::from(KeyCode::Up));
        read(&mut s, "one", &["a.md"]);
        draw(&mut s, &cx, 120);
        assert_eq!(s.list.on.as_deref(), Some("two"));
    }

    #[test]
    fn an_archived_project_shows_only_while_it_is_the_opened_one() {
        let mut cx = home(&[("one", "active"), ("old", "archived")]);
        let mut s = Notes::default();
        read(&mut s, "one", &["a.md"]);
        assert!(s.open(&mut cx, &Target::Notes("old".into())));
        s.care(&mut cx);
        assert!(s.asking.contains("old"));
        draw(&mut s, &cx, 120);
        assert_eq!(s.list.on.as_deref(), Some("old"));
        s.left();
        assert_eq!(s.listed(&cx), ["one"]);
    }

    #[test]
    fn the_notice_is_whole_in_a_narrow_terminal_and_below_a_search_not_typed_yet() {
        let mut cx = home(&[("one", "active")]);
        let mut s = Notes::default();
        read(&mut s, "one", &[]);
        assert!(draw(&mut s, &cx, 40).contains(t("note.none-yet")));
        s.key(&mut cx, &KeyEvent::from(KeyCode::Char('/')));
        let shown = draw(&mut s, &cx, 100);
        assert!(shown.contains(t("note.none-yet")) && !shown.contains(t("note.choose")));
    }

    /// Answers what the screens ask, with one project; how many times its notes were read.
    fn reads(app: &mut App, unread: &[&str]) -> usize {
        let mut times = 0;
        loop {
            let wishes = app.wishes();
            if wishes.is_empty() {
                return times;
            }
            for w in wishes {
                let Wish::Ask { action, then, .. } = w else { continue };
                let given = match action.as_str() {
                    "area.list" => Ok(json!({ "areas": [], "current": "all" })),
                    "project.list" => Ok(json!({ "projects": [{ "id": "loja", "status": "active" }] })),
                    "home.tasks" => Ok(json!({ "boards": {} })),
                    "note.list" => {
                        times += 1;
                        answer(&["a.md"], unread)
                    }
                    _ => continue,
                };
                app.answered(then, given);
            }
        }
    }

    #[test]
    fn a_project_that_failed_is_read_again_when_the_screen_is_opened_again() {
        let mut app = App::new(Catalogue::default());
        let press = |app: &mut App, c: char| app.key(&KeyEvent::from(KeyCode::Char(c)));
        assert_eq!(reads(&mut app, &[]), 0);
        press(&mut app, '5');
        assert_eq!(reads(&mut app, &["b.md"]), 1);
        press(&mut app, '5');
        assert_eq!(reads(&mut app, &["b.md"]), 0, "it was already there");

        press(&mut app, '1');
        assert_eq!(reads(&mut app, &["b.md"]), 0);
        press(&mut app, '5');
        assert_eq!(reads(&mut app, &["b.md"]), 1);

        // from another screen, by what it opens
        press(&mut app, '1');
        app.cx.go(Target::Notes("loja".into()));
        app.look();
        assert_eq!(reads(&mut app, &[]), 1);

        // it was read: nothing to ask for
        press(&mut app, '1');
        press(&mut app, '5');
        assert_eq!(reads(&mut app, &[]), 0);
    }

    fn answer(paths: &[&str], unread: &[&str]) -> Answer {
        let entries: Vec<Value> = paths.iter().map(|p| json!({ "path": p })).collect();
        Ok(json!({ "entries": entries, "order": {}, "unread": unread }))
    }
    fn paths(tree: &Tree) -> Vec<&str> {
        let mut out: Vec<&str> = tree.entries.iter().map(|e| e.path.as_str()).collect();
        out.sort_unstable();
        out
    }
    fn before() -> Tree {
        let mut tree = Tree::default().after(answer(&["a.md", "plans", "plans/b.md", "plans-2.md"], &[]));
        tree.order.insert(String::new(), vec!["plans".into()]);
        tree
    }

    #[test]
    fn what_could_not_be_read_stays_as_it_was() {
        // only what is in the folder that failed: the others are gone
        let some = before().after(answer(&["a.md", "plans"], &["plans"]));
        assert_eq!(paths(&some), ["a.md", "plans", "plans/b.md"]);
        assert_eq!(some.unread, Some("note.unread-some"));

        let whole = before().after(answer(&[], &[""]));
        assert_eq!(paths(&whole), paths(&before()));
        assert_eq!((whole.unread, whole.order.len()), (Some("note.unread"), 1));

        let refused = Failure {
            code: "home".into(),
            message: String::new(),
            hint: None,
        };
        let failed = before().after(Err(refused));
        assert_eq!(paths(&failed), paths(&before()));
        assert_eq!(failed.unread, Some("note.unread"));

        let again = failed.after(answer(&["a.md"], &[]));
        assert_eq!((paths(&again), again.unread), (vec!["a.md"], None));
    }

    #[test]
    fn a_project_with_nothing_read_says_so_though_its_folder_opened() {
        let tree = Tree::default().after(answer(&[], &["a.md"]));
        assert_eq!(tree.unread, Some("note.unread"));
    }
}
