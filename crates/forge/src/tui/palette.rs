//! Every action of Forge, whichever screen shows: found by its name, filled in a form made from its definition.

use std::path::PathBuf;

use serde_json::{Map, Value, json};

use super::{
    App, Cx, Reader, Target,
    form::{Field, Form},
    markdown,
    menu::{Choice, Menu},
    rows::Row,
    screens,
};
use crate::{
    catalogue::{Action, Effect, Kind},
    input::list_of,
    lang::{t, tv},
    out::Look,
    show::show,
    text::{clean, line},
};

pub fn open(app: &mut App) {
    let context = app.screens[app.at].context(&app.cx);
    // what the engine says is not for a terminal is not offered in one
    let all: Vec<Action> = app.cx.catalogue.0.iter().filter(|a| a.not.is_none()).cloned().collect();
    let choices = all
        .iter()
        .map(|a| Choice::new(line(&a.title)).note(a.id.replace('.', " ")))
        .collect();
    let menu = Menu::new(t("palette.title"), choices, move |app, i| {
        fill(&mut app.cx, &all[i], &context)
    });
    app.cx.open(menu);
}

/// Long texts say in their definition that they are markdown.
fn is_long(name: &str, about: &str) -> bool {
    name == "body" || about.to_lowercase().contains("markdown")
}

fn fill(cx: &mut Cx, a: &Action, context: &Map<String, Value>) {
    let mut fields: Vec<Field> = Vec::new();
    for f in &a.input {
        let label = if f.required {
            format!("{} *", f.flag)
        } else {
            f.flag.clone()
        };
        let given = context
            .get(&f.name)
            .and_then(Value::as_str)
            .filter(|_| f.required)
            .unwrap_or_default();
        let mut about = line(&f.about);
        let mut add = |s: &str| about = format!("{about}{}{s}", if about.is_empty() { "" } else { " · " });
        let left_out = || (String::new(), t("form.left-out").to_string());
        let none = || ("null".to_string(), t("form.none").to_string());
        let field = match &f.kind {
            Kind::Project => {
                let mut all = screens::scopes(cx, given);
                if given.is_empty() {
                    all.insert(0, left_out());
                }
                Field::choice(&f.name, &label, all, given)
            }
            Kind::Choice(_) | Kind::Flag => {
                let mut all = if f.required { Vec::new() } else { vec![left_out()] };
                match &f.kind {
                    Kind::Choice(of) => all.extend(of.iter().map(|c| (c.clone(), c.clone()))),
                    _ => all.extend([("true".into(), t("yes").into()), ("false".into(), t("no").into())]),
                }
                if f.nullable {
                    all.push(none());
                }
                Field::choice(&f.name, &label, all, "")
            }
            Kind::List(_) => {
                add(t("form.list"));
                Field::long(&f.name, &label, "")
            }
            Kind::Object(_) | Kind::Json => {
                add(t("form.json"));
                Field::long(&f.name, &label, "")
            }
            Kind::Text if f.name == "apiKey" => Field::secret(&f.name, &label),
            Kind::Text if is_long(&f.name, &f.about) => Field::long(&f.name, &label, given),
            Kind::Text | Kind::Number => Field::line(&f.name, &label, given),
        };
        if f.nullable && !matches!(f.kind, Kind::Choice(_) | Kind::Flag) {
            add(t("form.null"));
        }
        fields.push(field.about(about));
    }
    if a.file {
        fields.push(Field::line(OUT, &format!("{} *", t("form.out")), "").about(t("form.out.about")));
    }
    if fields.is_empty() {
        return go(cx, a, json!({}), None);
    }
    let first = fields.iter().find(|f| f.value().is_empty()).map(|f| f.name.clone());
    // what takes long does not hold the screen: its form closes first. Any other closes when it is done, so that a
    // refusal loses nothing of what was typed.
    let is_long = a.effect == Effect::Work || a.file;
    let (action, made) = (a.clone(), a.clone());
    let send = move |f: &Form, _: bool| {
        let (input, _) = typed(&action, f)?;
        Ok(if is_long {
            Vec::new()
        } else {
            vec![(action.id.clone(), input)]
        })
    };
    let form = Form::new(cx, &a.title, fields, send, move |app, f, answer| {
        let Ok((input, out)) = typed(&made, f) else { return };
        if is_long {
            go(&mut app.cx, &made, input, out);
        } else {
            told(&mut app.cx, &made, &input, &answer);
        }
    });
    let form = match first {
        Some(name) => form.from(&name),
        None => form,
    };
    cx.open(form);
}

/// The field with the place for a file; no action has one with this name.
const OUT: &str = "--out";

fn typed(a: &Action, form: &Form) -> Result<(Value, Option<PathBuf>), String> {
    let mut input = Map::new();
    for f in &a.input {
        let text = form.value(&f.name);
        if text.is_empty() {
            if f.required && !matches!(f.kind, Kind::Text) {
                return Err(tv("err.missing", &[("all", &f.flag)]));
            }
            if !f.required {
                continue;
            }
        }
        // a text that is really empty, or none
        let text = if text == "\"\"" { String::new() } else { text };
        input.insert(f.name.clone(), list_of(f, &text)?);
    }
    if a.takes_file() && !input.contains_key("source") {
        return Err(t("form.no-file").into());
    }
    let out = form.value(OUT);
    if a.file && out.trim().is_empty() {
        return Err(tv("err.missing", &[("all", &t("form.out"))]));
    }
    Ok((
        Value::Object(input),
        Some(out).filter(|o| !o.trim().is_empty()).map(PathBuf::from),
    ))
}

fn go(cx: &mut Cx, a: &Action, input: Value, out: Option<PathBuf>) {
    let (made, given) = (a.clone(), input.clone());
    cx.ask_out(&a.id, input, out, move |app, answer| match answer {
        Ok(v) => told(&mut app.cx, &made, &given, &v),
        Err(e) => app.cx.fail(&e),
    });
}

/// What it answered: where it is, when a screen shows it; else the answer itself.
fn told(cx: &mut Cx, a: &Action, input: &Value, v: &Value) {
    let title = line(&a.title);
    if a.effect == Effect::Delete {
        return cx.deleted(&a.id, input, v, &title);
    }
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let to = match a.id.as_str() {
        "project.create" => Some(Target::Project(text(&v["id"]))),
        "task.create" => {
            cx.data.put_task(&text(&input["project"]), v);
            Some(Target::Task(text(&input["project"]), text(&v["id"])))
        }
        "intent.create" => {
            let i = &v["intent"];
            Some(Target::Intent(text(&i["project"]), text(&i["ref"])))
        }
        "note.create" => Some(Target::Note(text(&input["project"]), text(&v["path"]))),
        _ => None,
    };
    if let Some(to) = to {
        cx.go(to);
        return cx.say(title);
    }
    let nothing = a.effect == Effect::Write || v.is_null() || v.as_object().is_some_and(Map::is_empty);
    if nothing {
        return cx.say(format!("{title}: {}", t("done")));
    }
    let look = Look {
        color: false,
        width: Some(110),
    };
    // a note is read as one
    let rows: Vec<Row> = match v["body"].as_str().filter(|_| a.id == "note.get") {
        Some(body) => markdown::lines(body, 100).into_iter().map(Row::from).collect(),
        None => clean(&show(v, look, &cx.now)).lines().map(Row::from).collect(),
    };
    cx.open(Reader::new(title, rows));
}
