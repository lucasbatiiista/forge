//! `forge <area> <verb>`, made from the definitions of the engine.

use std::path::PathBuf;

use serde_json::{Map, Value};

use crate::{
    catalogue::{Action, Catalogue, Effect, same},
    engine::{self, Bytes},
    failure::{Fail, Result},
    help,
    input::{self, with_near},
    lang::{t, tv},
    out::{self, Look},
    show::show,
    text::{self, nearest},
};

pub async fn run(args: &[String]) -> Result<()> {
    let look = Look::of_output();
    let client = engine::connect().await?;
    let all = engine::catalogue(&client).await?;
    let action = match find(&all, args, look)? {
        Found::Action(a) => a,
        Found::Help(text) => {
            out::line(&text);
            return Ok(());
        }
    };
    let (area, verb) = action.parts();
    let usage = |why: String| Fail::usage(why, Some(tv("hint.verb", &[("area", &area), ("verb", &verb)])));
    let asked = input::parse(action, &args[2..]).map_err(usage)?;
    if asked.help {
        out::line(&help::verb(action, look));
        return Ok(());
    }
    if asked.json && action.file && asked.out.is_none() {
        return Err(usage(t("err.json-bytes").into()));
    }
    let bytes = match (action.file, asked.out) {
        (true, to) => Bytes::To(to.map(PathBuf::from)),
        (false, _) => Bytes::No,
    };
    let silent = matches!(bytes, Bytes::To(None));
    let heard = |v: &Value| {
        // before the bytes of a file comes what the app needs to know of it
        if !action.file {
            out::aside(&progress(v));
        }
    };
    let given = Value::Object(asked.input.clone());
    let answer = engine::run(&client, &action.id, given, asked.sends, bytes, heard).await?;
    if asked.json {
        out::line(&out::envelope(&answer));
    } else if !silent {
        out::line(&show(&answer, look, &text::now()));
    }
    if action.effect == Effect::Delete
        && let Some(back) = to_restore(&all, action, &asked.input, &answer)
    {
        out::aside(&tv("restore", &[("command", &back)]));
    }
    Ok(())
}

/// What a call that goes on tells: `{ "starting": "0.2.0" }`.
pub fn progress(v: &Value) -> String {
    match v["starting"].as_str() {
        Some(version) => tv("update.starting", &[("version", &version)]),
        None => show(
            v,
            Look {
                color: false,
                width: None,
            },
            &text::now(),
        ),
    }
}

enum Found<'a> {
    Action(&'a Action),
    Help(String),
}

fn find<'a>(all: &'a Catalogue, args: &[String], look: Look) -> Result<Found<'a>> {
    let area = args[0].as_str();
    let asks_help = |a: &str| a == "--help" || a == "-h" || a == "help";
    let areas = all.areas();
    let Some(area) = areas.iter().find(|a| same(a, area)) else {
        let own = super::OWN.iter().map(|c| c.name);
        let near = nearest(area, areas.iter().copied().chain(own));
        let message = with_near(tv("err.no-command", &[("name", &format!("forge {area}"))]), near);
        return Err(Fail::usage(message, Some(t("hint.help").into())));
    };
    let Some(verb) = args.get(1).filter(|v| !asks_help(v)) else {
        let text = help::area(all, area, look);
        if args.len() > 1 {
            return Ok(Found::Help(text));
        }
        return Err(Fail::usage(tv("err.no-verb", &[("area", area)]), Some(text)));
    };
    if let Some(a) = all.verbs(area).find(|a| same(a.parts().1, verb)) {
        return Ok(Found::Action(a));
    }
    let id = format!("{area}.{verb}");
    let name = format!("forge {area} {verb}");
    if let Some(a) = all.find(&id) {
        let message = match (&a.by, &a.not) {
            (Some(by), _) => tv("err.by", &[("name", &name), ("by", by)]),
            (None, Some(not)) => tv("err.not", &[("name", &name), ("why", not)]),
            _ => tv("err.no-command", &[("name", &name)]),
        };
        return Err(Fail::usage(message, None));
    }
    let near = nearest(verb, all.verbs(area).map(|a| a.parts().1));
    let message = with_near(tv("err.no-command", &[("name", &name)]), near);
    Err(Fail::usage(message, Some(tv("hint.area", &[("area", area)]))))
}

/// What brings back something deleted: the area's `restore`, with what it needs from the deletion and from its answer.
pub fn restoring(all: &Catalogue, a: &Action, input: &Map<String, Value>, answer: &Value) -> Option<(String, Value)> {
    let back = all.find(&format!("{}.restore", a.parts().0))?;
    let mut given = Map::new();
    for f in back.input.iter().filter(|f| f.required) {
        let v = answer.get(&f.name).or_else(|| input.get(&f.name))?;
        given.insert(f.name.clone(), v.clone());
    }
    Some((back.id.clone(), Value::Object(given)))
}

fn to_restore(all: &Catalogue, a: &Action, input: &Map<String, Value>, answer: &Value) -> Option<String> {
    let (id, given) = restoring(all, a, input, answer)?;
    let back = all.find(&id)?;
    let (area, verb) = back.parts();
    let mut out = format!("forge {area} {verb}");
    for f in back.input.iter().filter(|f| f.required) {
        out += &format!(" --{} {}", f.flag, quoted(given[&f.name].as_str()?));
    }
    Some(out)
}

/// As a shell takes it back.
fn quoted(s: &str) -> String {
    let plain = |c: char| c.is_alphanumeric() || "-_./:@+,".contains(c);
    if !s.is_empty() && s.chars().all(plain) {
        s.into()
    } else if cfg!(windows) {
        format!("\"{}\"", s.replace('"', "\\\""))
    } else {
        format!("'{}'", s.replace('\'', r"'\''"))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_name_goes_back_to_the_shell() {
        assert_eq!(quoted("ação-1.md"), "ação-1.md");
        assert_eq!(quoted("it's here"), r"'it'\''s here'");
        assert_eq!(quoted(""), "''");
    }
}
