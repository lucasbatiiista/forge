//! The activity as sentences.

use ratatui::text::Span;
use serde_json::Value;

use super::{
    data::{Column, Data},
    rows::span,
    screens::via_name,
    theme,
};
use crate::{
    lang::{any, fill, t, tv},
    text::{date, day, line},
};

/// These have words of their own on the page of the intent, whose title is not said again.
const OWN: [&str; 19] = [
    "kept_one",
    "asked",
    "answered",
    "commented",
    "facts",
    "interviewed",
    "level",
    "submitted",
    "reviewed",
    "approved",
    "changes",
    "split_proposed",
    "split",
    "related",
    "relatedNone",
    "released",
    "held",
    "building",
    "built",
];

/// What happened to an intent, or to its construction. None: it is of something else.
fn of_intent(e: &Value, own: bool) -> Option<Vec<Span<'static>>> {
    let kind = e["kind"].as_str()?;
    let (group, what) = kind.split_once('.')?;
    let r = &e["ref"];
    let text = |v: &Value| line(v.as_str().unwrap_or_default());
    let to = match &e["to"] {
        Value::Null => String::new(),
        Value::String(s) => line(s),
        v => v.to_string(),
    };
    let unit = r["unit"].as_str().map(line);
    let key = match group {
        "intent" => {
            let none = if what == "related" && to.is_empty() { "None" } else { "" };
            let what = format!("{what}{none}");
            if own && (OWN.contains(&what.as_str()) || what == "closed") {
                format!("act.own.{what}")
            } else {
                format!("act.intent_{what}")
            }
        }
        "closing" if own => format!("act.own.closing.{what}"),
        "closing" | "unit" => format!("act.{group}_{what}"),
        "repo" => format!("act.repo_{what}"),
        _ => return None,
    };
    // a document has its own words, when they are not those of the requirements
    let doc = r["doc"].as_str().and_then(|d| any(&format!("{key}.{d}")));
    let level = any(&format!("lv.{to}Short")).filter(|_| what == "level");
    let said = fill(doc.or_else(|| any(&key))?, &[("n", &level.unwrap_or(&to))]);
    let mut out = vec![span(said, theme::plain())];
    if group == "intent" && matches!(what, "proposed" | "profile") {
        let name = any(&format!("in.profile.{to}")).map(|p| format!(" {p}"));
        out.extend(name.map(|n| span(n, theme::bold())));
    }
    let title = unit.unwrap_or_else(|| if own { String::new() } else { text(&r["title"]) });
    if !title.is_empty() {
        out.push(span(format!(" “{title}”"), theme::plain()));
    }
    Some(out)
}

/// The same on the page of the intent it is about.
pub fn tell_own(data: &Data, scope: &str, e: &Value, today: jiff::civil::Date) -> Vec<Span<'static>> {
    of_intent(e, true).unwrap_or_else(|| tell(data, scope, e, today))
}

/// What happened, in one line.
pub fn tell(data: &Data, scope: &str, e: &Value, today: jiff::civil::Date) -> Vec<Span<'static>> {
    if let Some(mut said) = of_intent(e, false) {
        let by = e["by"]
            .as_str()
            .or(e["ref"]["via"].as_str().filter(|v| !matches!(*v, "ui" | "cli")));
        said.extend(by.map(|b| span(format!(" · {}", via_name(b)), theme::dim())));
        return said;
    }
    let text = |v: &Value| line(v.as_str().unwrap_or_default());
    let kind = e["kind"].as_str().unwrap_or_default();
    let r = &e["ref"];
    let (from, to) = (text(&e["from"]), text(&e["to"]));
    let name_of = |path: &str| {
        path.rsplit('/')
            .next()
            .unwrap_or_default()
            .trim_end_matches(".md")
            .to_string()
    };
    let folder_of = |path: &str| match path.rsplit_once('/') {
        Some((folder, _)) => folder.to_string(),
        None => t("act.top").to_string(),
    };
    let title = Some(text(&r["title"])).filter(|n| !n.is_empty());
    let name = title.unwrap_or_else(|| name_of(&text(&r["path"])));
    let status = |id: &str| {
        let column = data.board(scope).and_then(|b| b.columns.iter().find(|c| c.id == id));
        match column.map(Column::name) {
            Some(name) => name,
            None if id.is_empty() => t("category.none").into(),
            None => id.into(),
        }
    };
    let state = |id: &str| any(&format!("status.{id}")).map_or_else(|| id.to_string(), str::to_lowercase);
    let project = text(&r["project"]);

    // what comes after the sentence, softer
    let more = match kind {
        "task.status" => format!("{} → {}", status(&from), status(&to)),
        "project.status" => format!("{} → {}", state(&from), state(&to)),
        "project.name" | "project.renamed" => to.clone(),
        "project.deadline" => match date(&to) {
            Some(d) => day(d, today),
            None => t("act.removed").into(),
        },
        "project.waiting" => to.clone(),
        "project.area" => data.area_name(&to),
        "note.renamed" | "folder.renamed" | "file.renamed" => format!("({})", name_of(&from)),
        "note.moved" | "folder.moved" | "file.moved" if !project.is_empty() => {
            let key = if r["way"] == "to" { "act.to" } else { "act.from" };
            format!("{} {}", t(key), data.scope_name(&project))
        }
        "note.moved" | "folder.moved" | "file.moved" => format!("→ {}", folder_of(&to)),
        "task.edited" | "project.settings" => {
            let fields = e["fields"].as_array().into_iter().flatten().filter_map(Value::as_str);
            let names = fields.map(|f| any(&format!("field.{f}")).map_or_else(|| line(f), str::to_lowercase));
            let names: Vec<String> = names.collect();
            if names.is_empty() {
                String::new()
            } else {
                format!("({})", names.join(", "))
            }
        }
        _ => String::new(),
    };
    let said = any(&format!("act.{kind}")).map_or_else(|| kind.replace('.', " "), str::to_string);
    let mut out = vec![span(said, theme::plain())];
    if !name.is_empty() && !kind.starts_with("project.") {
        out.push(span(format!(" “{name}”"), theme::plain()));
    }
    if !more.is_empty() {
        out.push(span(format!(" {more}"), theme::dim()));
    }
    let times = e["n"].as_u64().filter(|n| *n > 1);
    out.extend(times.map(|n| span(format!(" · {}", tv("act.times", &[("n", &n)])), theme::dim())));
    let by = Some(text(&e["by"])).filter(|b| !b.is_empty());
    out.extend(by.map(|b| span(format!(" · {b}"), theme::dim())));
    out
}
