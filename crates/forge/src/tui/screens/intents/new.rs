//! Starting an intent: from an idea, a task of the project or an open issue.

use serde_json::{Value, json};

use super::{
    decide::write,
    model::{Intent, PROFILES, profile_name, text, type_for},
};
use crate::{
    lang::{any, fill, t, tv},
    text::line,
    tui::{
        App, Cx, Target,
        form::{Field, Form},
        menu::{Choice, Menu},
        screens::scopes,
    },
};

/// What it starts from, under the name the action takes.
#[derive(Clone)]
struct From {
    name: &'static str,
    value: String,
    title: String,
}

pub fn start(cx: &mut Cx, project: Option<String>) {
    let Some(project) = project else {
        let all: Vec<(String, String)> = scopes(cx, "")
            .into_iter()
            .filter(|(id, _)| cx.data.project(id).is_some_and(|p| p.status != "archived"))
            .collect();
        if all.is_empty() {
            return cx.warn(t("in.noProject"));
        }
        let choices = all.iter().map(|(_, name)| Choice::new(name.clone())).collect();
        return cx.open(Menu::new(t("in.pickProject"), choices, move |app, i| {
            begin(&mut app.cx, all[i].0.clone(), None);
        }));
    };
    begin(cx, project, None);
}

/// From a task: the one already in progress for it comes back instead.
pub fn from_task(cx: &mut Cx, project: &str, id: &str, title: &str) {
    let from = From {
        name: "task",
        value: id.into(),
        title: title.into(),
    };
    begin(cx, project.into(), Some(from));
}

/// The agent needs a folder to work in: without it there is nothing to start.
fn begin(cx: &mut Cx, project: String, from: Option<From>) {
    let input = json!({ "project": project });
    cx.ask("project.settings", input.clone(), move |app, answer| match answer {
        Ok(v) if v["folder"]["exists"] != true => app.cx.warn(t("in.noFolder")),
        Ok(_) => app.cx.ask("agent.choices", input, move |app, answer| {
            let agents = answer.unwrap_or_default();
            match from {
                Some(from) => form(&mut app.cx, project, from, &agents),
                None => origin(&mut app.cx, project, agents),
            }
        }),
        Err(e) => app.cx.fail(&e),
    });
}

fn origin(cx: &mut Cx, project: String, agents: Value) {
    let choices = ["idea", "task", "issue"].map(|k| {
        let of = |a: &str| any(&format!("in.{a}.{k}")).unwrap_or_default();
        Choice::new(of("origin")).note(of("originHint"))
    });
    cx.open(Menu::new(t("in.startFrom"), choices.into(), move |app, i| match i {
        0 => {
            let from = From {
                name: "idea",
                value: String::new(),
                title: String::new(),
            };
            form(&mut app.cx, project, from, &agents);
        }
        1 => tasks(&mut app.cx, project, agents),
        _ => issues(app, project, agents),
    }));
}

fn tasks(cx: &mut Cx, project: String, agents: Value) {
    let Some(board) = cx.data.board(&project) else { return };
    let open = board.tasks.iter().filter(|task| board.category(task) != "done");
    let all: Vec<(String, String)> = open.map(|x| (x.id.clone(), x.name())).collect();
    if all.is_empty() {
        return cx.warn(t("in.noTasks"));
    }
    let choices = all.iter().map(|(_, name)| Choice::new(name.clone())).collect();
    cx.open(Menu::new(t("in.origin.task"), choices, move |app, i| {
        let (value, title) = all[i].clone();
        let from = From {
            name: "task",
            value,
            title,
        };
        form(&mut app.cx, project, from, &agents);
    }));
}

fn issues(app: &mut App, project: String, agents: Value) {
    app.cx.say(t("in.loadingIssues"));
    let input = json!({ "project": project });
    app.cx.ask("issue.list", input, move |app, answer| {
        let repos = match answer {
            Ok(v) => v,
            Err(e) => return app.cx.fail(&e),
        };
        let repos = repos.as_array().cloned().unwrap_or_default();
        let mut all: Vec<Option<(String, String)>> = Vec::new();
        let mut choices = Vec::new();
        for r in &repos {
            for x in r["issues"].as_array().into_iter().flatten() {
                let note = match x["intent"].as_str() {
                    Some(id) => tv("in.openIntent", &[("id", &line(id))]),
                    None => line(text(r, "name")),
                };
                choices.push(Choice::new(format!("#{} {}", x["number"], line(text(x, "title")))).note(note));
                all.push(Some((text(x, "url").into(), line(text(x, "title")))));
            }
        }
        // a repo that cannot be read says why; a link can always be given
        if let Some(e) = repos.iter().map(|r| &r["error"]).find(|e| !e.is_null()) {
            app.cx.warn(why(e, &repos));
        }
        choices.push(Choice::new(t("in.pasteLink")).note(t("in.issueNote")));
        all.push(None);
        app.cx.open(Menu::new(t("in.issue"), choices, move |app, i| {
            let (value, title) = all[i].clone().unwrap_or_default();
            let from = From {
                name: "issue",
                value,
                title,
            };
            form(&mut app.cx, project, from, &agents);
        }));
    });
}

/// Why the issues of a repo cannot be read, with the command that helps.
fn why(e: &Value, repos: &[Value]) -> String {
    let of = repos.iter().find(|r| r["error"] == *e);
    let github = of.is_some_and(|r| r["kind"] == "github");
    let tool = if github { "gh" } else { "glab" };
    let repo = of.map(|r| text(r, "repo")).unwrap_or_default();
    let host = repo.split('/').next().unwrap_or_default();
    let said = any(&format!("in.issue.{}", text(e, "code")));
    let said = said.map_or_else(
        || text(e, "message").to_string(),
        |s| fill(s, &[("tool", &tool), ("host", &host)]),
    );
    format!("{said} {}", e["hint"].as_str().unwrap_or_default())
}

fn form(cx: &mut Cx, project: String, from: From, agents: &Value) {
    let mut fields = Vec::new();
    match from.name {
        "idea" => fields.push(Field::long("idea", t("in.idea"), "").about(t("in.ideaPh"))),
        "issue" if from.value.is_empty() => {
            fields.push(Field::line("issue", t("in.issue"), "").about(t("in.issueLink")));
        }
        _ => {}
    }
    let mut profiles = vec![(String::new(), t("in.profileByAgent").to_string())];
    profiles.extend(PROFILES.map(|p| (p.to_string(), profile_name(p).to_string())));
    fields.push(Field::choice("profile", t("in.profileLabel"), profiles, "").about(t("in.profileByAgentHint")));
    let mut inside = vec![(String::new(), t("in.dontOpen").to_string())];
    let here = agents["agents"].as_array().into_iter().flatten();
    let here = here.filter(|a| a["inside"] == true && a["installed"] != false && a["registered"] != false);
    inside.extend(here.map(|a| (text(a, "id").to_string(), line(text(a, "name")))));
    if inside.len() > 1 {
        let last = agents["last"].as_str().unwrap_or_default();
        fields.push(Field::choice("agent", t("in.agent"), inside, last).about(t("in.pickAgentHint")));
    }
    let title = if from.title.is_empty() {
        t("in.new").into()
    } else {
        from.title.clone()
    };
    let send = move |f: &Form, _: bool| {
        let value = if from.value.is_empty() {
            f.value(from.name).trim().to_string()
        } else {
            from.value.clone()
        };
        if value.is_empty() {
            return Err(t("form.required").to_string());
        }
        let mut input = json!({ "project": project, from.name: value });
        let profile = f.value("profile");
        if !profile.is_empty() {
            input["type"] = type_for(&profile, "feature", "feat").into();
            input["profile"] = profile.into();
        }
        Ok(vec![("intent.create".into(), input)])
    };
    let form = Form::new(cx, title, fields, send, |app, f, v| {
        let i = Intent::read(&v["intent"]);
        let existing = v["existing"] == true;
        let key = if existing {
            "in.existingToast"
        } else {
            "in.createdToast"
        };
        app.cx.say(fill(any(key).unwrap_or_default(), &[("id", &i.id)]));
        app.cx.go(Target::Intent(i.project.clone(), i.r#ref.clone()));
        let agent = f.value("agent");
        if !agent.is_empty() && !existing {
            write(&mut app.cx, &i, json!({ "agent": agent }));
        }
    });
    cx.open(form);
}
