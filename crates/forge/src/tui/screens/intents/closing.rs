//! The closing: the user tries everything together, says whether each criterion is right, and takes it to the main
//! branch.

use serde_json::{Map, Value, json};

use super::{
    build::{Build, Do, spec_name},
    decide::{Act, sure},
    model::{Intent, text},
    quiz::{Asked, Quiz, Way},
    sheet::Sheet,
};
use crate::{
    lang::{any, fill, t, tv},
    text::line,
    tui::{
        Cx,
        menu::{Choice, Menu},
        on,
        rows::span,
        theme,
    },
};

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn merge_of<'a>(v: &'a Value, way: &Value) -> Option<&'a Value> {
    list(&v["closing"]["record"]["merges"])
        .iter()
        .find(|m| m["repo"] == way["repo"])
}
/// How a repo goes in: what the user chose, how it was tried before, or what the engine suggests.
fn mode_of(b: &Build, v: &Value, way: &Value) -> String {
    let chosen = b.modes.get(text(way, "name")).cloned();
    let before = || merge_of(v, way).map(|m| text(m, "mode").to_string());
    let first = || way["modes"][0].as_str().unwrap_or("local").to_string();
    chosen.or_else(before).unwrap_or_else(first)
}
/// The repos still to go in, each with how.
fn left<'a>(b: &Build, v: &'a Value) -> Vec<(&'a Value, String)> {
    let ways = list(&v["closing"]["ways"]).iter();
    let open = ways.filter(|w| merge_of(v, w).is_none_or(|m| m["state"] != "done"));
    open.map(|w| (w, mode_of(b, v, w))).collect()
}

/// What the closing waits for, with what can be done.
pub fn closing(s: &mut Sheet, b: &Build, i: &Intent, v: &Value) {
    let c = &v["closing"]["record"];
    if i.stage.id != "closing" || c.is_null() {
        return;
    }
    if !c["block"].is_null() {
        stuck(s, i, &c["block"]);
        return;
    }
    match i.waits_for() {
        "evaluation" => {
            s.say(t("cl.try"), theme::warn());
            s.note(t("cl.tryHint"));
            let folders = list(&v["closing"]["folders"]);
            s.blank();
            s.say(
                if folders.len() > 1 {
                    t("cl.folders")
                } else {
                    t("cl.folder")
                },
                theme::plain(),
            );
            for f in folders {
                let path = line(text(f, "path"));
                let path = if path.contains(' ') {
                    format!("\"{path}\"")
                } else {
                    path
                };
                s.say(&format!("  cd {path}"), theme::accent());
            }
            s.act("evaluate", t("cl.answer"), "", Act::Build(Do::Evaluate));
        }
        "merge" => merge(s, b, v),
        _ if !i.is_closed() => s.act("go", t("bd.goOn"), "", Act::Build(Do::Again)),
        _ => {}
    }
}

fn stuck(s: &mut Sheet, i: &Intent, block: &Value) {
    let why = text(block, "why");
    let failed = why == "failed";
    let of = |key: &str| any(&format!("bd.{key}.{why}")).unwrap_or_default();
    s.say(if failed { t("cl.stuck") } else { of("why") }, theme::bad());
    let hint = if failed { t("cl.stuckHint") } else { of("whyHint") };
    s.note(&fill(hint, &[("stage", &spec_name(i))]));
    s.output(text(block, "detail"), 40);
    s.act(
        "again",
        if failed { t("cl.fixAgain") } else { t("bd.again") },
        "",
        Act::Build(Do::Again),
    );
    if failed {
        s.act("tell", t("cl.fixWith"), "", Act::Build(Do::Tell));
        s.act("accept", t("cl.accept"), "", Act::Build(Do::Accept));
    }
}

fn merge(s: &mut Sheet, b: &Build, v: &Value) {
    s.say(t("cl.merge"), theme::warn());
    s.note(t("cl.mergeHint"));
    s.blank();
    for w in list(&v["closing"]["ways"]) {
        let (m, mode) = (merge_of(v, w), mode_of(b, v, w));
        let name = text(w, "name");
        let state = m.map(|m| text(m, "state")).unwrap_or_default();
        let left = vec![
            span(format!("{} ", line(name)), theme::bold()),
            span(tv("cl.into", &[("branch", &line(text(w, "into")))]), theme::dim()),
        ];
        let how = any(&format!("cl.mode.{mode}")).unwrap_or_default();
        let said = match state {
            "done" if m.is_some_and(|m| m["pushed"] == true) => t("cl.mergedPushed"),
            "done" => t("cl.merged"),
            "open" => t("cl.opened"),
            _ => how,
        };
        if state != "done" && state != "open" && list(&w["modes"]).len() > 1 {
            s.item(&format!("how:{name}"), left, Act::Build(Do::How(name.into())));
        } else {
            s.spans(left, "  ");
        }
        s.note(&format!("  {said}"));
        if let Some(url) = m.and_then(|m| m["url"].as_str()) {
            s.say(&format!("  {}", line(url)), theme::accent());
        }
        if state != "done" {
            if let Some(e) = m.and_then(|m| m["error"].as_str()) {
                s.say(if e == "closed" { t("cl.closed") } else { e }, theme::bad());
            }
            if let Some(path) = w["problem"].as_str().filter(|_| mode == "local") {
                let into = line(text(w, "into"));
                s.say(
                    &tv("cl.busy", &[("path", &line(path)), ("branch", &into)]),
                    theme::warn(),
                );
            }
        }
    }
    let left = left(b, v);
    let is_open = |w: &Value| merge_of(v, w).is_some_and(|m| m["state"] == "open");
    if left.iter().any(|(w, m)| m == "local" && w["remote"] == true) {
        let mark = if b.push { "[x] " } else { "[ ] " };
        let row = vec![span(mark, theme::accent()), span(t("cl.push"), theme::plain())];
        s.item("push", row, Act::Build(Do::Push));
    }
    let request = left.iter().any(|(w, m)| m == "mr" && !is_open(w));
    let here = left.iter().any(|(w, m)| m == "local" || is_open(w));
    let name = match (request, here) {
        (false, _) => t("cl.mergeButton"),
        (true, true) => t("cl.bothButton"),
        _ => t("cl.openButton"),
    };
    s.act("merge", name, "", Act::Build(Do::Merge));
    if left.iter().any(|(w, _)| is_open(w)) {
        s.act("refresh", t("cl.refresh"), "", Act::Build(Do::Refresh));
    }
    s.act("recheck", t("cl.recheck"), "", Act::Build(Do::Again));
}

/// Where what was built is.
pub fn closed(s: &mut Sheet, record: &Value) {
    for m in list(&record["merges"]) {
        let values = [("repo", line(text(m, "name"))), ("branch", line(text(m, "into")))];
        let said = tv("cl.doneIn", &[(values[0].0, &values[0].1), (values[1].0, &values[1].1)]);
        s.say(&format!("✓ {said}"), theme::good());
        if let Some(url) = m["url"].as_str() {
            s.say(&format!("  {}", line(url)), theme::accent());
        }
    }
}

pub fn act(b: &mut Build, cx: &mut Cx, i: &Intent, v: &Value, criteria: &[Value], what: Do) {
    let none = json!({});
    match what {
        Do::Evaluate => evaluate(cx, i, v, criteria),
        Do::How(name) => {
            let way = list(&v["closing"]["ways"]).iter().find(|w| w["name"] == name.as_str());
            let Some(way) = way else { return };
            let now = mode_of(b, v, way);
            let modes: Vec<String> = super::graph::strings(&way["modes"]);
            let one = |m: &String| Choice::new(any(&format!("cl.mode.{m}")).unwrap_or_default()).now(*m == now);
            let choices = modes.iter().map(one).collect();
            let then = on(move |s: &mut super::Intents, _: &mut Cx, n: usize| {
                s.build.modes.insert(name, modes[n].clone());
            });
            cx.open(Menu::new(t("cl.how"), choices, then));
        }
        Do::Push => b.push = !b.push,
        Do::Merge => {
            let left = left(b, v);
            if let Some((w, _)) = left.iter().find(|(w, m)| m == "local" && !w["problem"].is_null()) {
                let values = [line(text(w, "problem")), line(text(w, "into"))];
                return cx.warn(tv("cl.busy", &[("path", &values[0]), ("branch", &values[1])]));
            }
            let can_push = left.iter().any(|(w, m)| m == "local" && w["remote"] == true);
            let ways = list(&v["closing"]["ways"]).iter();
            let modes: Map<String, Value> = ways
                .map(|w| (text(w, "name").into(), mode_of(b, v, w).into()))
                .collect();
            let input = i.with(&json!({ "modes": modes, "push": b.push && can_push }));
            sure(cx, i.name(), t("cl.merge"), move |cx| {
                cx.act("construction.merge", input, t("cl.sent"));
            });
        }
        Do::Refresh => cx.act("construction.refresh", i.with(&none), t("done")),
        _ => {}
    }
}

/// Criterion by criterion, with how to check each one.
fn evaluate(cx: &mut Cx, i: &Intent, v: &Value, criteria: &[Value]) {
    let closing = &v["closing"];
    let seen = list(&closing["record"]["seen"]);
    let all = criteria.iter().map(|k| {
        let how = seen.iter().find(|s| s["id"] == k["id"]).map(|s| text(s, "how"));
        let way = |name: &str, writes, ok| Way {
            name: name.into(),
            note: String::new(),
            writes,
            value: json!({ "ok": ok, "note": "" }),
        };
        Asked {
            id: text(k, "id").into(),
            text: format!("{} {}", text(k, "id"), text(k, "text")),
            about: how.unwrap_or_default().into(),
            ways: vec![way(t("cl.right"), None, true), way(t("cl.wrong"), Some("note"), false)],
        }
    });
    let input = i.with(&json!({ "head": closing["head"] }));
    let mut quiz = Quiz::new(cx, t("cl.try").into(), all.collect(), "construction.evaluate", input);
    (quiz.into, quiz.done, quiz.whole) = ("criteria", "cl.evaluated", true);
    cx.open(quiz);
}
