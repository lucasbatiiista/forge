//! What is set: the user, this machine, the areas, the sync and the updates.

use crossterm::event::{KeyCode, KeyEvent, MouseEvent, MouseEventKind};
use ratatui::{Frame, layout::Rect, text::Span};
use serde_json::{Value, json};

use crate::{
    commands::machines::name_here,
    engine,
    lang::{any, count, t, tv},
    text::{ago, line, moment, pad},
    tui::{
        Answer, Cx, Hint, Screen, Tone, choose_system,
        data::ALL,
        form::{Field, Form},
        menu::{Choice, Menu},
        on,
        rows::{Click, Row, Rows, span},
        systems_of, theme,
    },
};

#[derive(Default)]
pub struct Settings {
    list: Rows,
    profile: Value,
    machine: Value,
    folder: Value,
    /// This computer, where its Forge can work in more than one system.
    here: Value,
    update: Value,
    asked: bool,
}

/// The area that shows on this machine.
pub fn choose_area(cx: &mut Cx) {
    let mut ids: Vec<String> = cx.data.all.iter().map(|a| a.id.clone()).collect();
    if ids.len() > 1 {
        ids.insert(0, ALL.into());
    }
    let choices = ids
        .iter()
        .map(|id| Choice::new(cx.data.area_name(id)).now(*id == cx.data.current))
        .collect();
    cx.open(Menu::new(t("area.title"), choices, move |app, i| {
        let name = app.cx.data.area_name(&ids[i]);
        app.cx.data.current = ids[i].clone(); // seen at once
        app.cx.act(
            "area.choose",
            json!({ "area": ids[i] }),
            tv("area.chosen", &[("name", &name)]),
        );
    }));
}

fn save_areas(cx: &mut Cx, all: Vec<Value>) {
    cx.act("area.save", json!({ "areas": all }), t("toast.done"));
}

/// A new area, or another name and color for one.
fn write_area(cx: &mut Cx, old: Option<Value>) {
    let text = |k: &str| old.as_ref().and_then(|a| a[k].as_str()).unwrap_or_default().to_string();
    let colors = ["blue", "green", "amber", "violet", "rose", "teal", "orange", "slate"];
    let name = |c: &str| any(&format!("color.{c}")).unwrap_or_default().to_string();
    let colors = colors.iter().map(|c| (c.to_string(), name(c))).collect();
    let mut name = Field::line("name", t("field.name"), &text("name"));
    if old.as_ref().is_some_and(|a| a["name"] == "") {
        name = name.about(t("area.first.about"));
    }
    let fields = vec![name, Field::choice("color", t("field.color"), colors, &text("color"))];
    let all = cx.data.areas.as_array().cloned().unwrap_or_default();
    let title = if old.is_some() { t("area.edit") } else { t("area.new") };
    let send = move |f: &Form, _: bool| {
        let mut all = all.clone();
        let new = match &old {
            Some(o) => all.iter_mut().find(|a| a["id"] == o["id"]),
            None => {
                all.push(json!({}));
                all.last_mut()
            }
        };
        if let Some(a) = new {
            a["name"] = json!(f.value("name").trim());
            a["color"] = json!(f.value("color"));
        }
        Ok(vec![("area.save".to_string(), json!({ "areas": all }))])
    };
    let form = Form::new(cx, title, fields, send, |app, _, _| app.cx.say(t("toast.done")));
    cx.open(form);
}

fn area_menu(cx: &mut Cx, id: &str) {
    let all = cx.data.areas.as_array().cloned().unwrap_or_default();
    let Some(at) = all.iter().position(|a| a["id"] == id) else {
        return;
    };
    let name = cx.data.area_name(id);
    let mut choices = vec![Choice::new(t("area.show")), Choice::new(t("area.edit"))];
    let mut does = vec!["show", "edit"];
    if at > 0 {
        choices.push(Choice::new(t("area.up")));
        does.push("up");
    }
    if all.len() > 1 {
        choices.push(Choice::new(t("area.remove")).note(t("area.remove.note")));
        does.push("remove");
    }
    let id = id.to_string();
    cx.open(Menu::new(name.clone(), choices, move |app, i| {
        let mut all = all;
        match does[i] {
            "show" => app.cx.act(
                "area.choose",
                json!({ "area": id }),
                tv("area.chosen", &[("name", &name)]),
            ),
            "edit" => write_area(&mut app.cx, Some(all[at].clone())),
            "up" => {
                all.swap(at, at - 1);
                save_areas(&mut app.cx, all);
            }
            _ => {
                all.remove(at);
                save_areas(&mut app.cx, all);
            }
        }
    }));
}

/// A field on its own, saved by an action that takes it.
fn write_one(cx: &mut Cx, title: &'static str, now: &str, about: &str, action: &'static str, name: &'static str) {
    let fields = vec![Field::line(name, title, now).about(about)];
    let send = move |f: &Form, _: bool| {
        let v = f.value(name).trim().to_string();
        let v = if name == "intervalMinutes" {
            json!(v.parse::<u64>().map_err(|_| t("sync.interval.about").to_string())?)
        } else {
            json!(v)
        };
        Ok(vec![(action.to_string(), json!({ name: v }))])
    };
    let form = Form::new(cx, title, fields, send, |app, _, _| {
        app.cx.say(t("toast.done"));
        app.cx.read_sync();
        on(|s: &mut Settings, _: &mut Cx, ()| s.asked = false)(app, ());
    });
    cx.open(form);
}

fn sync(cx: &mut Cx, keep: Option<&str>) {
    if cx.data.sync["running"] == true {
        return;
    }
    cx.data.sync["running"] = json!(true); // until it says itself
    let input = keep.map_or_else(|| json!({}), |k| json!({ "keep": k }));
    cx.ask("sync.run", input, |app, answer| {
        match answer {
            Ok(_) => app.cx.say(t("sync.done")),
            Err(e) => app.cx.fail(&e),
        }
        app.cx.data.sync["running"] = json!(false);
        app.cx.read_sync();
    });
}

/// Opens the folder of the data, or takes it to another place.
fn folder_menu(cx: &mut Cx, folder: &Value) {
    let mut choices = Vec::new();
    let mut does = Vec::new();
    if folder["manager"].is_string() {
        choices.push(Choice::new(t("folder.open")));
        does.push("open");
    }
    if folder["fixed"] == false {
        choices.push(Choice::new(t("folder.move")).note(t("folder.move.note")));
        does.push("move");
    }
    if does.is_empty() {
        return cx.say(t("folder.fixed"));
    }
    cx.open(Menu::new(t("settings.folder"), choices, move |app, i| match does[i] {
        "open" => app.cx.act("data.open", json!({}), t("folder.opened")),
        _ => move_folder(&mut app.cx),
    }));
}

fn move_folder(cx: &mut Cx) {
    let fields = vec![Field::line("path", t("folder.new"), "").about(t("folder.new.about"))];
    let send = |f: &Form, _: bool| {
        Ok(vec![(
            "data.check".to_string(),
            json!({ "path": f.value("path").trim() }),
        )])
    };
    let form = Form::new(cx, t("folder.move"), fields, send, |app, _, answer| {
        let path = answer["path"].as_str().unwrap_or_default().to_string();
        let existing = answer["existing"] == true;
        let (ask, yes) = if existing {
            ("folder.ask.existing", "folder.use")
        } else {
            ("folder.ask", "folder.move.yes")
        };
        let choices = vec![Choice::new(t(yes)), Choice::new(t("key.cancel"))];
        let title = tv(ask, &[("path", &line(&path))]);
        app.cx.open(Menu::new(title, choices, move |app, i| {
            if i == 0 {
                app.cx.say(t("folder.moving"));
                let input = json!({ "path": path, "useExisting": existing });
                let done = on(|s: &mut Settings, cx: &mut Cx, answer: Answer| match answer {
                    Ok(v) => {
                        s.folder["path"] = v["path"].clone(); // the engine is leaving: not asked now
                        cx.say(t("folder.moved"));
                    }
                    Err(e) => cx.fail(&e),
                });
                app.cx.ask("data.move", input, done);
            }
        }));
    });
    cx.open(form);
}

/// The parts in the order they are asked, each on until the user says no.
fn clear_data(cx: &mut Cx) {
    let asked = on(|_: &mut Settings, cx: &mut Cx, answer: Answer| match answer {
        Ok(v) if v["busy"] == true => cx.say(t("clear.busy")),
        Ok(v) => clear_form(cx, &v),
        Err(e) => cx.fail(&e),
    });
    cx.ask("data.clear-preview", json!({}), asked);
}
fn clear_form(cx: &mut Cx, preview: &Value) {
    let parts = preview["parts"].as_array().cloned().unwrap_or_default();
    let id = |p: &Value| p["id"].as_str().unwrap_or_default().to_string();
    let name = |id: &str| any(&format!("clear.part.{id}")).unwrap_or_default().to_string();
    let mut about = t("clear.about").to_string();
    if preview["sync"] == true {
        about = format!("{about} {}", t("clear.sync"));
    }
    let unsaved: Vec<&str> = preview["unsaved"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if !unsaved.is_empty() {
        about = format!("{about} {}", tv("clear.unsaved", &[("list", &unsaved.join(", "))]));
    }
    let mut fields: Vec<Field> = parts
        .iter()
        .map(|p| {
            let label = match p["count"].as_u64() {
                Some(n) => format!("{} ({n})", name(&id(p))),
                None => name(&id(p)),
            };
            let all = vec![
                ("yes".to_string(), t("clear.goes").to_string()),
                ("no".into(), t("clear.stays").into()),
            ];
            Field::choice(&id(p), &label, all, "yes").about(about.as_str())
        })
        .collect();
    let phrase = t("clear.phrase");
    let confirm = tv("clear.confirm", &[("phrase", &phrase)]);
    fields.push(Field::line("confirm", t("clear.confirmation"), "").about(format!("{confirm}. {about}")));
    let loses = !unsaved.is_empty();
    let send = move |f: &Form, _: bool| {
        let goes = |id: &str| f.value(id) == "yes";
        let chosen: Vec<String> = parts.iter().map(id).filter(|i| goes(i)).collect();
        if chosen.is_empty() {
            return Err(t("clear.none").to_string());
        }
        for p in parts.iter().filter(|p| goes(&id(p))) {
            let needs = p["needs"].as_array().into_iter().flatten().filter_map(Value::as_str);
            let missing: Vec<String> = needs.filter(|n| !goes(n)).map(name).collect();
            if !missing.is_empty() {
                let all = missing.join(", ");
                return Err(tv("clear.needs", &[("part", &name(&id(p))), ("all", &all)]));
            }
        }
        if f.value("confirm").trim().to_lowercase() != phrase {
            return Err(confirm.clone());
        }
        let input = json!({ "parts": chosen, "confirm": phrase, "loseUnsaved": loses });
        Ok(vec![("data.clear".to_string(), input)])
    };
    let form = Form::new(cx, t("clear.title"), fields, send, |app, _, _| {
        app.cx.say(t("clear.done"));
        app.cx.reload();
    });
    cx.open(form);
}

fn choose_side(cx: &mut Cx) {
    let choices = vec![
        Choice::new(t("sync.keep.mine")).note(t("sync.keep.mine.note")),
        Choice::new(t("sync.keep.theirs")).note(t("sync.keep.theirs.note")),
        Choice::new(t("sync.keep.later")),
    ];
    cx.open(Menu::new(t("sync.conflict"), choices, |app, i| match i {
        0 => sync(&mut app.cx, Some("mine")),
        1 => sync(&mut app.cx, Some("theirs")),
        _ => {}
    }));
}

impl Settings {
    fn rows(&self, cx: &Cx) -> Vec<Row> {
        let row = |key: &str, name: &str, value: Vec<Span<'static>>| {
            let mut left = vec![span(pad(name, 20), theme::dim())];
            left.extend(value);
            Row::item(key, left)
        };
        let text = |s: String| vec![span(s, theme::plain())];
        let word = |v: &Value| line(v.as_str().unwrap_or_default());
        let mut out = vec![Row::head(t("settings.you"), None)];
        out.push(row("name", t("settings.name"), text(word(&self.profile["name"]))));
        out.push(row("machine", t("settings.machine"), text(word(&self.machine["name"]))));
        if !systems_of(&self.here).is_empty() {
            out.push(row("system", t("settings.system"), text(name_here(&self.here))));
        }
        let stays = if self.machine["closeToTray"] == false {
            t("no")
        } else {
            t("yes")
        };
        out.push(row("tray", t("settings.tray"), text(stays.into())));
        out.push(row("folder", t("settings.folder"), text(word(&self.folder["path"]))));

        out.push(Row::blank());
        out.push(Row::head(t("settings.areas"), None));
        for a in &cx.data.all {
            let on = a.id == cx.data.current;
            let mark = span(if on { "✓ " } else { "  " }, theme::accent());
            out.push(Row::item(
                format!("area:{}", a.id),
                vec![mark, span(cx.data.area_name(&a.id), theme::plain())],
            ));
        }
        out.push(Row::item(
            "area+",
            vec![span(format!("+ {}", t("area.new")), theme::accent())],
        ));

        out.push(Row::blank());
        out.push(Row::head(t("settings.sync"), None));
        let s = &cx.data.sync;
        if s["enabled"] == true {
            out.extend(sync_rows(cx, s, row));
        } else {
            out.push(Row::item(
                "sync+",
                vec![span(format!("+ {}", t("sync.enable")), theme::accent())],
            ));
        }

        out.push(Row::blank());
        out.push(Row::head(t("settings.update"), None));
        let u = &self.update;
        let current = word(&u["current"]);
        out.push(Row::text(vec![
            span(pad(t("update.current"), 20), theme::dim()),
            span(current, theme::plain()),
        ]));
        if u["newer"] == true {
            let latest = word(&u["latest"]);
            let what = if u["compiled"] == true {
                t("update.install")
            } else {
                t("update.by-git")
            };
            let value = vec![span(latest, theme::good()), span(format!("  {what}"), theme::dim())];
            out.push(if u["compiled"] == true {
                row("install", t("update.latest"), value)
            } else {
                Row::text(
                    vec![span(pad(t("update.latest"), 20), theme::dim())]
                        .into_iter()
                        .chain(value)
                        .collect(),
                )
            });
        }
        let when = u["checkedAt"]
            .as_str()
            .and_then(moment)
            .map(|at| ago(&at, &cx.now))
            .unwrap_or_default();
        out.push(row("check", t("update.check"), vec![span(when, theme::dim())]));
        if let Some(why) = u["error"].as_str() {
            out.push(Row::text(vec![
                span(" ".repeat(20), theme::plain()),
                span(line(why), theme::warn()),
            ]));
        }
        out.push(Row::head(t("clear.head"), None));
        out.push(row(
            "clear",
            t("clear.title"),
            vec![span(t("clear.note"), theme::dim())],
        ));
        out
    }
}

fn sync_rows(cx: &Cx, s: &Value, row: impl Fn(&str, &str, Vec<Span<'static>>) -> Row) -> Vec<Row> {
    let mut out = Vec::new();
    let remote = line(s["remote"].as_str().unwrap_or_default());
    out.push(Row::text(vec![
        span(pad(t("sync.remote"), 20), theme::dim()),
        span(remote, theme::plain()),
    ]));
    let last = &s["last"];
    let when = last["at"]
        .as_str()
        .and_then(moment)
        .map(|at| ago(&at, &cx.now))
        .unwrap_or_default();
    let waits = s["changes"].as_u64().unwrap_or(0) + s["ahead"].as_u64().unwrap_or(0);
    let state = if s["running"] == true {
        span(t("sync.short.running"), theme::accent())
    } else if last["ok"] == false {
        span(
            line(last["message"].as_str().unwrap_or(t("sync.short.failed"))),
            theme::bad(),
        )
    } else {
        span(when, theme::plain())
    };
    let mut now = vec![state];
    if waits > 0 {
        let waits = count("sync.waits.one", "sync.waits.many", waits as usize);
        now.push(span(format!("  {waits}"), theme::dim()));
    }
    out.push(row("sync", t("sync.now"), now));
    let conflict: Vec<&str> = last["conflict"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if !conflict.is_empty() {
        out.push(row(
            "conflict",
            t("sync.conflict"),
            vec![span(t("sync.choose-side"), theme::warn())],
        ));
        let some = conflict.iter().take(8);
        out.extend(some.map(|file| Row::note(format!("{}{}", " ".repeat(20), line(file)))));
        if conflict.len() > 8 {
            out.push(Row::note(format!("{}+{}", " ".repeat(20), conflict.len() - 8)));
        }
    }
    let auto = if s["auto"] == true { t("yes") } else { t("no") };
    out.push(row("auto", t("sync.auto"), vec![span(auto, theme::plain())]));
    if s["auto"] == true {
        let every = tv("sync.every", &[("n", &s["intervalMinutes"])]);
        out.push(row("interval", t("sync.interval"), vec![span(every, theme::plain())]));
    }
    out
}

impl Settings {
    fn enter(&mut self, cx: &mut Cx) {
        let Some(key) = self.list.on.clone() else { return };
        let text = |v: &Value| line(v.as_str().unwrap_or_default());
        match key.as_str() {
            "name" => write_one(
                cx,
                t("settings.name"),
                &text(&self.profile["name"]),
                t("settings.name.about"),
                "profile.save",
                "name",
            ),
            "machine" => {
                write_one(
                    cx,
                    t("settings.machine"),
                    &text(&self.machine["name"]),
                    t("settings.machine.about"),
                    "machine.save",
                    "name",
                );
            }
            "tray" => {
                let stays = self.machine["closeToTray"] == false;
                self.machine["closeToTray"] = json!(stays);
                cx.act("machine.save", json!({ "closeToTray": stays }), t("toast.done"));
            }
            "system" => choose_system(cx, &self.here),
            "folder" => folder_menu(cx, &self.folder),
            "clear" => clear_data(cx),
            "area+" => write_area(cx, None),
            "sync+" => write_one(
                cx,
                t("sync.enable"),
                "",
                t("sync.enable.about"),
                "sync.enable",
                "remote",
            ),
            "sync"
                if cx.data.sync["last"]["conflict"]
                    .as_array()
                    .is_some_and(|c| !c.is_empty()) =>
            {
                choose_side(cx)
            }
            "sync" => sync(cx, None),
            "conflict" => choose_side(cx),
            "auto" => {
                let auto = cx.data.sync["auto"] != true;
                cx.data.sync["auto"] = json!(auto);
                cx.act("sync.save-preferences", json!({ "auto": auto }), t("toast.done"));
                cx.read_sync();
            }
            "interval" => {
                let now = cx.data.sync["intervalMinutes"].to_string();
                write_one(
                    cx,
                    t("sync.interval"),
                    &now,
                    t("sync.interval.about"),
                    "sync.save-preferences",
                    "intervalMinutes",
                );
            }
            "check" => cx.ask(
                "update.check",
                json!({}),
                on(|s: &mut Self, cx: &mut Cx, answer: Answer| match answer {
                    Ok(v) => {
                        if v["newer"] != true && v["error"].is_null() {
                            cx.say(t("update.newest"));
                        }
                        s.update = v;
                    }
                    Err(e) => cx.fail(&e),
                }),
            ),
            "install" => self.install(cx),
            _ => {
                if let Some(id) = key.strip_prefix("area:") {
                    area_menu(cx, id);
                }
            }
        }
    }

    fn install(&mut self, cx: &mut Cx) {
        let latest = line(self.update["latest"].as_str().unwrap_or_default());
        let choices = vec![Choice::new(t("update.yes")), Choice::new(t("key.cancel"))];
        cx.open(Menu::new(
            tv("update.ask", &[("latest", &latest)]),
            choices,
            move |app, i| {
                if i == 0 {
                    app.cx
                        .ask("update.install", json!({}), move |app, answer| match answer {
                            Ok(_) => app
                                .cx
                                .toast(tv("update.installed", &[("latest", &latest)]), Tone::Good, 60),
                            Err(e) => app.cx.fail(&e),
                        });
                }
            },
        ));
    }
}

impl Screen for Settings {
    fn title(&self) -> &'static str {
        "screen.settings"
    }
    fn draw(&mut self, f: &mut Frame, area: Rect, cx: &Cx) {
        let rows = self.rows(cx);
        self.list.draw(
            f,
            Rect {
                width: area.width.min(100),
                ..area
            },
            &rows,
            true,
        );
    }
    fn key(&mut self, cx: &mut Cx, key: &KeyEvent) -> bool {
        match key.code {
            KeyCode::Enter | KeyCode::Char(' ' | 'e') => self.enter(cx),
            KeyCode::Char('n') => write_area(cx, None),
            KeyCode::Char('s') if cx.data.sync["enabled"] == true => sync(cx, None),
            _ => return self.list.key(key),
        }
        true
    }
    fn mouse(&mut self, cx: &mut Cx, mouse: &MouseEvent) {
        match mouse.kind {
            MouseEventKind::ScrollDown => self.list.scroll(true, 3),
            MouseEventKind::ScrollUp => self.list.scroll(false, 3),
            _ => {
                if !matches!(self.list.click(mouse.column, mouse.row), Click::Nothing) {
                    self.enter(cx);
                }
            }
        }
    }
    fn hints(&self, cx: &Cx) -> Vec<Hint> {
        let mut out = vec![("↑↓", "key.move"), ("Enter", "key.change"), ("n", "area.new")];
        if cx.data.sync["enabled"] == true {
            out.push(("s", "sync.now"));
        }
        out
    }
    fn care(&mut self, cx: &mut Cx) {
        if self.asked {
            return;
        }
        self.asked = true;
        let mut read = |action: &str, keep: fn(&mut Self, Value)| {
            cx.ask(
                action,
                json!({}),
                on(move |s: &mut Self, _: &mut Cx, answer: Answer| {
                    if let Ok(v) = answer {
                        keep(s, v);
                    }
                }),
            );
        };
        read("profile.get", |s, v| s.profile = v);
        read("machine.get", |s, v| s.machine = v);
        read("data.folder", |s, v| s.folder = v);
        // set on the computer the user is at, so not from the screen of another
        if !engine::is_away() {
            read("machines.list", |s, v| s.here = v["here"].clone());
        }
        read("update.status", |s, v| s.update = v);
    }
    fn changed(&mut self, _cx: &mut Cx) {
        self.asked = false;
    }
}
