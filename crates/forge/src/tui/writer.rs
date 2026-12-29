//! Where a note is written: the whole screen, saved with Ctrl+S. A save over a note that changed elsewhere asks which to
//! keep; the text stays here until it is saved or thrown away on purpose.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use forge_protocol::wire::Failure;
use ratatui::{Frame, layout::Rect, text::Line, widgets::Clear};
use serde_json::{Value, json};

use super::{
    App, Cx, Flow, Hint, Layer, Target,
    menu::{Choice, Menu},
    rows::span,
    theme,
    writing::Writing,
};
use crate::{
    lang::{t, tv},
    text::{cut, line, width},
};

/// For the help: what every place where text is written understands.
pub const KEYS: &[Hint] = &[
    ("Ctrl+S", "key.save"),
    ("Ctrl+E", "key.editor"),
    ("Alt+U Alt+R", "key.undo-redo"),
    ("Ctrl+W", "key.word"),
    ("Ctrl+K", "key.line"),
    ("Ctrl+←→", "key.words"),
    ("Ctrl+Home End", "key.ends"),
];

pub struct Writer {
    project: String,
    path: String,
    title: String,
    text: Writing,
    /// As it is in the file, as far as is known here.
    saved: String,
    /// Which version of the file that is.
    base: Value,
    saving: Option<String>,
    /// Closes when the save is done.
    leaves: bool,
    wrong: Option<String>,
    number: u64,
}

impl Writer {
    pub fn open(cx: &mut Cx, project: &str, note: &Value) {
        let body = note["body"].as_str().unwrap_or_default();
        let number = cx.number();
        cx.open(Self {
            project: project.into(),
            path: note["path"].as_str().unwrap_or_default().into(),
            title: line(note["title"].as_str().unwrap_or_default()),
            text: Writing::new(body, false),
            saved: body.into(),
            base: note["mtime"].clone(),
            saving: None,
            leaves: false,
            wrong: None,
            number,
        });
    }

    fn save(&mut self, cx: &mut Cx, force: bool) {
        if self.saving.is_some() {
            return;
        }
        let text = self.text.text();
        if text == self.saved && !force {
            if self.leaves {
                let number = self.number;
                cx.later(move |app| app.close(number));
            }
            return;
        }
        let mut input = json!({ "project": self.project, "path": self.path, "body": text });
        if !force {
            input["base"] = self.base.clone();
        }
        self.saving = Some(text);
        self.wrong = None;
        let number = self.number;
        cx.ask("note.save", input, move |app, answer| {
            let Some(me) = app.layer::<Self>(number) else {
                return match answer {
                    Ok(_) => {}
                    Err(e) => app.cx.fail(&e),
                };
            };
            let sent = me.saving.take().unwrap_or_default();
            match answer {
                Ok(v) => {
                    me.saved = sent;
                    me.base = v["mtime"].clone();
                    let leaves = me.leaves && me.text.text() == me.saved;
                    let title = me.title.clone();
                    if leaves {
                        app.close(number);
                        app.cx.say(tv("toast.saved", &[("name", &title)]));
                    }
                }
                Err(e) => {
                    me.leaves = false;
                    me.refused(&e);
                    if e.code == "stale" {
                        ask_which(&mut app.cx, number);
                    }
                }
            }
        });
    }

    fn refused(&mut self, e: &Failure) {
        self.wrong = Some(line(&e.message));
    }
}

fn ask_which(cx: &mut Cx, number: u64) {
    let choices = vec![
        Choice::new(t("stale.go-on")),
        Choice::new(t("stale.mine")).note(t("stale.mine.note")),
        Choice::new(t("stale.theirs")).note(t("stale.theirs.note")),
    ];
    cx.open(Menu::new(t("stale.title"), choices, move |app, i| {
        let Some(me) = app.layer::<Writer>(number) else { return };
        let input = json!({ "project": me.project, "path": me.path });
        match i {
            1 => {
                // it is found again by its number, since it asks with what it holds
                let at = app.layers.iter().position(|l| l.number() == number);
                let Some(at) = at else { return };
                let mut layer = app.layers.remove(at);
                let any: &mut dyn std::any::Any = &mut *layer;
                if let Some(me) = any.downcast_mut::<Writer>() {
                    me.save(&mut app.cx, true);
                }
                app.layers.insert(at, layer);
            }
            2 => app.cx.ask("note.get", input, move |app, answer| match answer {
                Ok(v) => {
                    if let Some(me) = app.layer::<Writer>(number) {
                        me.text.put(v["body"].as_str().unwrap_or_default());
                        me.saved = me.text.text();
                        me.base = v["mtime"].clone();
                        me.wrong = None;
                        app.cx.say(t("stale.loaded"));
                    }
                }
                Err(e) => app.cx.fail(&e),
            }),
            _ => {}
        }
    }));
}

impl Layer for Writer {
    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        f.render_widget(Clear, area);
        let (state, style) = match (&self.wrong, &self.saving) {
            (Some(why), _) => (why.clone(), theme::bad()),
            (_, Some(_)) => (t("note.saving").into(), theme::dim()),
            _ if self.is_dirty() => (t("note.unsaved").into(), theme::warn()),
            _ => (t("note.saved").into(), theme::dim()),
        };
        let state = cut(&state, area.width as usize / 2);
        let w = width(&state) as u16;
        let top = Rect::new(area.x + 1, area.y, area.width - 2, 1);
        let room = (top.width - w) as usize;
        let title = cut(&self.title, room.saturating_sub(2));
        let place = cut(
            &cx.data.scope_name(&self.project),
            room.saturating_sub(width(&title) + 4),
        );
        let head = vec![span(title, theme::title()), span(format!("  {place}"), theme::dim())];
        f.render_widget(Line::from(head), top);
        f.render_widget(span(state, style), Rect::new(top.right() - w, top.y, w, 1));
        // a line is easier to read when it is not as wide as the screen
        let size = area.width.saturating_sub(2).min(100);
        let text = Rect::new(
            area.x + (area.width - size) / 2,
            area.y + 2,
            size,
            area.height.saturating_sub(2),
        );
        self.text.draw(f, text, theme::plain(), true);
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> Flow {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Char('s') if ctrl => self.save(cx, false),
            KeyCode::Char('e') if ctrl => {
                let number = self.number;
                cx.edit(self.text.text(), move |app, text| {
                    if let Some(me) = app.layer::<Self>(number) {
                        me.text.put(&text);
                    }
                });
            }
            KeyCode::Esc if !self.is_dirty() => return Flow::Close,
            KeyCode::Esc => {
                let number = self.number;
                let choices = vec![
                    Choice::new(t("lose.save")),
                    Choice::new(t("lose.stay")),
                    Choice::new(t("lose.close")),
                ];
                cx.open(Menu::new(t("lose.title"), choices, move |app, i| match i {
                    0 => {
                        if let Some(me) = app.layer::<Self>(number) {
                            me.leaves = true;
                        }
                        app.key(&KeyEvent::new(KeyCode::Char('s'), KeyModifiers::CONTROL));
                    }
                    2 => app.close(number),
                    _ => {}
                }));
            }
            KeyCode::Tab => self.text.insert("  "),
            _ => {
                self.text.key(key);
            }
        }
        Flow::Stay
    }

    fn paste(&mut self, _cx: &mut Cx, text: &str) {
        self.text.insert(text);
    }
    fn mouse(&mut self, _cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.text.wheel(true),
            MouseEventKind::ScrollUp => self.text.wheel(false),
            _ => {
                self.text.click(mouse.column, mouse.row);
            }
        }
        Flow::Stay
    }
    fn hints(&self) -> Vec<Hint> {
        vec![
            ("Ctrl+S", "key.save"),
            ("Esc", "key.close"),
            ("Ctrl+E", "key.editor"),
            ("Alt+U", "key.undo"),
        ]
    }
    fn is_dirty(&self) -> bool {
        self.text.text() != self.saved
    }
    fn number(&self) -> u64 {
        self.number
    }
}

/// Reads a note and opens it to be written.
pub fn write_note(cx: &mut Cx, project: &str, path: &str) {
    let input = json!({ "project": project, "path": path });
    let project = project.to_string();
    cx.ask("note.get", input, move |app, answer| match answer {
        Ok(note) => Writer::open(&mut app.cx, &project, &note),
        Err(e) => app.cx.fail(&e),
    });
}

/// A new note: its name and place first, then its text.
pub fn new_note(cx: &mut Cx, project: &str, folder: &str) {
    use super::form::{Field, Form};
    let fields = vec![
        Field::line("title", t("field.title"), "").about(t("note.title.about")),
        Field::choice(
            "project",
            t("field.project"),
            super::screens::scopes(cx, project),
            project,
        ),
        Field::line("folder", t("field.folder"), folder).about(t("note.folder.about")),
    ];
    let send = |f: &Form, _: bool| {
        let title = f.value("title");
        if title.trim().is_empty() {
            return Err(t("note.no-title").to_string());
        }
        // a "/" in the title is not a folder
        let name = title.trim().replace(['/', '\\'], "-");
        let folder = f.value("folder");
        let folder = folder.trim().trim_matches('/');
        let path = if folder.is_empty() {
            format!("{name}.md")
        } else {
            format!("{folder}/{name}.md")
        };
        let input = json!({ "project": f.value("project"), "path": path, "title": title.trim() });
        Ok(vec![("note.create".to_string(), input)])
    };
    let form = Form::new(cx, t("note.new"), fields, send, |app: &mut App, f, note| {
        let project = f.value("project");
        let path = note["path"].as_str().unwrap_or_default().to_string();
        app.cx.go(Target::Note(project.clone(), path));
        Writer::open(&mut app.cx, &project, &note);
    });
    cx.open(form);
}
