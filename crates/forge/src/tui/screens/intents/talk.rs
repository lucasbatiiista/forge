//! The conversation with the agent that works on an intent inside Forge, as it happens.

use crossterm::event::{KeyCode, KeyEvent, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    decide::{change_agent, command, write},
    model::{Intent, Item, Live, text, via_name},
    sheet::Sheet,
};
use crate::{
    lang::{any, fill, t, tv},
    text::{cut, line, width},
    tui::{
        Cx, Hint,
        form::{Field, Form},
        rows::{Row, Rows, span},
        theme,
    },
};

pub struct Talk {
    of: String,
    view: Option<Live>,
    items: Vec<Item>,
    partial: String,
    rows: Rows,
    /// Each item as lines, for the width they were made for: only what comes is drawn again.
    drawn: (usize, usize, Vec<Row>),
}

impl Default for Talk {
    fn default() -> Self {
        Self {
            of: String::new(),
            view: None,
            items: Vec::new(),
            partial: String::new(),
            rows: Rows::at_the_end(),
            drawn: Default::default(),
        }
    }
}

/// What the agent did, in the user's words.
pub fn action_text(x: &Item) -> String {
    let tool = x.tool.as_deref().unwrap_or_default();
    match any(&format!("ag.tool.{tool}")) {
        Some(said) if tool != "other" => fill(said, &[("what", &line(&x.text))]),
        _ => tv("ag.tool.other", &[("what", &line(&tool.replace('_', " ")))]),
    }
}

pub fn why_failed(detail: &str, agent: Option<&str>) -> String {
    let id = agent.unwrap_or_default();
    let name = via_name(id);
    let sign_in = match id {
        "antigravity" => "agy login",
        "codex" => "codex login",
        "claude-code" => "claude /login",
        _ => "",
    };
    match detail {
        "not-signed-in" => tv("ag.notSignedIn", &[("agent", &name), ("command", &sign_in)]),
        "acted-alone" => tv("ag.actedAlone", &[("agent", &name)]),
        _ => detail.into(),
    }
}

/// How a turn ended.
fn note_text(x: &Item, agent: Option<&str>) -> String {
    let detail = x.detail.as_deref().unwrap_or_default();
    if matches!(x.text.as_str(), "reviewed" | "review-clean") {
        let (by, n) = detail.split_once(' ').unwrap_or((detail, "0"));
        let one = if n == "1" && x.text == "reviewed" { "-one" } else { "" };
        let said = any(&format!("ag.note.{}{one}", x.text)).unwrap_or_default();
        return fill(said, &[("agent", &via_name(by)), ("n", &n)]);
    }
    let said = any(&format!("ag.note.{}", x.text)).map_or_else(|| line(&x.text), str::to_string);
    format!("{said} {}", why_failed(detail, agent))
}

impl Talk {
    pub fn open(&mut self) {
        self.rows.restart();
    }
    /// Of this intent, once it came.
    pub fn live(&self, key: &str) -> Option<&Live> {
        self.view.as_ref().filter(|_| self.of == key)
    }

    pub fn told(&mut self, key: &str, e: &Value) {
        let kind = text(e, "type");
        if kind != "all" && self.of != key {
            return;
        }
        match kind {
            "all" => {
                if self.of != key {
                    self.rows.restart();
                }
                self.of = key.into();
                self.items = Vec::deserialize(&e["items"]).unwrap_or_default();
                self.partial = text(e, "partial").into();
                self.drawn = Default::default();
                self.view = Live::deserialize(&e["view"]).ok();
            }
            "item" => {
                self.items.extend(Item::deserialize(&e["item"]).ok());
                self.partial.clear();
            }
            "partial" => self.partial = text(e, "text").into(),
            "view" => {
                self.view = Live::deserialize(&e["view"]).ok();
                if self.view.as_ref().is_none_or(|v| v.state != "running") {
                    self.partial.clear();
                }
            }
            _ => {}
        }
        let note = self.items.iter().rev().find(|x| x.kind == "note");
        if let Some(v) = &mut self.view {
            v.failure = note.and_then(|x| x.detail.clone());
        }
    }

    fn items(&mut self, room: usize) {
        if self.drawn.0 != room || self.drawn.1 > self.items.len() {
            self.drawn = (room, 0, Vec::new());
        }
        let agent = self.view.as_ref().and_then(|v| v.agent.clone());
        let mut s = Sheet::new(room);
        s.rows = std::mem::take(&mut self.drawn.2);
        for (n, x) in self.items.iter().enumerate().skip(self.drawn.1) {
            let after_tool = n > 0 && self.items[n - 1].kind == "tool" && x.kind == "tool";
            if !after_tool {
                s.blank();
            }
            match x.kind.as_str() {
                "user" => {
                    s.note(t("ag.you"));
                    s.say(&x.text, theme::accent());
                }
                "tool" => {
                    let said = cut(&action_text(x), s.room.saturating_sub(2));
                    s.rows.push(Row::text(vec![span(format!("· {said}"), theme::dim())]));
                }
                "note" => s.say(&note_text(x, agent.as_deref()), theme::warn()),
                _ => s.markdown(&x.text),
            }
        }
        self.drawn = (room, self.items.len(), s.rows);
    }

    pub fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx, i: &Intent, agents: Option<&Value>) {
        let _ = cx;
        let size = Rect {
            width: area.width.min(110),
            ..area
        };
        let room = size.width as usize - 3;
        let mut foot = Sheet::new(room);
        let mut rows = Vec::new();
        if self.of == i.key() {
            self.items(room);
            let mut s = Sheet::new(room);
            s.rows = self.drawn.2.clone();
            if !self.partial.trim().is_empty() {
                s.blank();
                s.markdown(&self.partial);
            }
            for q in self.view.iter().flat_map(|v| &v.queued) {
                s.blank();
                s.note(t("ag.queued"));
                s.say(q, theme::accent());
            }
            if s.rows.is_empty() {
                s.note(t("ag.empty"));
            }
            rows = s.rows;
        }
        if let Some(v) = self.live(&i.key()) {
            let last = agents.and_then(|a| a["last"].as_str());
            let who = v.who().or(v.agent.as_deref()).or(last);
            let name = who.map(via_name).unwrap_or_default();
            let (said, style) = match v.state.as_str() {
                "running" => (
                    v.activity.as_ref().map_or(t("ag.startingUp").into(), action_text),
                    theme::accent(),
                ),
                "stopping" => (t("ag.stopping").into(), theme::warn()),
                "none" => (t("ag.firstMessage").into(), theme::dim()),
                s => {
                    let said = any(&format!("ag.paused.{s}")).unwrap_or_default();
                    (fill(said, &[("agent", &name)]), theme::dim())
                }
            };
            let said = if said.starts_with(&name) {
                said
            } else {
                format!("{name} · {said}")
            };
            let said = cut(&said, room);
            foot.rows.push(Row::text(vec![span(said, style)]));
            if v.api_key {
                foot.say(t("ag.apiKey"), theme::warn());
            }
            let percent = |k: &str| v.usage[k].as_f64().map(|n| n.round() as i64);
            if let (Some(session), Some(week)) = (percent("session"), percent("week")) {
                foot.note(&tv("ag.usage", &[("session", &session), ("week", &week)]));
            }
            let own = [
                span(format!("{} ", t("in.byCommand")), theme::dim()),
                span(command(i, who), theme::plain()),
            ];
            // to be copied: whole, in a line of its own when it has to
            if own.iter().map(|x| width(&x.content)).sum::<usize>() <= room {
                foot.rows.push(Row::text(own.into()));
            } else {
                foot.rows.extend(own.map(|x| Row::text(vec![x])));
            }
        }
        let h = (foot.rows.len() as u16 + 1).min(size.height / 2);
        let list = Rect {
            height: size.height - h,
            ..size
        };
        self.rows.draw(f, list, &rows, true);
        let mut under = Rows::default();
        let below = Rect::new(size.x, list.bottom() + 1, size.width, h - 1);
        under.draw(f, below, &foot.rows, false);
    }

    pub fn key(&mut self, cx: &mut Cx, i: &Intent, agents: Option<&Value>, key: &KeyEvent) -> bool {
        if !key.modifiers.is_empty() {
            return self.rows.key(key);
        }
        let live = self.live(&i.key()).cloned();
        match key.code {
            KeyCode::Enter | KeyCode::Char('w') if i.is_active() => {
                let title = t("ag.message");
                let input = i.with(&json!({}));
                let field = Field::long("text", title, "");
                // the words stay in the form until the agent has them
                let send = move |f: &Form, force: bool| {
                    let said = f.value("text");
                    if said.trim().is_empty() {
                        return Err(t("form.required").to_string());
                    }
                    let mut input = input.clone();
                    input["message"] = said.trim().into();
                    if force {
                        input["force"] = true.into();
                    }
                    Ok(vec![("conversation.write".to_string(), input)])
                };
                let form = Form::new(cx, title, vec![field], send, |_, _, _| {});
                let form = form.firm().anyway("exists", "ag.elsewhere", "ag.startAnyway");
                cx.open(form);
            }
            KeyCode::Char('g') if i.is_active() => {
                if !live.is_some_and(|l| l.is_running()) {
                    write(cx, i, json!({}));
                }
            }
            KeyCode::Char('c') if i.is_active() => change_agent(cx, i, live.as_ref(), agents),
            _ => return self.rows.key(key),
        }
        true
    }
    pub fn mouse(&mut self, mouse: &MouseEvent) -> bool {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.rows.scroll(true, 3),
            MouseEventKind::ScrollUp => self.rows.scroll(false, 3),
            _ => {}
        }
        false
    }
    pub fn hints(&self, i: Option<&Intent>) -> Vec<Hint> {
        if !i.is_some_and(Intent::is_active) {
            return vec![("↑↓", "key.scroll"), ("Esc", "key.back")];
        }
        let mut out = vec![("Enter", "key.message"), ("Esc", "key.back"), ("↑↓", "key.scroll")];
        if self.view.as_ref().is_some_and(Live::is_running) {
            out.push(("s", "key.stop"));
        } else {
            out.push(("g", "key.go-on"));
        }
        out.push(("c", "key.agent"));
        out
    }
}
