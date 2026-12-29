//! Questions answered one at a time, and sent together: those of an agent, and the criteria that the user tried.

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect};
use serde_json::Value;

use super::sheet::Sheet;
use crate::{
    lang::{t, tv},
    text::line,
    tui::{
        Cx, Flow, Hint, Layer,
        form::{Field, Form},
        frame,
        menu::{Choice, Menu},
        rows::{Click, Row, Rows, span},
        theme,
    },
};

/// One way to answer.
pub struct Way {
    pub name: String,
    pub note: String,
    /// It asks for the user's words, under this name.
    pub writes: Option<&'static str>,
    /// What is sent, but for what is written.
    pub value: Value,
}

pub struct Asked {
    pub id: String,
    pub text: String,
    pub about: String,
    pub ways: Vec<Way>,
}

/// The way chosen, and the words of the user.
type Given = (usize, String);

pub struct Quiz {
    pub title: String,
    pub all: Vec<Asked>,
    /// The name of the action and what goes with every answer.
    pub action: &'static str,
    pub input: Value,
    /// Where the answers go in the input.
    pub into: &'static str,
    /// What to say when it is done.
    pub done: &'static str,
    /// Every one has to be answered.
    pub whole: bool,
    /// A last word of the user goes along.
    pub comments: bool,
    /// Sent when nothing is answered.
    pub instead: Option<(&'static str, Value)>,
    pub number: u64,
    given: Vec<Option<Given>>,
    comment: String,
    at: usize,
    rows: Rows,
    busy: bool,
    wrong: Option<String>,
}

const SEND: &str = "send";
const COMMENT: &str = "comment";

impl Quiz {
    pub fn new(cx: &mut Cx, title: String, all: Vec<Asked>, action: &'static str, input: Value) -> Self {
        Self {
            title,
            given: all.iter().map(|_| None).collect(),
            all,
            action,
            input,
            into: "answers",
            done: "sp.answeredToast",
            whole: false,
            comments: false,
            instead: None,
            number: cx.number(),
            comment: String::new(),
            at: 0,
            rows: Rows::default(),
            busy: false,
            wrong: None,
        }
    }

    fn answered(&self) -> usize {
        self.given.iter().flatten().count()
    }
    fn go(&mut self, to: usize) {
        self.at = to.min(self.all.len());
        self.rows.restart();
        if self.at == self.all.len() {
            self.rows.choose(SEND);
        } else if let Some((way, _)) = self.given.get(self.at).and_then(Option::as_ref) {
            self.rows.choose(way.to_string());
        }
    }
    fn answer(&mut self, at: usize, way: usize, text: String) {
        self.given[at] = Some((way, text));
        self.wrong = None;
        self.go(at + 1);
    }

    fn send(&mut self, cx: &mut Cx) {
        if self.busy {
            return;
        }
        let n = self.answered();
        if self.whole && n < self.all.len() {
            self.wrong = Some(t("cl.answerAll").into());
            let open = self.given.iter().position(Option::is_none);
            return self.go(open.unwrap_or(0));
        }
        let mut input = self.input.clone();
        match &self.instead {
            Some((name, value)) if n == 0 => input[*name] = value.clone(),
            _ => {
                let one = |(q, g): (&Asked, &Option<Given>)| {
                    let (way, text) = g.as_ref()?;
                    let way = &q.ways[*way];
                    let mut v = way.value.clone();
                    v["id"] = q.id.clone().into();
                    if let Some(name) = way.writes {
                        v[name] = text.clone().into();
                    }
                    Some(v)
                };
                input[self.into] = self.all.iter().zip(&self.given).filter_map(one).collect();
            }
        }
        if !self.comment.trim().is_empty() {
            input["comment"] = self.comment.trim().into();
        }
        self.busy = true;
        let (number, done) = (self.number, self.done);
        cx.ask(self.action, input, move |app, answer| match answer {
            Ok(_) => {
                app.close(number);
                app.cx.say(t(done));
            }
            Err(e) => match app.layer::<Self>(number) {
                Some(q) => {
                    q.busy = false;
                    q.wrong = Some(line(&e.message));
                }
                None => app.cx.fail(&e),
            },
        });
    }

    fn enter(&mut self, cx: &mut Cx) {
        let Some(key) = self.rows.on.clone() else { return };
        let number = self.number;
        if key == SEND {
            return self.send(cx);
        }
        if key == COMMENT {
            let field = Field::long("text", t("iv.comment"), &self.comment);
            let form = Form::new(
                cx,
                t("iv.comment"),
                vec![field],
                |_, _| Ok(vec![]),
                move |app, f, _| {
                    let text = f.value("text");
                    if let Some(q) = app.layer::<Self>(number) {
                        q.comment = text;
                    }
                },
            );
            return cx.open(form);
        }
        let Ok(way) = key.parse::<usize>() else { return };
        let at = self.at;
        let Some(asked) = self.all.get(at) else { return };
        if asked.ways[way].writes.is_none() {
            return self.answer(at, way, String::new());
        }
        let was = self.given[at].as_ref().filter(|(w, _)| *w == way);
        let was = was.map(|(_, text)| text.clone()).unwrap_or_default();
        let field = Field::long("text", &asked.ways[way].name, &was).about(asked.text.clone());
        let send = |f: &Form, _: bool| {
            if f.value("text").trim().is_empty() {
                Err(t("form.required").into())
            } else {
                Ok(vec![])
            }
        };
        let form = Form::new(cx, asked.id.clone(), vec![field], send, move |app, f, _| {
            let text = f.value("text").trim().to_string();
            if let Some(q) = app.layer::<Self>(number) {
                q.answer(at, way, text);
            }
        });
        cx.open(form);
    }

    fn rows(&self, room: usize) -> Vec<Row> {
        let mut s = Sheet::new(room);
        if let Some(q) = self.all.get(self.at) {
            s.say(&q.text, theme::bold());
            if !q.about.is_empty() {
                s.note(&q.about);
            }
            s.blank();
            for (i, way) in q.ways.iter().enumerate() {
                let given = self.given[self.at].as_ref().filter(|(w, _)| *w == i);
                let mark = if given.is_some() { "● " } else { "○ " };
                let mut left = vec![span(mark, theme::accent()), span(line(&way.name), theme::plain())];
                if !way.note.is_empty() {
                    left.push(span(format!("  {}", way.note), theme::dim()));
                }
                s.pick(&i.to_string(), left);
                if let Some((_, text)) = given.filter(|(_, text)| !text.is_empty()) {
                    s.note(text);
                }
            }
        } else {
            for (q, g) in self.all.iter().zip(&self.given) {
                let said = match g {
                    Some((way, text)) if q.ways[*way].writes.is_some() => format!("{}: {text}", q.ways[*way].name),
                    Some((way, _)) => q.ways[*way].name.clone(),
                    None => "—".into(),
                };
                s.spans(
                    vec![
                        span(format!("{} ", q.id), theme::dim()),
                        span(line(&q.text), theme::dim()),
                    ],
                    "",
                );
                s.spans(vec![span(format!("  {}", line(&said)), theme::plain())], "  ");
            }
            s.blank();
            if self.comments {
                s.pick(
                    COMMENT,
                    vec![span("› ", theme::accent()), span(t("iv.comment"), theme::plain())],
                );
                if !self.comment.trim().is_empty() {
                    s.note(&self.comment);
                }
            }
            s.pick(
                SEND,
                vec![span("› ", theme::accent()), span(self.sends(), theme::bold())],
            );
        }
        s.rows
    }
    fn sends(&self) -> String {
        let (n, total) = (self.answered(), self.all.len());
        if self.whole {
            let wrong = |g: &Given| g.0 == 1;
            let any = self.given.iter().flatten().any(wrong);
            return t(if any { "cl.sendBack" } else { "cl.allRight" }).into();
        }
        match n {
            0 if self.instead.is_some() => t("sp.allRecommended").into(),
            n if n < total => tv("sp.sendSome", &[("n", &n), ("total", &total)]),
            _ => t("sp.send").into(),
        }
    }
}

impl Sheet {
    /// A row to choose, whose layer knows what it does.
    fn pick(&mut self, key: &str, left: Vec<ratatui::text::Span<'static>>) {
        self.item(key, left, super::decide::Act::Nothing);
    }
}

impl Layer for Quiz {
    fn draw(&mut self, f: &mut Frame, area: Rect, _cx: &Cx) {
        let title = if self.at < self.all.len() && self.all.len() > 1 {
            format!("{} · {}/{}", self.title, self.at + 1, self.all.len())
        } else {
            self.title.clone()
        };
        let w = area.width.min(96);
        let rows = self.rows(w.saturating_sub(6) as usize);
        let more = u16::from(self.wrong.is_some()) * 2;
        let mut inside = frame(f, area, (w, rows.len() as u16 + 2 + more), &title);
        if let Some(wrong) = &self.wrong {
            let last = Rect::new(inside.x + 1, inside.bottom() - 1, inside.width - 1, 1);
            f.render_widget(span(wrong.clone(), theme::bad()), last);
            inside.height = inside.height.saturating_sub(2);
        }
        self.rows.draw(f, inside, &rows, true);
    }

    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> Flow {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Esc if self.is_dirty() => {
                let number = self.number;
                let choices = vec![Choice::new(t("lose.stay")), Choice::new(t("lose.close"))];
                cx.open(Menu::new(t("lose.title"), choices, move |app, i| {
                    if i == 1 {
                        app.close(number);
                    }
                }));
            }
            KeyCode::Esc => return Flow::Close,
            KeyCode::Char('s') if ctrl => self.send(cx),
            KeyCode::Enter | KeyCode::Char(' ') => self.enter(cx),
            KeyCode::Tab | KeyCode::Right => self.go(self.at + 1),
            KeyCode::BackTab | KeyCode::Left => self.go(self.at.saturating_sub(1)),
            _ => {
                self.rows.key(key);
            }
        }
        Flow::Stay
    }
    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) -> Flow {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => {
                if !matches!(self.rows.click(mouse.column, mouse.row), Click::Nothing) {
                    self.enter(cx);
                }
            }
        }
        Flow::Stay
    }
    fn hints(&self) -> Vec<Hint> {
        vec![
            ("Enter", "key.choose"),
            ("Tab", "key.next"),
            ("Shift+Tab", "key.previous"),
            ("Ctrl+S", "key.send"),
            ("Esc", "key.cancel"),
        ]
    }
    fn is_dirty(&self) -> bool {
        self.answered() > 0 || !self.comment.trim().is_empty()
    }
    fn number(&self) -> u64 {
        self.number
    }
}
