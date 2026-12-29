//! What was deleted on this machine, to be brought back.

use std::{cell::RefCell, rc::Rc};

use serde_json::{Value, json};

use super::{
    Cx,
    menu::{Choice, Menu},
};
use crate::{
    lang::t,
    text::{ago, line, moment},
};

/// The kinds of `trash.list`, each with the action that brings one back.
const BACK: [(&str, &str); 5] = [
    ("tasks", "task.restore"),
    ("comments", "comment.restore"),
    ("notes", "note.restore"),
    ("files", "file.restore"),
    ("intents", "intent.restore"),
];

/// The deleted things of these kinds in these scopes, newest first.
pub fn open(cx: &mut Cx, scopes: Vec<String>, kinds: &'static [&'static str]) {
    let found: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
    let left = Rc::new(RefCell::new(scopes.len()));
    for scope in scopes {
        let (found, left, here) = (found.clone(), left.clone(), scope.clone());
        cx.ask("trash.list", json!({ "project": scope }), move |app, answer| {
            match answer {
                Ok(v) => {
                    let all = v.as_array().cloned().unwrap_or_default();
                    let ours = all.into_iter().filter(|d| kinds.iter().any(|k| d["kind"] == **k));
                    found.borrow_mut().extend(ours.map(|d| (here.clone(), d)));
                }
                Err(e) => app.cx.fail(&e),
            }
            *left.borrow_mut() -= 1;
            if *left.borrow() == 0 {
                show(&mut app.cx, found.take());
            }
        });
    }
}

fn show(cx: &mut Cx, mut all: Vec<(String, Value)>) {
    if all.is_empty() {
        return cx.say(t("trash.empty"));
    }
    let when = |d: &Value| {
        d["deleted"]
            .as_str()
            .or(d["at"].as_str())
            .unwrap_or_default()
            .to_string()
    };
    all.sort_by_key(|(_, d)| std::cmp::Reverse(moment(&when(d)).map(|at| at.timestamp())));
    let one = |(scope, d): &(String, Value)| {
        let name = d["title"].as_str().filter(|n| !n.is_empty()).or(d["path"].as_str());
        let at = moment(&when(d)).map_or_else(String::new, |at| format!(" · {}", ago(&at, &cx.now)));
        Choice::new(line(name.unwrap_or("—"))).note(format!("{}{at}", cx.data.scope_name(scope)))
    };
    let choices = all.iter().map(one).collect();
    let menu = Menu::new(t("trash.title"), choices, move |app, i| {
        let (scope, d) = &all[i];
        let Some((_, action)) = BACK.iter().find(|(kind, _)| d["kind"] == *kind) else {
            return;
        };
        let input = json!({ "project": scope, "trash": d["trash"], "path": d["path"] });
        app.cx.act(action, input, t("trash.done"));
    });
    cx.open(menu);
}
